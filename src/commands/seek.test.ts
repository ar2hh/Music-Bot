import { afterEach, describe, expect, test } from "bun:test";
import { type PlayerHarness, startPlayerHarness } from "../testing/playerHarness.ts";
import { ephemeralReply, playbackStub } from "../testing/playbackStubs.ts";
import { parsePosition, seekCommand } from "./seek.ts";

let harness: PlayerHarness | undefined;

afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

// The fake tracks last 3 minutes.
async function start(options?: { idle?: boolean }): Promise<PlayerHarness> {
  harness = await startPlayerHarness(["Song A"], options);
  return harness;
}

async function run(h: PlayerHarness, position: string) {
  const interaction = Object.assign(playbackStub(), { options: { getString: () => position } });
  await seekCommand.execute(interaction, h.ctx);
  return interaction.calls;
}

const patches = (h: PlayerHarness) => h.fake.requests.filter((request) => request.method === "PATCH").length;

describe("parsePosition", () => {
  test("reads clock times, seconds and units", () => {
    const times = { "1:30": 90, " 01:05 ": 65, "0:00": 0, "90:00": 5400, "1:02:03": 3723, "90": 90, "0": 0, "1m30s": 90, "1M 30S": 90, "2m": 120, "45s": 45, "1h2m3s": 3723 };
    for (const [text, seconds] of Object.entries(times)) expect({ text, ms: parsePosition(text) }).toEqual({ text, ms: seconds * 1000 });
  });

  test("refuses anything else", () => {
    for (const text of ["", " ", "abc", "-5", "1.5", "1:5", "1:60", "1:75:00", ":30", "1:", "1:2:3:4", "30s1m", "m"]) {
      expect({ text, ms: parsePosition(text) }).toEqual({ text, ms: undefined });
    }
  });
});

describe("/seek", () => {
  test("moves the song and says where to", async () => {
    const h = await start();
    expect(await run(h, "1:30")).toEqual([ephemeralReply("⏩ Moved to **1:30**.")]);
    expect(h.player.lastPosition).toBe(90_000);
  });

  test("a time it cannot read or past the end leaves the song alone", async () => {
    const h = await start();
    const sent = patches(h);
    expect(await run(h, "soon")).toEqual([ephemeralReply(h.ctx.t("SEEK_INVALID"))]);
    expect(await run(h, "3:00")).toEqual([ephemeralReply("❌ This song is only **3:00** long.")]);
    expect(patches(h)).toBe(sent);
  });

  test("refuses a member outside the bot's voice channel", async () => {
    const h = await start();
    const sent = patches(h);
    const interaction = Object.assign(playbackStub({ voiceChannelId: null }), { options: { getString: () => "1:30" } });
    await seekCommand.execute(interaction, h.ctx);
    expect(interaction.calls).toEqual([ephemeralReply(h.ctx.t("ERROR_SAME_VOICE_CHANNEL"))]);
    expect(patches(h)).toBe(sent);
  });

  test("refuses a live stream", async () => {
    const h = await start();
    Object.assign(h.player.queue.current?.info ?? {}, { isStream: true });
    expect(await run(h, "9:00")).toEqual([ephemeralReply(h.ctx.t("SEEK_UNAVAILABLE"))]);
  });

  test("an idle player answers NOTHING_PLAYING", async () => {
    const h = await start({ idle: true });
    expect(await run(h, "1:30")).toEqual([ephemeralReply(h.ctx.t("NOTHING_PLAYING"))]);
  });
});
