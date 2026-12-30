import { afterEach, describe, expect, test } from "bun:test";
import { GUILD, type PlayerHarness, startPlayerHarness } from "../testing/playerHarness.ts";
import { progressLine, type ProgressView, startProgressUpdates } from "./progress.ts";

let harness: PlayerHarness | undefined;
let stop: (() => void) | undefined;

afterEach(async () => {
  stop?.();
  stop = undefined;
  await harness?.close();
  harness = undefined;
});

const at = (position: number, extra: Partial<ProgressView> = {}): ProgressView => ({ position, lastPosition: position, paused: false, ...extra });
const song = { duration: 160_000, isStream: false };

describe("progressLine", () => {
  test("moves the dot from the start to the end", () => {
    expect(progressLine(at(0), song)).toBe("0:00 🔘──────────────── 2:40");
    expect(progressLine(at(80_000), song)).toBe("1:20 ━━━━━━━━🔘──────── 2:40");
    expect(progressLine(at(160_000), song)).toBe("2:40 ━━━━━━━━━━━━━━━━🔘 2:40");
  });

  test("never leaves the song, and stands still while paused", () => {
    expect(progressLine(at(999_999), song)).toBe(progressLine(at(160_000), song));
    expect(progressLine(at(-5), song)).toBe(progressLine(at(0), song));
    expect(progressLine(at(90_000, { lastPosition: 80_000, paused: true }), song)).toStartWith("1:20 ");
  });

  test("a stream or a song of unknown length has no line", () => {
    expect(progressLine(at(5000), { duration: 9e15, isStream: true })).toBe("🔴 LIVE");
    expect(progressLine(at(5000), { duration: 0, isStream: false })).toBe("🔴 LIVE");
  });
});

describe("startProgressUpdates", () => {
  async function updatesWhile(prepare: (h: PlayerHarness) => unknown, alone = false): Promise<string[]> {
    harness = await startPlayerHarness(["Song A"]);
    await prepare(harness);
    const updated: string[] = [];
    stop = startProgressUpdates(harness.ctx.lavalink.manager, { isAlone: () => alone, update: (guildId) => Promise.resolve(void updated.push(guildId)) }, 10);
    await Bun.sleep(45);
    return updated;
  }

  test("updates a playing server again and again, until stopped", async () => {
    const updated = await updatesWhile(() => undefined);
    expect(updated.length).toBeGreaterThan(1);
    expect(new Set(updated)).toEqual(new Set([GUILD]));
    stop?.();
    const count = updated.length;
    await Bun.sleep(30);
    expect(updated).toHaveLength(count);
  });

  test("leaves out a paused player", async () => {
    expect(await updatesWhile((h) => h.player.pause())).toEqual([]);
  });

  test("leaves out a live stream", async () => {
    expect(await updatesWhile((h) => Object.assign(h.player.queue.current?.info ?? {}, { isStream: true }))).toEqual([]);
  });

  test("leaves out a bot alone in its channel", async () => {
    expect(await updatesWhile(() => undefined, true)).toEqual([]);
  });
});
