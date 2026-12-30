// Song suggestions while someone types /play. Discord asks on every pause in typing, so most of those questions are
// answered without a search: YouTube slows down or blocks servers that search too much, and then nothing plays.
import { PermissionFlagsBits } from "discord.js";
import { DefaultSources } from "lavalink-client";
import type { HistoryStore } from "../history/store.ts";
import type { Lavalink } from "../lavalink/manager.ts";
import { logger } from "../logger.ts";
import { searchTracks } from "./guildPlayer.ts";
import { isPermitted, memberRoleIds, type PermissionSubject } from "./guards.ts";
import { formatDuration, truncateText } from "./text.ts";

export const MAX_SUGGESTIONS = 5;
const MIN_LENGTH = 3;
const MAX_LENGTH = 100;
// Only the last text of someone still typing is searched.
const TYPING_PAUSE_MS = 400;
// Discord waits 3 seconds in all.
const SEARCH_TIMEOUT_MS = 2000;
const MINUTE_MS = 60_000;
const SEARCHES_PER_MINUTE = 20;
const SEARCHES_PER_PERSON = 8;
const SEARCHES_AT_ONCE = 2;
// After a search that failed, which may be YouTube asking to slow down.
const REST_MS = 2 * MINUTE_MS;
const CACHE_MS = 30 * MINUTE_MS;
const MAX_CACHED = 500;
// What Discord allows for the text and the value of a suggestion.
const CHOICE_LENGTH = 100;

export interface Song {
  title: string;
  author: string;
  uri: string;
  durationMs: number;
}

type Search = (query: string) => Promise<Song[]>;

export const suggestionKey = (text: string): string => text.trim().replace(/\s+/g, " ").toLowerCase();

const includesWords = (song: Song, key: string): boolean => {
  const name = `${song.title} ${song.author}`.toLowerCase();
  return key.split(" ").every((word) => name.includes(word));
};

export class SongSuggestions {
  readonly #cache = new Map<string, { at: number; songs: Song[] }>();
  readonly #running = new Map<string, Promise<Song[]>>();
  // The last question of each person who is typing.
  readonly #asked = new Map<string, symbol>();
  #recent: { at: number; userId: string }[] = [];
  #restUntil = 0;

  constructor(
    private readonly now: () => number = Date.now,
    private readonly pauseMs = TYPING_PAUSE_MS,
    private readonly timeoutMs = SEARCH_TIMEOUT_MS,
  ) {}

