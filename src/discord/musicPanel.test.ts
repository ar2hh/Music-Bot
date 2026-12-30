import { afterEach, describe, expect, test } from "bun:test";
import { openDatabase } from "../db.ts";
import { type MusicChannelStore, openMusicChannels } from "../settings/musicChannels.ts";
import { discordError } from "../testing/discordStubs.ts";
import { AVATAR, FakeChannel, fakeClient } from "../testing/musicChannelStubs.ts";
import { GUILD, type PlayerHarness, startPlayerHarness } from "../testing/playerHarness.ts";
import { MusicPanels } from "./musicPanel.ts";
import { PlayerMessages } from "./playerMessage.ts";

const CHANNEL = "777777777777777777";
const cleanups: (() => unknown)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function start(titles: string[] = [], bannerUrl: string | null = null) {
  const harness: PlayerHarness = await startPlayerHarness(titles);
  const db = openDatabase(":memory:");
  const store: MusicChannelStore = openMusicChannels(db);
  store.set({ guildId: GUILD, channelId: CHANNEL, messageId: null, bannerUrl });
  const channel = new FakeChannel(CHANNEL);
  const other = new FakeChannel("888888888888888888");
  const client = fakeClient(channel, other);
  const { t, state, lavalink } = harness.ctx;
  const panels = new MusicPanels({ client, manager: lavalink.manager, state, store, t });
  cleanups.push(() => harness.close(), () => db.close(), () => panels.stop());
  return { harness, store, channel, other, client, panels, t };
}

describe("MusicPanels", () => {
  test("posts once, then edits that message, and leaves out edits that change nothing", async () => {
    const { panels, channel, store, harness } = await start(["Now", "A"]);
    await harness.player.pause();
    await panels.refresh(GUILD);
    await panels.refresh(GUILD);
    expect(channel.log).toEqual([`send ${CHANNEL}-m1`]);
    expect(store.get(GUILD)?.messageId).toBe(`${CHANNEL}-m1`);
    await harness.player.setVolume(30);
    await panels.refresh(GUILD);
    expect(channel.log).toEqual([`send ${CHANNEL}-m1`, `edit ${CHANNEL}-m1`]);
  });

  test("two refreshes at once post one panel", async () => {
    const { panels, channel } = await start();
    channel.beforeSend = () => Bun.sleep(20);
    await Promise.all([panels.refresh(GUILD), panels.refresh(GUILD)]);
    expect(channel.posted.size).toBe(1);
  });

  test("a panel deleted while the bot was away is posted again", async () => {
    const { panels, channel, store } = await start();
    store.setMessage(GUILD, CHANNEL, "gone");
    await panels.refresh(GUILD);
    expect(store.get(GUILD)?.messageId).toBe(`${CHANNEL}-m1`);
    expect(channel.posted.size).toBe(1);
  });

  test("a panel turned off while it was being posted does not stay", async () => {
    const { panels, channel, store } = await start();
    channel.beforeSend = () => {
      panels.forget(GUILD);
      return Promise.resolve();
    };
    await panels.refresh(GUILD);
    expect(channel.posted.size).toBe(0);
    expect(store.get(GUILD)).toBeUndefined();
  });

  test("only the panel's own deletion clears it, and a deleted channel turns the feature off", async () => {
    const { panels, store } = await start();
    await panels.refresh(GUILD);
    panels.messagesDeleted(GUILD, ["someone-else"]);
    expect(store.get(GUILD)?.messageId).toBe(`${CHANNEL}-m1`);
    panels.messagesDeleted(GUILD, ["x", `${CHANNEL}-m1`]);
    expect(store.get(GUILD)?.messageId).toBeNull();
    panels.channelDeleted(GUILD, "another");
    expect(store.get(GUILD)).toBeDefined();
    panels.channelDeleted(GUILD, CHANNEL);
    expect(store.get(GUILD)).toBeUndefined();
  });

  test("a failure does not stop later refreshes", async () => {
    const { panels, channel } = await start();
    channel.beforeSend = () => Promise.reject(new Error("Missing Permissions"));
    await panels.refresh(GUILD);
    channel.beforeSend = () => Promise.resolve();
    await panels.refresh(GUILD);
    expect(channel.posted.size).toBe(1);
  });
});

describe("the usual player message next to a panel", () => {
  test("is posted in other channels, but not in the music channel", async () => {
    const { panels, channel, other, client, harness } = await start(["Now"]);
    const { state, t, lavalink } = harness.ctx;
    const messages = new PlayerMessages({ client, manager: lavalink.manager, state, t, panels });
    await messages.send(channel as never, harness.player);
    expect(channel.posted.size).toBe(0);
    expect(messages.has(GUILD)).toBe(false);
    await messages.send(other as never, harness.player);
    expect(other.posted.size).toBe(1);
    await panels.refresh(GUILD);
    expect(channel.posted.size).toBe(1);
  });
});

