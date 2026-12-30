import { afterEach, describe, expect, test } from "bun:test";
import { MessageFlags } from "discord.js";
import type { Track } from "lavalink-client";
import { type SearchSession, searchPage, searchSessions } from "../discord/searchSessions.ts";
import { escapeText, markdownLink, translator } from "../discord/text.ts";
import { customIds, readCard } from "../testing/cards.ts";
import { fakeTrack } from "../testing/fakeLavalink.ts";
import {
  GUILD,
  type LavalinkHarness,
  lastContent,
  recordingInteraction,
  startLavalinkHarness,
  testContext,
  testTrack,
} from "../testing/lavalinkHarness.ts";
import { handleSearchComponent, searchView } from "./search.ts";

const t = translator("en");
const tracks = Array.from({ length: 12 }, (_, i) => testTrack(`Song ${i}`));

function newSession(list: Track[] = tracks, userId = "u1"): SearchSession {
  return searchSessions.create({ userId, guildId: GUILD, query: "song", tracks: list, voiceChannelId: "v1", textChannelId: "t1" });
}

function render(session: SearchSession, delta = 0) {
  const shown = readCard(searchView(t, session, searchPage(session, delta)));
  const [query = "", , ...lines] = shown.body.split("\n");
  return { shown, query, lines, ids: customIds(shown).flat() };
}

describe("searchView", () => {
  test("the first page lists five tracks with artist and length", () => {
    const { shown, query, lines } = render(newSession());
    expect(shown).toMatchObject({ title: "Search Results", footer: "Page 1/3 • 12 results" });
    expect(query).toBe("Search: **song**");
    expect(lines).toHaveLength(10);
    expect(lines.slice(0, 2)).toEqual(["**1.** [Song 0](https://www.youtube.com/watch?v=id)", "-# Artist • 1:01"]);
    expect(lines[8]).toStartWith("**5.** [Song 4]");
  });

  test("customIds carry the action and the session id; prev and next appear only when there is a page", () => {
    const session = newSession();
    const id = session.id;
    expect(render(session).ids).toEqual([`search:select:${id}`, `search:next:${id}`, `search:cancel:${id}`]);
    // Page 2, then page 3 (the last).
    expect(render(session, 1).ids).toEqual([`search:select:${id}`, `search:prev:${id}`, `search:next:${id}`, `search:cancel:${id}`]);
    expect(render(session, 1).ids).toEqual([`search:select:${id}`, `search:prev:${id}`, `search:cancel:${id}`]);
  });

  test("select values are indexes into the whole result list", () => {
    const session = newSession();
    const select = render(session, 1).shown.rows[0]?.[0];
    expect(select?.options?.map((option) => option.value)).toEqual(["5", "6", "7", "8", "9"]);
  });

  test("titles, authors and the query cannot break the markdown", () => {
    const title = "A*b*](https://evil.example)";
    const author = "`x` ~~y~~ || z || > q _u_";
    const query = "q](https://evil.example) **";
    const session = searchSessions.create({
      userId: "u1",
      guildId: GUILD,
      query,
      tracks: [testTrack(title, { author })],
      voiceChannelId: "v1",
      textChannelId: "t1",
    });
    const { query: shownQuery, lines } = render(session);
    expect(lines[0]).toBe(`**1.** ${markdownLink(title, "https://www.youtube.com/watch?v=id")}`);
    expect(lines[0]).toContain("\\]\\(");
    expect(lines[1]).toStartWith(`-# ${escapeText(author)} • `);
    expect(shownQuery).toBe(`Search: **${escapeText(query)}**`);
  });

  test("five results with long, escaped texts fit in one card", () => {
    const session = newSession(Array.from({ length: 5 }, () => testTrack("*".repeat(400), { author: "_".repeat(2000) })));
    expect(render(session).shown.body.length).toBeLessThan(3800);
  });

  test("a missing title shows UNKNOWN_TITLE", () => {
    expect(render(newSession([testTrack("")])).lines[0]).toStartWith("**1.** [Unknown Title]");
  });
});

let harness: LavalinkHarness | undefined;

afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

async function setup(options: { available?: boolean; hasPlayerMessage?: boolean } = {}) {
  harness = await startLavalinkHarness([fakeTrack("Song A"), fakeTrack("Song *B*](x)")]);
  const node = harness.manager.nodeManager.nodes.get("fake");
  if (!node) throw new Error("no node");
  const found = await node.search({ query: "Song" }, { id: "u1" });
  return { h: harness, ctx: testContext(harness.manager, options), found: found.tracks };
}

interface ComponentOptions {
  userId?: string;
  voice?: string | null;
  values?: string[];
}

function component(customId: string, { userId = "u1", voice = "v1", values }: ComponentOptions = {}) {
  // Assigned, not spread: the recorder flips deferred/replied on its own object.
  return Object.assign(recordingInteraction(), { customId, guildId: GUILD, user: { id: userId }, member: { voice: { channelId: voice } }, values });
}

