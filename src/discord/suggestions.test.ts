import { afterEach, describe, expect, test } from "bun:test";
import type { PlayedTrack } from "../history/store.ts";
import { fakeTrack } from "../testing/fakeLavalink.ts";
import { GUILD, type LavalinkHarness, startLavalinkHarness } from "../testing/lavalinkHarness.ts";
import { type Song, SongSuggestions, suggestSongs, toChoice } from "./suggestions.ts";

const song = (title: string, uri = `https://youtu.be/${title}`): Song => ({ title, author: "Artist", uri, durationMs: 61_000 });

function source() {
  const clock = { now: 0 };
  const searched: string[] = [];
  const suggestions = new SongSuggestions(() => clock.now, 5, 40);
  const reply = { run: (query: string): Promise<Song[]> => Promise.resolve([song(query)]) };
  const find = (text: string, user = "u1") => suggestions.find(user, text, (query) => (searched.push(query), reply.run(query)));
  return { clock, searched, reply, find };
}

describe("SongSuggestions saves searches", () => {
  test("only the last text of someone typing is searched", async () => {
    const { find, searched } = source();
    expect(await Promise.all([find("daf"), find("daft"), find("daft punk")])).toEqual([undefined, undefined, [song("daft punk")]]);
    expect(searched).toEqual(["daft punk"]);
  });

  test("the same text is searched once, for everyone, until half an hour later", async () => {
    const { find, searched, clock } = source();
    await Promise.all([find("Daft  Punk", "u1"), find("daft punk", "u2")]);
    await find("DAFT PUNK", "u3");
    expect(searched).toEqual(["daft punk"]);
    clock.now = 31 * 60_000;
    await find("daft punk");
    expect(searched).toHaveLength(2);
  });

  test("one person gets 8 searches a minute, everyone together 20", async () => {
    const { find, searched, clock } = source();
    for (let i = 0; i < 12; i++) await find(`alone ${i}`, "u1");
    expect(searched).toHaveLength(8);
    for (let i = 0; i < 20; i++) await find(`other ${i}`, `person${i}`);
    expect(searched).toHaveLength(20);
    clock.now = 60_000;
    await find("a minute later", "u1");
    expect(searched).toHaveLength(21);
  });

  test("at most two searches run at once", async () => {
    const { find, searched, reply } = source();
    reply.run = () => Bun.sleep(20).then(() => []);
    await Promise.all(["one", "two", "three", "four"].map((text) => find(text, text)));
    expect(searched).toHaveLength(2);
  });

  test("a failure stops searching for two minutes, and known songs still show", async () => {
    const { find, searched, reply, clock } = source();
    await find("one more time");
    reply.run = () => Promise.reject(new Error("429"));
    expect(await find("something else")).toEqual([]);
    expect(await find("one more")).toEqual([song("one more time")]);
    expect(searched).toHaveLength(2);
    clock.now = 121_000;
    await find("and again");
    expect(searched).toHaveLength(3);
  });

  test("a source the node does not have is no reason to pause for everyone", async () => {
    const { find, searched, reply } = source();
    reply.run = () => Promise.reject(new Error("Lavalink Node has not 'deezer' enabled"));
    await find("first");
    await find("second");
    expect(searched).toHaveLength(2);
  });

  test("a slow search is not waited for, but its answer is kept", async () => {
    const { find, searched, reply } = source();
    reply.run = (query) => Bun.sleep(70).then(() => [song(query)]);
    expect(await find("slow song")).toEqual([]);
    await Bun.sleep(50);
    expect(await find("slow song")).toEqual([song("slow song")]);
    expect(searched).toHaveLength(1);
  });
});

test("a choice fits Discord's 100 characters and names the song as it is", () => {
  expect(toChoice(song("A *b* [c] 📚", "https://youtu.be/x"))).toEqual({ name: "A *b* [c] 📚 — Artist (1:01)", value: "https://youtu.be/x" });
  const long = toChoice({ title: "t".repeat(300), author: "a".repeat(300), uri: `https://x.example/${"u".repeat(200)}`, durationMs: 0 });
  expect([long.name.length, long.value.length]).toEqual([100, 100]);
});

let harness: LavalinkHarness | undefined;

afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

describe("suggestSongs", () => {
  async function ask(text: string, { allowedRoles = [] as string[], available = true, played = [] as string[] } = {}) {
    harness ??= await startLavalinkHarness(["Song A", "Song B", "Song C", "Song D", "Song E", "Song F", "Song G"].map((title) => fakeTrack(title)));
    const entries = played.map((title) => ({ ...song(title), guildId: GUILD, source: null, requesterId: null, autoplay: false, playedAt: 0 }) satisfies PlayedTrack);
    const answers: { name: string; value: string }[][] = [];
    const interaction = {
      guildId: GUILD,
      user: { id: "u1" },
      member: { roles: ["2"] },
      memberPermissions: { has: () => false },
      options: { getFocused: () => text },
      respond: (choices: { name: string; value: string }[]) => Promise.resolve(answers.push(choices)),
    };
    const before = harness.fake.requests.length;
    await suggestSongs(interaction, { config: { allowedRoles }, history: { list: () => entries }, lavalink: { manager: harness.manager, isAvailable: () => available } }, new SongSuggestions(Date.now, 1, 1000));
    expect(answers).toHaveLength(1);
    return { choices: answers[0] ?? [], searches: harness.fake.requests.slice(before).filter(({ path }) => path === "/v4/loadtracks").length };
  }

  test("offers five songs whose value is their link", async () => {
    const { choices } = await ask("song");
    expect(choices).toHaveLength(5);
    expect(choices[0]).toEqual({ name: "Song A — Fake Artist (3:00)", value: "https://www.youtube.com/watch?v=song-a" });
  });

  test("does not search for a link, a letter or two, or someone without the role", async () => {
    for (const text of ["https://youtu.be/x", "www.youtube.com/x", "ytsearch:song", "deezer: song", "so", " "]) expect(await ask(text)).toEqual({ choices: [], searches: 0 });
    expect(await ask("song", { allowedRoles: ["1"] })).toEqual({ choices: [], searches: 0 });
  });

  test("a colon in a title is no link", async () => {
    expect((await ask("Re:Zero opening")).searches).toBeGreaterThan(0);
  });

  test("falls back to what the server played before", async () => {
    const { choices, searches } = await ask("old", { available: false, played: ["Old Song", "Old Song", "New Song"] });
    expect(choices).toEqual([{ name: "Old Song — Artist (1:01)", value: "https://youtu.be/Old Song" }]);
    expect(searches).toBe(0);
  });
});
