import { afterEach, describe, expect, jest, test } from "bun:test";
import { PermissionFlagsBits } from "discord.js";
import { readNotice } from "../testing/cards.ts";
import { fakeTrack } from "../testing/fakeLavalink.ts";
import { GUILD, type LavalinkHarness, startLavalinkHarness, testContext } from "../testing/lavalinkHarness.ts";
import { handleMusicMessage, RequestCooldown, tidyReply } from "./musicRequests.ts";

const MUSIC = "777777777777777777";
let harness: LavalinkHarness | undefined;

afterEach(async () => {
  jest.useRealTimers();
  await harness?.close();
  harness = undefined;
});

async function start({ available = true, allowedRoles = [] as string[] } = {}) {
  harness = await startLavalinkHarness(["Song A", "Song B", "Song C"].map((title) => fakeTrack(title)));
  const base = testContext(harness.manager, { available });
  const panels = { isMusicChannel: (_guildId: string, channelId: string) => channelId === MUSIC };
  const ctx = { ...base, config: { ...base.config, allowedRoles }, panels };
  // No waiting between requests unless a test asks for it.
  const type = async (content: string, options: Parameters<typeof message>[1] = {}, limiter = new RequestCooldown()) => {
    const typed = message(content, options);
    await handleMusicMessage(typed, ctx, limiter);
    return typed;
  };
  return { ctx, type, player: () => harness?.manager.getPlayer(GUILD) };
}

interface TypedOptions {
  voice?: string | null;
  bot?: boolean;
  author?: string;
  system?: boolean;
  channelId?: string;
  roles?: string[];
  admin?: boolean;
}

function message(content: string, { voice = "v1", bot = false, author = "42", system = false, channelId = MUSIC, roles = [], admin = false }: TypedOptions = {}) {
  const answers: string[] = [];
  const state = { deleted: 0, answers };
  return Object.assign(state, {
    author: { id: author, bot },
    client: { user: { id: "99" } },
    system,
    guildId: GUILD,
    channelId,
    content,
    member: { roles, voice: { channelId: voice }, permissions: { has: (bit: bigint) => admin && bit === PermissionFlagsBits.Administrator } },
    delete: () => Promise.resolve(void state.deleted++),
    channel: {
      send: (options: Parameters<typeof readNotice>[0]) => {
        answers.push(readNotice(options)?.content ?? "");
        return Promise.resolve({ delete: () => Promise.resolve() });
      },
    },
  });
}

describe("typing in the music channel", () => {
  test("plays the first result, deletes the message and says so", async () => {
    const { type, player } = await start();
    const typed = await type("Song");
    expect(typed.deleted).toBe(1);
    expect(typed.answers).toEqual(["<@42> Added **Song A** to the queue."]);
    expect(player()).toMatchObject({ voiceChannelId: "v1", textChannelId: MUSIC });
    expect(player()?.queue.current?.info.title).toBe("Song A");
    expect(player()?.queue.current?.requester).toEqual(typed.author);
  });

  test("links work with or without <>, and playlists are queued whole", async () => {
    const { type, player } = await start();
    harness?.fake.addPlaylist("https://1.1.1.1/list", "Mix", [fakeTrack("P1"), fakeTrack("P2")]);
    expect((await type("<https://1.1.1.1/list>")).answers).toEqual(["<@42> Added playlist **Mix** to the queue."]);
    expect(player()?.queue.tracks.map((track) => track.info.title)).toEqual(["P2"]);
  });

  test("songs queue in the order they were typed", async () => {
    const { type, player } = await start();
    await Promise.all([type("Song B"), type("Song C"), type("Song A")]);
    const { queue } = player() ?? {};
    expect([queue?.current, ...(queue?.tracks ?? [])].map((track) => track?.info.title)).toEqual(["Song B", "Song C", "Song A"]);
  });
});

