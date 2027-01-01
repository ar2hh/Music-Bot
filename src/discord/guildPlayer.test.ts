import { afterEach, describe, expect, test } from "bun:test";
import type { Player } from "lavalink-client";
import { enqueue } from "../player/actions.ts";
import { fakeTrack } from "../testing/fakeLavalink.ts";
import { GUILD, type LavalinkHarness, startLavalinkHarness, testContext } from "../testing/lavalinkHarness.ts";
import { requestSongs, searchTracks, TooManyRequests } from "./guildPlayer.ts";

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

describe("searchTracks", () => {
  // Only these platforms find anything; the others answer with nothing, or refuse.
  async function search(query: string, { finds = [] as string[], refuses = [] as string[] } = {}) {
    harness = await startLavalinkHarness([]);
    const { manager } = harness;
    manager.options.playerOptions = { ...manager.options.playerOptions, defaultSearchPlatform: "jssearch" };
    const asked: string[] = [];
    const answer = (request: unknown) => {
      const { source = "default" } = request as { source?: string };
      asked.push(source);
      if (refuses.includes(source)) return Promise.reject(new Error(`Lavalink Node has not '${source}' enabled`));
      return Promise.resolve({ loadType: "search", playlist: null, tracks: finds.includes(source) ? [testTrackOn(source)] : [] });
    };
    const testTrackOn = (source: string) => ({ encoded: source, info: { title: source } });
    const found = await searchTracks({ LavalinkManager: manager, search: answer as unknown as Player["search"] }, query, { id: "u1" });
    return { asked, found: found.tracks.map((track) => track.info.title) };
  }

  test("asks the default platform only, when it finds something", async () => {
    expect(await search("believer", { finds: ["default", "ytmsearch"] })).toEqual({ asked: ["default"], found: ["default"] });
  });

  test("tries YouTube Music, then SoundCloud, also when one is not available", async () => {
    expect(await search("believer", { finds: ["ytmsearch", "scsearch"] })).toEqual({ asked: ["default", "ytmsearch"], found: ["ytmsearch"] });
    await harness?.close();
    expect(await search("believer", { finds: ["scsearch"], refuses: ["ytmsearch"] })).toEqual({ asked: ["default", "ytmsearch", "scsearch"], found: ["scsearch"] });
    await harness?.close();
    expect(await search("gibberish")).toEqual({ asked: ["default", "ytmsearch", "scsearch"], found: [] });
  });

  test("a link or a platform chosen by name is not looked for elsewhere", async () => {
    for (const query of ["https://www.jiosaavn.com/song/x/y", "deezer: believer", "jssearch:believer"]) {
      expect(await search(query, { finds: ["ytmsearch"] })).toEqual({ asked: ["default"], found: [] });
      await harness?.close();
    }
  });
});

test("one person may have three searches waiting, and others are not held up by it", async () => {
  const { ask, titles } = await start();
  const asked = ["Song A", "Song B", "Song A", "Song B"].map((query) => ask(query).catch((error: unknown) => error));
  const answers = await Promise.all(asked);
  expect(answers[3]).toBeInstanceOf(TooManyRequests);
  expect(titles()).toEqual(["Song A", "Song B", "Song A"]);
  expect(await ask("Song B")).toMatchObject({ ok: true });
});
