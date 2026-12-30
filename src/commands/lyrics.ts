// Lyrics from lrclib.net: exact match first, then the first search hit.
import { InteractionContextType, MessageFlags, SlashCommandBuilder } from "discord.js";
import pkg from "../../package.json";
import { requirePlayer } from "../discord/guards.ts";
import { cleanArtist, cleanTitle, escapeTruncated, splitArtistFromTitle, type Translate } from "../discord/text.ts";
import { type CardMessage, notice, pageCard, privately } from "../discord/theme.ts";
import { logger } from "../logger.ts";
import type { Command } from "./index.ts";

const API = "https://lrclib.net/api";
// A card holds 4000 characters, title and footer included.
const MAX_LYRICS_LENGTH = 3500;
const MAX_SONG_LENGTH = 200;
const LYRICS_TIMEOUT_MS = 8000;

export type LyricsFetch = (url: string, init: RequestInit) => Promise<Response>;

export interface Lyrics {
  plainLyrics?: string;
  syncedLyrics?: string;
  instrumental?: boolean;
}

export interface LyricsQuery {
  title: string;
  artist: string;
  durationSec: number | null;
}

interface TrackInfo {
  title: string;
  author: string;
  duration: number;
}

export function lyricsQuery(info: TrackInfo): LyricsQuery {
  const { title, artist } = splitArtistFromTitle(cleanTitle(info.title), cleanArtist(info.author));
  return { title, artist, durationSec: info.duration ? info.duration / 1000 : null };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// lrclib answers are untrusted: keep only fields of the expected type.
function parseLyrics(value: unknown): Lyrics | null {
  if (!isRecord(value)) return null;
  const lyrics: Lyrics = {};
  if (typeof value.plainLyrics === "string") lyrics.plainLyrics = value.plainLyrics;
  if (typeof value.syncedLyrics === "string") lyrics.syncedLyrics = value.syncedLyrics;
  if (typeof value.instrumental === "boolean") lyrics.instrumental = value.instrumental;
  return lyrics;
}

const hasContent = (lyrics: Lyrics | null): lyrics is Lyrics => Boolean(lyrics?.plainLyrics || lyrics?.syncedLyrics || lyrics?.instrumental);

async function getJson(fetchFn: LyricsFetch, url: string, signal: AbortSignal): Promise<unknown> {
  const response = await fetchFn(url, { headers: { "User-Agent": `MusicBot/${pkg.version}` }, signal });
  return response.ok ? response.json() : undefined;
}

export async function fetchLyrics(query: LyricsQuery, fetchFn: LyricsFetch = fetch): Promise<Lyrics | null> {
  const signal = AbortSignal.timeout(LYRICS_TIMEOUT_MS);
  const params = new URLSearchParams({ track_name: query.title, artist_name: query.artist });
  if (query.durationSec) params.set("duration", String(Math.round(query.durationSec)));
  const exact = parseLyrics(await getJson(fetchFn, `${API}/get?${params.toString()}`, signal));
  if (hasContent(exact)) return exact;

  const results = await getJson(fetchFn, `${API}/search?q=${encodeURIComponent(`${query.title} ${query.artist}`)}`, signal);
  return Array.isArray(results) ? parseLyrics(results[0]) : null;
}

export async function lyricsReply(info: TrackInfo, t: Translate, fetchFn: LyricsFetch = fetch): Promise<CardMessage> {
  let result: Lyrics | null;
  try {
    result = await fetchLyrics(lyricsQuery(info), fetchFn);
  } catch (error) {
    logger.error("Error fetching lyrics:", error);
    return notice(t("LYRICS_NOT_FOUND"));
  }
  if (result?.instrumental) return notice(t("LYRICS_INSTRUMENTAL"));
  const lyrics = result?.plainLyrics || result?.syncedLyrics;
  if (!lyrics) return notice(t("LYRICS_NOT_FOUND"));
  return pageCard({ title: t("LYRICS_TITLE"), body: escapeTruncated(lyrics, MAX_LYRICS_LENGTH), footer: escapeTruncated(`${info.title} — ${info.author}`, MAX_SONG_LENGTH) });
}

export const lyricsCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("lyrics")
    .setDescription("Shows lyrics for the currently playing song.")
    .setContexts(InteractionContextType.Guild),
  async execute(interaction, ctx) {
    const player = await requirePlayer(interaction, ctx);
    if (!player) return;
    const track = player.queue.current;
    if (!player.playing || !track) {
      await interaction.reply(privately(notice(ctx.t("LYRICS_NO_TRACK"))));
      return;
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    await interaction.editReply(await lyricsReply(track.info, ctx.t));
  },
};
