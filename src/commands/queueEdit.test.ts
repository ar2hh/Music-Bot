import { afterEach, describe, expect, test } from "bun:test";
import { type PlayerHarness, startPlayerHarness } from "../testing/playerHarness.ts";
import { ephemeralReply, playbackStub } from "../testing/playbackStubs.ts";
import { moveCommand, queueEditCommands, removeCommand, replayCommand } from "./queueEdit.ts";

let harness: PlayerHarness | undefined;

afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

async function start(titles: string[]): Promise<PlayerHarness> {
  harness = await startPlayerHarness(titles);
  return harness;
}

function slash(numbers: Record<string, number> = {}, voiceChannelId?: string | null) {
  return Object.assign(playbackStub({ voiceChannelId }), { options: { getInteger: (name: string) => numbers[name] ?? 0 } });
}

const queued = (h: PlayerHarness) => h.player.queue.tracks.map((track) => track.info.title);

describe("/remove", () => {
  test("takes out only the song with that number", async () => {
    const h = await start(["Now", "A", "B", "C"]);
    const interaction = slash({ position: 2 });
    await removeCommand.execute(interaction, h.ctx);
    expect(interaction.calls).toEqual([ephemeralReply("🗑️ Removed **B** from the queue.")]);
    expect(queued(h)).toEqual(["A", "C"]);
    expect(h.player.queue.current?.info.title).toBe("Now");
  });

  test("a number past the queue changes nothing, and an empty queue says so", async () => {
    const h = await start(["Now", "A"]);
    const past = slash({ position: 2 });
    await removeCommand.execute(past, h.ctx);
    expect(past.calls).toEqual([ephemeralReply("❌ Pick a position from 1 to 1.")]);
    expect(queued(h)).toEqual(["A"]);

    await removeCommand.execute(slash({ position: 1 }), h.ctx);
    const empty = slash({ position: 1 });
    await removeCommand.execute(empty, h.ctx);
    expect(empty.calls).toEqual([ephemeralReply(h.ctx.t("QUEUE_EMPTY"))]);
  });

  test("works while autoplay is on", async () => {
    const h = await start(["Now", "A", "B"]);
    h.ctx.state.setAutoplay(h.player.guildId, true);
    await removeCommand.execute(slash({ position: 1 }), h.ctx);
    expect(queued(h)).toEqual(["B"]);
  });
});

describe("/move", () => {
  test("moves a song up, down and nowhere, keeping the rest in order", async () => {
    const h = await start(["Now", "A", "B", "C", "D"]);
    const up = slash({ from: 3, to: 1 });
    await moveCommand.execute(up, h.ctx);
    expect(up.calls).toEqual([ephemeralReply("↕️ Moved **C** to position 1.")]);
    expect(queued(h)).toEqual(["C", "A", "B", "D"]);
    await moveCommand.execute(slash({ from: 1, to: 4 }), h.ctx);
    expect(queued(h)).toEqual(["A", "B", "D", "C"]);
    await moveCommand.execute(slash({ from: 2, to: 2 }), h.ctx);
    expect(queued(h)).toEqual(["A", "B", "D", "C"]);
  });

  test("refuses either number when it is past the queue", async () => {
    const h = await start(["Now", "A", "B"]);
    for (const places of [{ from: 3, to: 1 }, { from: 1, to: 3 }]) {
      const interaction = slash(places);
      await moveCommand.execute(interaction, h.ctx);
      expect(interaction.calls).toEqual([ephemeralReply("❌ Pick a position from 1 to 2.")]);
    }
    expect(queued(h)).toEqual(["A", "B"]);
  });
});

test("/replay goes back to the start and keeps the queue", async () => {
  const h = await start(["Now", "A"]);
  await h.player.seek(60_000);
  const interaction = slash();
  await replayCommand.execute(interaction, h.ctx);
  expect(interaction.calls).toEqual([ephemeralReply(h.ctx.t("REPLAYED"))]);
  expect(h.fake.requests.at(-1)?.body).toMatchObject({ position: 0 });
  expect(queued(h)).toEqual(["A"]);
});

test("all of them need the member in the bot's voice channel", async () => {
  const h = await start(["Now", "A", "B"]);
  expect(queueEditCommands.map((command) => command.data.name)).toEqual(["remove", "move", "replay"]);
  for (const command of [removeCommand, moveCommand, replayCommand]) {
    const interaction = slash({ position: 1, from: 1, to: 2 }, null);
    await command.execute(interaction, h.ctx);
    expect(interaction.calls).toEqual([ephemeralReply(h.ctx.t("ERROR_SAME_VOICE_CHANNEL"))]);
  }
  expect(queued(h)).toEqual(["A", "B"]);
});
