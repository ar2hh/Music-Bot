import { afterEach, describe, expect, test } from "bun:test";
import type { GuildMember } from "discord.js";
import { handlePlayerButton } from "../interactions/player.ts";
import { handleQueueComponent } from "../interactions/queue.ts";
import { type PlayerHarness, startPlayerHarness, VOICE, waitUntil } from "../testing/playerHarness.ts";
import { ephemeralReply, playbackStub } from "../testing/playbackStubs.ts";
import { playback } from "./playback.ts";
import { replayCommand } from "./queueEdit.ts";
import { resetVotesOnStart, votesNeeded } from "./voteSkip.ts";

// The harness queues every song for this user.
const REQUESTER = "444444444444444444";
const [ANN, BOB, CAT, DAN] = ["1", "2", "3", "4"] as const;

let harness: PlayerHarness | undefined;

afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

async function start(titles = ["Song A", "Song B", "Song C"]): Promise<PlayerHarness> {
  harness = await startPlayerHarness(titles);
  resetVotesOnStart(harness.ctx.lavalink.manager);
  return harness;
}

// A member in the bot's channel with these people and one music bot.
function memberOf(userId: string, people: readonly string[]): GuildMember {
  const users = [...people.map((id) => ({ id, bot: false })), { id: "99", bot: true }];
  const members = new Map(users.map((user) => [user.id, { user }]));
  return { user: { id: userId }, voice: { channelId: VOICE, channel: { members } } } as unknown as GuildMember;
}

interface PressOptions {
  admin?: boolean;
  button?: boolean;
  action?: "skip" | "stop";
}

function interactionOf(userId: string, people: readonly string[], admin: boolean, customId: string) {
  return Object.assign(playbackStub({ customId, values: ["1:1"] }), { member: memberOf(userId, people), memberPermissions: { has: () => admin } });
}

async function press(h: PlayerHarness, userId: string, people: readonly string[], { admin = false, button = false, action = "skip" }: PressOptions = {}) {
  const interaction = interactionOf(userId, people, admin, `player:${action}`);
  await (button ? handlePlayerButton(interaction, h.ctx) : playback[action].execute(interaction, h.ctx));
  return interaction.calls;
}

const current = (h: PlayerHarness) => h.fake.players.get(h.player.guildId)?.track?.info.title;
const skipped = (h: PlayerHarness) => [ephemeralReply(h.ctx.t("SONG_SKIPPED"))];

test("half of the listeners is enough", () => {
  expect([0, 1, 2, 3, 4, 5, 10].map(votesNeeded)).toEqual([1, 1, 1, 2, 2, 3, 5]);
});

describe("skipping", () => {
  test("one or two listeners skip at once", async () => {
    const h = await start();
    expect(await press(h, ANN, [ANN, BOB])).toEqual(skipped(h));
    await waitUntil(() => current(h) === "Song B");
  });

  test("more listeners vote: the first vote is public, a second one by another person skips", async () => {
    const h = await start();
    const people = [ANN, BOB, CAT, DAN];
    expect(await press(h, ANN, people)).toEqual([
      { method: "reply", options: { content: "🗳️ <@1> wants to skip **Song A**: 1 of 2 votes. Press ⏭️ or use `/skip` to agree." } },
    ]);
    expect(await press(h, ANN, people)).toEqual([ephemeralReply("🗳️ You already voted: 1 of 2 votes.")]);
    expect(current(h)).toBe("Song A");
    // The button and the command count together.
    expect(await press(h, BOB, people, { button: true })).toEqual(skipped(h));
    await waitUntil(() => current(h) === "Song B");
  });

  test("votes do not carry over to the next song", async () => {
    const h = await start();
    const people = [ANN, BOB, CAT];
    await press(h, ANN, people);
    await press(h, CAT, people, { admin: true });
    await waitUntil(() => h.player.queue.current?.info.title === "Song B" && current(h) === "Song B");
    const [call] = await press(h, BOB, people);
    expect(call?.options.content).toContain("**Song B**: 1 of 2 votes");
  });

  test("the vote of someone who left does not count", async () => {
    const h = await start();
    await press(h, ANN, [ANN, BOB, CAT, DAN]);
    const [call] = await press(h, BOB, [BOB, CAT, DAN]);
    expect(call?.options.content).toContain("1 of 2 votes");
    expect(current(h)).toBe("Song A");
  });

  test("administrators and whoever added the song skip alone", async () => {
    const h = await start();
    const people = [ANN, BOB, CAT, REQUESTER];
    expect(await press(h, ANN, people, { admin: true })).toEqual(skipped(h));
    await waitUntil(() => h.player.queue.current?.info.title === "Song B" && current(h) === "Song B");
    expect(await press(h, REQUESTER, people)).toEqual(skipped(h));
    await waitUntil(() => current(h) === "Song C");
  });

  test("an autoplay song belongs to nobody", async () => {
    const h = await start();
    const track = h.player.queue.current;
    if (!track) throw new Error("nothing playing");
    track.userData = { ...track.userData, autoplay: 1 };
    const [call] = await press(h, REQUESTER, [ANN, BOB, REQUESTER]);
    expect(call?.options.content).toContain("1 of 2 votes");
  });

  test("with nothing to skip to there is no vote", async () => {
    const h = await start(["Song A"]);
    expect(await press(h, ANN, [ANN, BOB, CAT])).toEqual([ephemeralReply(h.ctx.t("QUEUE_EMPTY"))]);
  });
});