describe("handleSearchComponent", () => {
  test("an expired or unknown session replaces the message like 2.x", async () => {
    const { ctx } = await setup();
    const interaction = component("search:next:gone");
    await handleSearchComponent(interaction, ctx);
    expect(interaction.responses).toEqual([
      { method: "update", options: { content: "This search session has expired. Please start a new search." } },
    ]);
  });

  test("someone else's session is refused ephemerally", async () => {
    const { ctx } = await setup();
    const session = newSession();
    const interaction = component(`search:next:${session.id}`, { userId: "u2" });
    await handleSearchComponent(interaction, ctx);
    expect(interaction.responses).toEqual([
      { method: "reply", options: { content: "You can only interact with your own search results.", flags: MessageFlags.Ephemeral } },
    ]);
  });

  test("an unavailable Lavalink is refused ephemerally", async () => {
    const { ctx } = await setup({ available: false });
    const interaction = component(`search:next:${newSession().id}`);
    await handleSearchComponent(interaction, ctx);
    expect(interaction.responses).toEqual([{ method: "reply", options: { content: t("LAVALINK_UNAVAILABLE"), flags: MessageFlags.Ephemeral } }]);
  });

  test("next and prev re-render the neighbouring page", async () => {
    const { ctx } = await setup();
    const session = newSession();
    const next = component(`search:next:${session.id}`);
    await handleSearchComponent(next, ctx);
    expect(next.responses.map((r) => r.method)).toEqual(["deferUpdate", "editReply"]);
    expect(readCard(next.responses[1]?.options).footer).toBe("Page 2/3 • 12 results");

    const prev = component(`search:prev:${session.id}`);
    await handleSearchComponent(prev, ctx);
    expect(readCard(prev.responses[1]?.options).footer).toBe("Page 1/3 • 12 results");
  });

  test("picking a track creates and plays a player, ends the session and confirms with an escaped title", async () => {
    const { h, ctx, found } = await setup();
    const session = newSession(found);
    const interaction = component(`search:select:${session.id}`, { values: ["1"] });
    await handleSearchComponent(interaction, ctx);

    const player = h.manager.getPlayer(GUILD);
    expect(player?.voiceChannelId).toBe("v1");
    expect(player?.textChannelId).toBe("t1");
    expect(player?.volume).toBe(80);
    expect(player?.queue.current?.info.title).toBe("Song *B*](x)");
    expect(player?.queue.current?.requester).toEqual({ id: "u1" });
    expect(interaction.responses.at(-1)).toEqual({
      method: "editReply",
      options: { content: `Added **${escapeText("Song *B*](x)")}** to the queue.` },
    });
    expect(searchSessions.get(session.id)).toBeUndefined();
  });

  test("picking a track refreshes an existing player message instead of posting a new one", async () => {
    const { ctx, found } = await setup({ hasPlayerMessage: true });
    const interaction = component(`search:select:${newSession(found).id}`, { values: ["0"] });
    await handleSearchComponent(interaction, ctx);
    expect(ctx.playerMessageCalls).toEqual([`update ${GUILD}`]);
  });
});

describe("handleSearchComponent", () => {
  test("picking a track outside voice is refused and keeps the session", async () => {
    const { h, ctx, found } = await setup();
    const session = newSession(found);
    const interaction = component(`search:select:${session.id}`, { values: ["0"], voice: null });
    await handleSearchComponent(interaction, ctx);
    expect(interaction.responses.at(-1)).toEqual({ method: "followUp", options: { content: t("NOT_IN_VOICE"), flags: MessageFlags.Ephemeral } });
    expect(h.manager.getPlayer(GUILD)).toBeUndefined();
    expect(searchSessions.get(session.id)).toBe(session);
  });

  test("a value that is not a result index does nothing", async () => {
    const { h, ctx, found } = await setup();
    const interaction = component(`search:select:${newSession(found).id}`, { values: ["7"] });
    await handleSearchComponent(interaction, ctx);
    expect(interaction.responses.map((r) => r.method)).toEqual(["deferUpdate"]);
    expect(h.manager.getPlayer(GUILD)).toBeUndefined();
  });

  test("cancel destroys a player /search created but never connected", async () => {
    const { h, ctx } = await setup();
    h.manager.createPlayer({ guildId: GUILD, voiceChannelId: "v1" });
    const session = newSession();
    const interaction = component(`search:cancel:${session.id}`);
    await handleSearchComponent(interaction, ctx);
    expect(h.manager.getPlayer(GUILD)).toBeUndefined();
    expect(searchSessions.get(session.id)).toBeUndefined();
    expect(interaction.responses.at(-1)).toEqual({ method: "editReply", options: { content: "Search cancelled." } });
  });

  test("cancel leaves a playing player alone", async () => {
    const { h, ctx, found } = await setup();
    const player = h.manager.createPlayer({ guildId: GUILD, voiceChannelId: "v1" });
    const started = new Promise((resolve) => h.manager.once("trackStart", resolve));
    await player.queue.add(found);
    await player.play();
    await started;
    expect(player.playing).toBe(true);
    await handleSearchComponent(component(`search:cancel:${newSession().id}`), ctx);
    expect(h.manager.getPlayer(GUILD)).toBe(player);
  });

  test("a failure answers SEARCH_INTERACTION_ERROR ephemerally", async () => {
    const { ctx } = await setup();
    const interaction = component(`search:next:${newSession().id}`);
    interaction.editReply = () => Promise.reject(new Error("boom"));
    await handleSearchComponent(interaction, ctx);
    expect(interaction.responses.at(-1)).toEqual({
      method: "followUp",
      options: { content: t("SEARCH_INTERACTION_ERROR"), flags: MessageFlags.Ephemeral },
    });
    expect(lastContent(interaction.responses)).toBe("An error occurred while processing your request.");
  });
});