describe("the player message in other channels", () => {
  test("survives a failed edit, but is given up once it is deleted", async () => {
    const { panels, other, client, harness } = await start(["Now"]);
    const { state, t, lavalink } = harness.ctx;
    const messages = new PlayerMessages({ client, manager: lavalink.manager, state, t, panels });
    await messages.send(other as never, harness.player);
    const failWith = (error: Error) => Object.assign(other.messages, { edit: () => Promise.reject(error) });
    failWith(new Error("Service Unavailable"));
    await messages.update(GUILD);
    expect(messages.has(GUILD)).toBe(true);
    failWith(discordError(10008));
    await messages.update(GUILD);
    expect(messages.has(GUILD)).toBe(false);
  });
});

describe("what was posted while the bot was away", () => {
  // The panel is message 1000, already posted before the bot went down.
  async function away() {
    const setup = await start();
    setup.channel.posted.set("1000", {});
    setup.store.setMessage(GUILD, CHANNEL, "1000");
    const back = async () => {
      setup.panels.catchUp();
      await setup.panels.refresh(GUILD);
    };
    return { ...setup, back };
  }

  test("is deleted below the panel; older, pinned and system messages stay", async () => {
    const { channel, store, back } = await away();
    channel.add("5");
    channel.add("1001");
    channel.add("1002", { pinned: true });
    channel.add("1003", { system: true });
    channel.add("1004");
    await back();
    expect([...channel.posted.keys()].sort()).toEqual(["1000", "1002", "1003", "5"]);
    expect(store.get(GUILD)?.messageId).toBe("1000");
  });

  test("also when it is more than one page", async () => {
    const { channel, back } = await away();
    for (let id = 1001; id <= 1250; id++) channel.add(String(id));
    await back();
    expect([...channel.posted.keys()]).toEqual(["1000"]);
    expect(channel.log.filter((entry) => entry.startsWith("bulk"))).toEqual(["bulk 100", "bulk 100", "bulk 50"]);
  });

  test("stays when the panel itself is gone: a new one is posted and nothing is deleted", async () => {
    const { channel, store, back } = await away();
    channel.posted.delete("1000");
    channel.add("1001");
    await back();
    expect(channel.posted.has("1001")).toBe(true);
    expect(channel.log).toEqual([`send ${CHANNEL}-m1`]);
    expect(store.get(GUILD)?.messageId).toBe(`${CHANNEL}-m1`);
  });
});

test("quiet notices are left out in the music channel only; others still show there", async () => {
  const { panels, channel, other, client, harness } = await start(["Now"]);
  const { state, t, lavalink } = harness.ctx;
  const messages = new PlayerMessages({ client, manager: lavalink.manager, state, t, panels });
  harness.player.textChannelId = CHANNEL;
  await messages.sendToPlayerChannel(GUILD, "queue ended", { quiet: true });
  expect(channel.posted.size).toBe(0);
  await messages.sendToPlayerChannel(GUILD, "cannot play this");
  expect(channel.posted.size).toBe(1);
  harness.player.textChannelId = other.id;
  await messages.sendToPlayerChannel(GUILD, "queue ended", { quiet: true });
  expect(other.posted.size).toBe(1);
});

test("a panel in the old embed layout is replaced by a card", async () => {
  const { panels, channel, store } = await start();
  channel.posted.set("1000", { embeds: [] });
  store.setMessage(GUILD, CHANNEL, "1000");
  const { edit } = channel.messages;
  channel.messages.edit = (id, options) => (id === "1000" ? Promise.reject(Object.assign(new Error("Invalid Form Body"), { status: 400, code: 50035 })) : edit(id, options));
  await panels.refresh(GUILD);
  expect(store.get(GUILD)?.messageId).toBe(`${CHANNEL}-m1`);
  expect([...channel.posted.keys()]).toEqual([`${CHANNEL}-m1`]);
});

test("the panel shows the bot's picture when idle and the song when playing", async () => {
  const idle = await start();
  await idle.panels.refresh(GUILD);
  expect(JSON.stringify([...idle.channel.posted.values()])).toContain(AVATAR);
  const playing = await start(["Now", "A", "B"]);
  await playing.panels.refresh(GUILD);
  const shown = JSON.stringify([...playing.channel.posted.values()]);
  expect(shown).toContain("### Now");
  expect(shown).toContain("2 songs");
});

test("a refresh that failed says so, and one that worked does too", async () => {
  const { panels, channel } = await start();
  channel.beforeSend = () => Promise.reject(new Error("Service Unavailable"));
  expect(await panels.refresh(GUILD)).toBe(false);
  channel.beforeSend = () => Promise.resolve();
  expect(await panels.refresh(GUILD)).toBe(true);
});