describe("votes and repeated songs", () => {
  test("a looped song starts without its old votes", async () => {
    const h = await start();
    const people = [ANN, BOB, CAT];
    await h.player.setRepeatMode("track");
    await press(h, ANN, people);
    const restarted = new Promise((resolve) => h.ctx.lavalink.manager.once("trackStart", resolve));
    const playing = h.fake.players.get(h.player.guildId);
    const track = playing?.track;
    // Lavalink holds no track once one has finished.
    if (playing) playing.track = null;
    h.fake.sendEvent({ op: "event", type: "TrackEndEvent", guildId: h.player.guildId, track, reason: "finished" });
    await restarted;
    const [call] = await press(h, BOB, people);
    expect(call?.options.content).toContain("**Song A**: 1 of 2 votes");
  });

  test("/replay drops the votes too", async () => {
    const h = await start();
    const people = [ANN, BOB, CAT];
    await press(h, ANN, people);
    await replayCommand.execute(playbackStub(), h.ctx);
    const [call] = await press(h, BOB, people);
    expect(call?.options.content).toContain("1 of 2 votes");
  });
});

test("presses while a skip is on its way get its result and skip one song", async () => {
  const h = await start();
  const skip = h.player.skip.bind(h.player);
  let skips = 0;
  h.player.skip = async (...args) => {
    skips++;
    await Bun.sleep(30);
    return skip(...args);
  };
  const people = [ANN, BOB, CAT, DAN];
  await press(h, ANN, people);
  const answers = await Promise.all([press(h, BOB, people), press(h, CAT, people), press(h, DAN, people, { admin: true })]);
  expect(answers).toEqual([skipped(h), skipped(h), skipped(h)]);
  expect(skips).toBe(1);
});

describe("stopping", () => {
  test("needs its own votes, apart from the skip votes", async () => {
    const h = await start();
    const people = [ANN, BOB, CAT];
    await press(h, ANN, people);
    const [call] = await press(h, BOB, people, { action: "stop" });
    expect(call?.options.content).toBe("🗳️ <@2> wants to stop the music during **Song A**: 1 of 2 votes. Press ⏹️ or use `/stop` to agree.");
    expect(h.ctx.lavalink.manager.getPlayer(h.player.guildId)).toBe(h.player);
    expect(await press(h, CAT, people, { action: "stop", button: true })).toEqual([ephemeralReply(h.ctx.t("STOPPED_PLAYBACK"))]);
    expect(h.ctx.lavalink.manager.getPlayer(h.player.guildId)).toBeUndefined();
  });

  test("the last song can be voted out too, and an administrator stops alone", async () => {
    const h = await start(["Song A"]);
    const people = [ANN, BOB, CAT];
    expect((await press(h, ANN, people, { action: "stop" }))[0]?.options.content).toContain("1 of 2 votes");
    expect(await press(h, DAN, [...people, DAN], { action: "stop", admin: true })).toEqual([ephemeralReply(h.ctx.t("STOPPED_PLAYBACK"))]);
  });
});

test("jumping in the queue is refused where a skip needs votes", async () => {
  const h = await start();
  const refused = interactionOf(ANN, [ANN, BOB, CAT], false, "queue:select");
  await handleQueueComponent(refused, h.ctx);
  expect(refused.calls).toEqual([ephemeralReply(h.ctx.t("VOTE_REQUIRED"))]);
  expect(h.player.queue.tracks).toHaveLength(2);
  await handleQueueComponent(interactionOf(ANN, [ANN, BOB], false, "queue:select"), h.ctx);
  await waitUntil(() => current(h) === "Song C");
});

test("a stop pressed during a skip stops the music", async () => {
  const h = await start();
  const skip = h.player.skip.bind(h.player);
  h.player.skip = async (...args) => {
    await Bun.sleep(30);
    return skip(...args);
  };
  const skipping = press(h, ANN, [ANN], { button: true });
  await Bun.sleep(5);
  expect(await press(h, ANN, [ANN], { action: "stop" })).toEqual([ephemeralReply(h.ctx.t("STOPPED_PLAYBACK"))]);
  await skipping;
  expect(h.ctx.lavalink.manager.getPlayer(h.player.guildId)).toBeUndefined();
});

describe("ways around the vote", () => {
  async function pressButton(h: PlayerHarness, action: string, people: readonly string[]) {
    const interaction = interactionOf(ANN, people, false, `player:${action}`);
    await handlePlayerButton(interaction, h.ctx);
    return interaction.calls[0]?.options.content;
  }

  test("going back needs the right to skip alone", async () => {
    const h = await start();
    expect(await pressButton(h, "back", [ANN, BOB, CAT])).toBe(h.ctx.t("VOTE_REQUIRED"));
    expect(await pressButton(h, "back", [ANN, BOB])).toBe(h.ctx.t("NO_PREVIOUS_SONG"));
  });

  test("forward moves the song, and counts as a skip where it would end it", async () => {
    const h = await start();
    const people = [ANN, BOB, CAT];
    await h.player.pause();
    await h.player.seek(100_000);
    expect(await pressButton(h, "forward", people)).toBe("⏩ Moved to **1:50**.");
    await h.player.seek(175_000);
    expect(await pressButton(h, "forward", people)).toContain("wants to skip **Song A**: 1 of 2 votes");
    expect(current(h)).toBe("Song A");
  });
});
