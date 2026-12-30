import { afterEach, describe, expect, test } from "bun:test";
import { openDatabase } from "../db.ts";
import { type MusicChannelStore, openMusicChannels } from "../settings/musicChannels.ts";
import { discordError } from "../testing/discordStubs.ts";
import { AVATAR, FakeChannel, fakeClient } from "../testing/musicChannelStubs.ts";
import { GUILD, type PlayerHarness, startPlayerHarness } from "../testing/playerHarness.ts";
import { buildPanel, MusicPanels, type PanelView } from "./musicPanel.ts";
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

const json = (view: PanelView) => ({ embed: view.embeds[0]?.toJSON(), rows: view.components.map((row) => row.toJSON().components) });
const ids = (view: PanelView) => json(view).rows.map((row) => row.map((button) => ("custom_id" in button ? button.custom_id : "")));

describe("buildPanel", () => {
  test("idle: the hint, the picture and buttons that cannot be pressed", async () => {
    const { t } = await start();
    const { embed, rows } = json(buildPanel(undefined, { t, autoplay: false, bannerUrl: AVATAR }));
    expect(embed?.description).toBe(t("MUSIC_IDLE"));
    expect(embed?.image?.url).toBe(AVATAR);
    expect(rows.flat().every((button) => button.disabled)).toBe(true);
  });

  test("playing: the song, its progress and how many songs wait, without listing them", async () => {
    const { harness, t } = await start(["Now", "A", "B"]);
    await harness.player.seek(90_000);
    await harness.player.pause();
    const view = buildPanel(harness.player, { t, autoplay: true, bannerUrl: AVATAR });
    const { embed, rows } = json(view);
    expect(embed?.description).toContain("[Now]");
    expect(embed?.description).toEndWith("\n\n1:30 ━━━━━━━━🔘──────── 3:00");
    expect(embed?.fields?.map((field) => field.value)).toContain("2 songs");
    expect(JSON.stringify(embed)).not.toContain("1. A");
    expect(embed?.image).toBeUndefined();
    expect(embed?.timestamp).toBeUndefined();
    expect(rows.flat().some((button) => button.disabled)).toBe(false);
    expect(ids(view)).toEqual([
      ["player:back", "player:playpause", "player:skip", "player:stop", "player:replay"],
      ["player:shuffle", "player:loop", "player:queue", "player:clear", "player:autoplay"],
      ["player:rewind", "player:forward", "player:volumedown", "player:volumeup"],
    ]);
  });
});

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
    const failWith = (error: Error) => Object.assign(other.messages, { fetch: () => Promise.reject(error) });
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