  // Undefined when the person typed on, so nobody waits for this answer. Never rejects.
  async find(userId: string, text: string, search: Search): Promise<Song[] | undefined> {
    const key = suggestionKey(text);
    const question = Symbol(key);
    this.#asked.set(userId, question);
    try {
      const known = this.#cached(key);
      if (known) return known;
      await Bun.sleep(this.pauseMs);
      if (this.#asked.get(userId) !== question) return undefined;
      // Someone else may have asked the same meanwhile.
      const foundMeanwhile = this.#cached(key);
      if (foundMeanwhile) return foundMeanwhile;
      const found = this.#running.get(key) ?? (this.#maySearch(userId) ? this.#search(userId, key, search) : undefined);
      const songs = found && (await Promise.race([found, Bun.sleep(this.timeoutMs)]));
      return songs ?? this.#similar(key);
    } finally {
      if (this.#asked.get(userId) === question) this.#asked.delete(userId);
    }
  }

  #cached(key: string): Song[] | undefined {
    const entry = this.#cache.get(key);
    return entry && this.now() - entry.at < CACHE_MS ? entry.songs : undefined;
  }

  #maySearch(userId: string): boolean {
    const now = this.now();
    this.#recent = this.#recent.filter(({ at }) => now - at < MINUTE_MS);
    if (now < this.#restUntil || this.#running.size >= SEARCHES_AT_ONCE || this.#recent.length >= SEARCHES_PER_MINUTE) return false;
    return this.#recent.filter((entry) => entry.userId === userId).length < SEARCHES_PER_PERSON;
  }

  // Goes on after the time is up: the answer is then ready for the next letter.
  #search(userId: string, key: string, search: Search): Promise<Song[]> {
    this.#recent.push({ at: this.now(), userId });
    const work = search(key)
      .then((songs) => {
        if (this.#cache.size >= MAX_CACHED) this.#cache.delete(this.#cache.keys().next().value ?? "");
        this.#cache.set(key, { at: this.now(), songs });
        return songs;
      })
      .catch((error: unknown) => {
        // lavalink-client refuses these itself, without asking anyone.
        if (error instanceof Error && error.message.startsWith("Lavalink Node has not")) return [];
        this.#restUntil = this.now() + REST_MS;
        logger.debug(`Song suggestions pause for ${REST_MS / MINUTE_MS} minutes: ${error instanceof Error ? error.message : String(error)}`);
        return [];
      })
      .finally(() => this.#running.delete(key));
    this.#running.set(key, work);
    return work;
  }

  // Songs of earlier searches that have every word typed.
  #similar(key: string): Song[] {
    const songs = [...this.#cache.values()].flatMap((entry) => entry.songs).filter((song) => includesWords(song, key));
    return uniqueSongs(songs);
  }
}

const uniqueSongs = (songs: readonly Song[]): Song[] => [...new Map(songs.map((song) => [song.uri, song])).values()].slice(0, MAX_SUGGESTIONS);

// Suggestions show no markdown, so the text stays as it is.
export function toChoice({ title, author, uri, durationMs }: Song): { name: string; value: string } {
  const details = ` — ${truncateText(author, 30)}${durationMs > 0 ? ` (${formatDuration(durationMs)})` : ""}`;
  return { name: `${truncateText(title, CHOICE_LENGTH - details.length)}${details}`, value: uri.length <= CHOICE_LENGTH ? uri : truncateText(`${title} ${author}`, CHOICE_LENGTH) };
}

export interface SuggestRequest extends PermissionSubject {
  guildId: string | null;
  user: { id: string };
  options: { getFocused(): string };
  respond(choices: { name: string; value: string }[]): Promise<unknown>;
}

export interface SuggestContext {
  config: { allowedRoles: readonly string[] };
  history: Pick<HistoryStore, "list">;
  lavalink: Pick<Lavalink, "manager" | "isAvailable">;
}

function searchWith({ manager }: SuggestContext["lavalink"], requester: { id: string }): Search {
  return async (query) => {
    const node = manager.nodeManager.leastUsedNodes()[0];
    if (!node) throw new Error("no Lavalink node is connected");
    const { tracks } = await searchTracks({ LavalinkManager: manager, search: node.search.bind(node) }, query, requester);
    const songs = tracks.map(({ info }) => ({ title: info.title, author: info.author, uri: info.uri, durationMs: info.isStream ? 0 : info.duration }));
    return uniqueSongs(songs.filter(({ title, uri }) => title && uri));
  };
}

// What this server played before; costs nothing to look up.
function playedHere(history: Pick<HistoryStore, "list">, guildId: string, key: string): Song[] {
  const played = history.list(guildId, { limit: 200, offset: 0 }).flatMap(({ title, author, uri, durationMs }) => (uri ? [{ title, author, uri, durationMs }] : []));
  return played.filter((song) => includesWords(song, key));
}

// "deezer: song" asks for a source by name, which the node may not have.
const hasSourcePrefix = (text: string): boolean => Object.hasOwn(DefaultSources, (/^([a-z ]+):/i.exec(text)?.[1] ?? "").trim().toLowerCase());

const isLinkOrTooShort = (text: string): boolean => text.length < MIN_LENGTH || text.length > MAX_LENGTH || /^[a-z]+:\/\/|^www\.|^[a-z]+search:/i.test(text) || hasSourcePrefix(text);

const suggestions = new SongSuggestions();

export async function suggestSongs(interaction: SuggestRequest, ctx: SuggestContext, source = suggestions): Promise<void> {
  const { guildId, user, member, memberPermissions } = interaction;
  const text = interaction.options.getFocused().trim();
  const isAdmin = memberPermissions?.has(PermissionFlagsBits.Administrator) === true;
  const allowed = isPermitted({ isAdmin, roleIds: memberRoleIds(member) }, ctx.config.allowedRoles);
  if (!guildId || !allowed || isLinkOrTooShort(text)) {
    await interaction.respond([]);
    return;
  }
  const found = ctx.lavalink.isAvailable() ? await source.find(user.id, text, searchWith(ctx.lavalink, user)) : [];
  if (!found) {
    await interaction.respond([]);
    return;
  }
  const songs = found.length > 0 ? found : playedHere(ctx.history, guildId, suggestionKey(text));
  await interaction.respond(uniqueSongs(songs).map(toChoice));
}
