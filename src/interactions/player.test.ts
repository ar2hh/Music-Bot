import { afterEach, describe, expect, test } from "bun:test";
import { MessageFlags } from "discord.js";
import type { Track } from "lavalink-client";
import { buildPlayerCard } from "../discord/playerCard.ts";
import { type PlayerHarness, startPlayerHarness } from "../testing/playerHarness.ts";
import { readCard } from "../testing/cards.ts";
import { contents, playbackStub } from "../testing/playbackStubs.ts";
import { handlePlayerButton, playerComponents } from "./player.ts";

let harness: PlayerHarness | undefined;

afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

async function start(titles: string[]): Promise<PlayerHarness> {
  harness = await startPlayerHarness(titles);
  return harness;
}

async function press(h: PlayerHarness, action: string, voiceChannelId?: string | null) {
  const interaction = playbackStub({ customId: `player:${action}`, voiceChannelId });
  await handlePlayerButton(interaction, h.ctx);
  return interaction.calls;
}

describe("player buttons", () => {
  test("are handled under the player prefix", () => {
    expect(playerComponents).toEqual([{ prefix: "player", handle: handlePlayerButton }]);
  });

  test("need the member in the player's voice channel", async () => {
    const h = await start(["Song A"]);
    for (const channel of [null, "555555555555555555"]) {
      expect(contents(await press(h, "playpause", channel))).toEqual([h.ctx.t("NOT_IN_VOICE")]);
    }
    expect(h.player.paused).toBe(false);
  });

  test("without a player answer NOTHING_PLAYING", async () => {
    const h = await start([]);
    const interaction = playbackStub({ customId: "player:skip", guildId: "999999999999999999" });
    await handlePlayerButton(interaction, h.ctx);
    expect(contents(interaction.calls)).toEqual([h.ctx.t("NOTHING_PLAYING")]);
  });

  test("each button runs its action and answers ephemerally with the result", async () => {
    const h = await start(["Song A"]);
    const answers: (string | null | undefined)[] = [];
    for (const action of ["playpause", "playpause", "loop", "shuffle", "clear", "skip", "back", "stop"]) {
      const calls = await press(h, action);
      expect(calls.map((call) => [call.method, call.options.flags])).toEqual([["reply", MessageFlags.Ephemeral]]);
      answers.push(...contents(calls));
    }
    const { t } = h.ctx;
    expect(answers).toEqual([
      t("PAUSED"),
      t("RESUMED"),
      t("LOOP_TRACK_ENABLED"),
      t("QUEUE_EMPTY"),
      t("QUEUE_EMPTY"),
      t("QUEUE_EMPTY"),
      t("NO_PREVIOUS_SONG"),
      t("STOPPED_PLAYBACK"),
    ]);
    expect(h.ctx.lavalink.manager.getPlayer(h.player.guildId)).toBeUndefined();
  });

  test("stop in a 24/7 guild stops playback and empties the queue but stays in voice", async () => {
    const h = await start(["Song A", "Song B"]);
    h.ctx.settings.setAlwaysOn(h.player.guildId, true);

    expect(contents(await press(h, "stop"))).toEqual([h.ctx.t("STOPPED_PLAYBACK")]);

    expect(h.ctx.lavalink.manager.getPlayer(h.player.guildId)).toBe(h.player);
    expect(h.player.queue.tracks).toEqual([]);
    expect(h.fake.players.get(h.player.guildId)?.track).toBeNull();
    expect(h.fake.requests.some((r) => r.method === "DELETE")).toBe(false);
  });

  test("the queue button shows the first queue page ephemerally", async () => {
    const h = await start(["Song A", "Song B"]);
    const [call] = await press(h, "queue");
    expect(call?.method).toBe("reply");
    expect(call?.options.flags).toEqual([MessageFlags.IsComponentsV2, MessageFlags.Ephemeral]);
    expect(readCard(call?.options).title).toBe("Queue • 1 tracks");
  });

  test("the queue button on an empty queue answers QUEUE_EMPTY", async () => {
    const h = await start(["Song A"]);
    expect(contents(await press(h, "queue"))).toEqual([h.ctx.t("QUEUE_EMPTY")]);
  });
});

describe("player buttons", () => {
  test("unknown actions are ignored", async () => {
    const h = await start(["Song A"]);
    expect(await press(h, "constructor")).toEqual([]);
    expect(await press(h, "")).toEqual([]);
  });
});

describe("the music channel panel's extra buttons", () => {
  test("change the volume by 10, toggle autoplay and replay", async () => {
    const h = await start(["Song A"]);
    await h.player.setVolume(95);
    expect(contents(await press(h, "volumeup"))).toEqual(["🔊 Volume set to **100%**"]);
    expect(contents(await press(h, "volumedown"))).toEqual(["🔊 Volume set to **90%**"]);
    expect(contents(await press(h, "autoplay"))).toEqual([h.ctx.t("AUTOPLAY_ENABLED")]);
    expect(contents(await press(h, "replay"))).toEqual([h.ctx.t("REPLAYED")]);
  });
});

describe("the rewind and forward buttons", () => {
  const position = (h: PlayerHarness) => h.fake.players.get(h.player.guildId)?.state.position;

  test("move 10 seconds from where the song is, paused or not", async () => {
    const h = await start(["Song A"]);
    await h.player.pause();
    await h.player.seek(60_000);
    expect(contents(await press(h, "forward"))).toEqual(["⏩ Moved to **1:10**."]);
    expect(contents(await press(h, "rewind"))).toEqual(["⏩ Moved to **1:00**."]);
    expect(position(h)).toBe(60_000);
    expect(h.player.paused).toBe(true);
  });

  test("stay inside the song", async () => {
    const h = await start(["Song A"]);
    await h.player.pause();
    await h.player.seek(4000);
    expect(contents(await press(h, "rewind"))).toEqual(["⏩ Moved to **0:00**."]);
    await h.player.seek(175_000);
    expect(contents(await press(h, "forward"))).toEqual(["⏩ Moved to **3:00**."]);
    expect(position(h)).toBe(180_000);
  });

  test("refuse a live stream and people outside the channel", async () => {
    const h = await start(["Song A"]);
    expect(contents(await press(h, "forward", null))).toEqual([h.ctx.t("NOT_IN_VOICE")]);
    Object.assign(h.player.queue.current?.info ?? {}, { isStream: true });
    expect(contents(await press(h, "forward"))).toEqual([h.ctx.t("SEEK_UNAVAILABLE")]);
  });
});

describe("the more options menu", () => {
  async function pick(h: PlayerHarness, value: string) {
    const interaction = playbackStub({ customId: "player:more:0", values: [value] });
    await handlePlayerButton(interaction, h.ctx);
    return contents(interaction.calls);
  }

  test("runs what was picked, and gets a new id so it can be picked again", async () => {
    const h = await start(["Song A", "Song B"]);
    const id = () => /player:more:\d+/.exec(JSON.stringify(buildPlayerCard(h.player, h.player.queue.current as Track, { t: h.ctx.t, autoplay: false }).components))?.[0];
    expect(id()).toBe("player:more:0");
    expect(await pick(h, "loop")).toEqual([h.ctx.t("LOOP_TRACK_ENABLED")]);
    expect(id()).toBe("player:more:1");
    expect(await pick(h, "clear")).toEqual([h.ctx.t("QUEUE_CLEARED")]);
    expect(id()).toBe("player:more:2");
  });

  test("ignores a value it does not know", async () => {
    const h = await start(["Song A"]);
    expect(await pick(h, "nonsense")).toEqual([]);
  });
});