describe("messages that queue nothing", () => {
  test("the bot's own messages, system messages and other channels are left alone", async () => {
    const { type, player } = await start();
    for (const options of [{ author: "99", bot: true }, { system: true }, { channelId: "elsewhere" }]) {
      const typed = await type("Song", options);
      expect([typed.deleted, typed.answers]).toEqual([0, []]);
    }
    expect(player()).toBeUndefined();
  });

  test("messages of other bots are deleted, and neither played nor answered", async () => {
    const { type, player } = await start();
    const typed = await type("Song", { bot: true });
    expect([typed.deleted, typed.answers]).toEqual([1, []]);
    expect(player()).toBeUndefined();
  });

  test("everything else gets a short answer and no player", async () => {
    const { ctx, type, player } = await start();
    const cases: [string, TypedOptions, string][] = [
      ["Song", { voice: null }, ctx.t("NOT_IN_VOICE")],
      ["  ", {}, ctx.t("MUSIC_EMPTY")],
      ["x".repeat(501), {}, ctx.t("QUERY_NOT_ALLOWED")],
      ["http://127.0.0.1/x", {}, ctx.t("QUERY_NOT_ALLOWED")],
      ["nothing matches", {}, ctx.t("NO_RESULTS")],
    ];
    for (const [content, options, answer] of cases) {
      const typed = await type(content, options);
      expect(typed.answers).toEqual([`<@42> ${answer}`]);
      expect(typed.deleted).toBe(1);
      expect(player()).toBeUndefined();
    }
  });

  test("someone in another voice channel cannot add songs", async () => {
    const { ctx, type, player } = await start();
    await type("Song A");
    expect((await type("Song B", { voice: "v2" })).answers).toEqual([`<@42> ${ctx.t("ERROR_SAME_VOICE_CHANNEL")}`]);
    expect(player()?.queue.tracks).toEqual([]);
  });

  test("ALLOWED_ROLES and an unavailable Lavalink are respected", async () => {
    const { ctx, type } = await start({ allowedRoles: ["1"], available: false });
    expect((await type("Song", { roles: ["2"] })).answers).toEqual([`<@42> ${ctx.t("NO_PERMISSION")}`]);
    expect((await type("Song", { roles: ["1"] })).answers).toEqual([`<@42> ${ctx.t("LAVALINK_UNAVAILABLE")}`]);
    expect((await type("Song", { admin: true })).answers).toEqual([`<@42> ${ctx.t("LAVALINK_UNAVAILABLE")}`]);
  });

  test("a second song too soon is answered once, then ignored, and always deleted", async () => {
    const { ctx, type, player } = await start();
    const limiter = new RequestCooldown();
    const typed = [await type("Song A", {}, limiter), await type("Song B", {}, limiter), await type("Song C", {}, limiter)];
    expect(typed.map(({ answers }) => answers.length)).toEqual([1, 1, 0]);
    expect(typed[1]?.answers).toEqual([`<@42> ${ctx.t("MUSIC_SLOW_DOWN")}`]);
    expect(typed.map(({ deleted }) => deleted)).toEqual([1, 1, 1]);
    expect(player()?.queue.tracks).toEqual([]);
  });
});

test("the cooldown ends after 3 seconds and is per person", () => {
  let now = 0;
  const limiter = new RequestCooldown(() => now);
  expect([limiter.check("a"), limiter.check("a"), limiter.check("a"), limiter.check("b")]).toEqual(["ready", "warn", "ignore", "ready"]);
  now = 3000;
  expect(limiter.check("a")).toBe("ready");
});

describe("tidyReply", () => {
  function deletedAfter(ms: number, view: { ephemeral?: boolean | null; channelId?: string; commandName?: string }): boolean {
    jest.useFakeTimers();
    let deleted = false;
    const deleteReply = () => Promise.resolve(void (deleted = true));
    tidyReply({ guildId: GUILD, channelId: MUSIC, ephemeral: false, commandName: "play", ...view, deleteReply }, { isMusicChannel: (_g, channelId) => channelId === MUSIC });
    jest.advanceTimersByTime(ms);
    jest.useRealTimers();
    return deleted;
  }

  test("removes public replies in the music channel, votes after a minute", () => {
    expect(deletedAfter(5000, {})).toBe(true);
    expect(deletedAfter(5000, { commandName: "skip" })).toBe(false);
    expect(deletedAfter(60_000, { commandName: "skip" })).toBe(true);
  });

  test("never touches private replies, updated messages or other channels", () => {
    for (const view of [{ ephemeral: true }, { ephemeral: null }, { channelId: "elsewhere" }]) expect(deletedAfter(60_000, view)).toBe(false);
  });
});
