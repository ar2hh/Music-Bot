import { afterEach, describe, expect, test } from "bun:test";
import type { Player } from "lavalink-client";
import { enqueue } from "../player/actions.ts";
import { fakeTrack } from "../testing/fakeLavalink.ts";
import { GUILD, type LavalinkHarness, startLavalinkHarness, testContext } from "../testing/lavalinkHarness.ts";
import { requestSongs } from "./guildPlayer.ts";

let harness: LavalinkHarness | undefined;

afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

// Every search takes 30 ms longer.
async function start() {
  harness = await startLavalinkHarness([fakeTrack("Song A"), fakeTrack("Song B")]);
  const { manager } = harness;
  const createPlayer = manager.createPlayer.bind(manager);
  manager.createPlayer = (options) => {
    const player = createPlayer(options);
    const search = player.search.bind(player);
    player.search = async (query, requester) => {
      const found = await search(query, requester);
      await Bun.sleep(30);
      return found;
    };
    return player;
  };
  const ctx = testContext(manager);
  const ask = (query: string, voiceChannelId = "v1") => {
    const requester = { id: "u1" };
    const place = { guildId: GUILD, voiceChannelId, textChannelId: "t1" };
    return requestSongs(ctx, { place, query, requester }, (player: Player, found) => enqueue(player, found, { requester }));
  };
  const titles = () => {
    const queue = manager.getPlayer(GUILD)?.queue;
    return [queue?.current, ...(queue?.tracks ?? [])].map((track) => track?.info.title);
  };
  return { manager, ask, titles };
}

describe("requestSongs", () => {
  test("a song still plays when the bot was stopped during its search", async () => {
    const { manager, ask, titles } = await start();
    const asked = ask("Song A");
    await Bun.sleep(15);
    await manager.getPlayer(GUILD)?.destroy();
    expect(await asked).toMatchObject({ ok: true });
    expect(titles()).toEqual(["Song A"]);
  });

  test("a request that finds nothing does not take the player from the next one", async () => {
    const { ask, titles } = await start();
    const [nothing, song] = await Promise.all([ask("gibberish"), ask("Song B")]);
    expect([nothing?.key, song?.key]).toEqual(["NO_RESULTS", "SONG_ADDED"]);
    expect(titles()).toEqual(["Song B"]);
  });

  test("leaves no player behind when nothing was found, and says when the bot is elsewhere", async () => {
    const { manager, ask } = await start();
    await ask("gibberish");
    expect(manager.getPlayer(GUILD)).toBeUndefined();
    await ask("Song A", "v2");
    expect(await ask("Song B", "v1")).toBeUndefined();
  });
});
