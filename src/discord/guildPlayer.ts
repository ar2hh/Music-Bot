// Player plumbing shared by /play, /search and the search picker: create, search, show, fail.
import type { Channel, MessageFlags } from "discord.js";
import { DefaultSources, type Player, type SearchPlatform, type SearchResult, type TrackRequester } from "lavalink-client";
import type { Config } from "../config.ts";
import type { Lavalink } from "../lavalink/manager.ts";
import { logger } from "../logger.ts";
import { isExpiredInteraction, type Repliable, replyLavalinkError } from "./guards.ts";
import type { PlayerMessages } from "./playerMessage.ts";
import type { Translate } from "./text.ts";
import { type CardMessage, notice } from "./theme.ts";

export interface PlayerContext {
  t: Translate;
  config: Pick<Config, "defaultVolume">;
  lavalink: Pick<Lavalink, "manager" | "isAvailable">;
  playerMessages: Pick<PlayerMessages, "has" | "update" | "send">;
  client: { channels: { fetch(id: string): Promise<Channel | null> } };
}

// A cached-guild /play or /search interaction, reduced to what those commands read.
export interface SlashRequest<Edit> extends Repliable {
  guildId: string;
  channelId: string;
  user: { id: string };
  member: { voice: { channelId: string | null } };
  options: { getString(name: string, required: true): string; getBoolean(name: string): boolean | null };
  deferReply(options?: { flags: MessageFlags.Ephemeral }): Promise<unknown>;
  editReply(options: Edit): Promise<unknown>;
}

export interface PlayerPlace {
  guildId: string;
  voiceChannelId: string;
  textChannelId: string;
}

export function createGuildPlayer(ctx: Pick<PlayerContext, "config" | "lavalink">, place: PlayerPlace): Player {
  const { guildId, voiceChannelId, textChannelId } = place;
  return ctx.lavalink.manager.createPlayer({
    guildId,
    voiceChannelId,
    textChannelId,
    selfDeaf: true,
    selfMute: false,
    volume: ctx.config.defaultVolume,
  });
}

// The guild's player, or a new one (not connected yet) in the member's channel.
// undefined: the bot already sits in another voice channel.
export function playerInChannel(ctx: PlayerContext, place: PlayerPlace): { player: Player; created: boolean } | undefined {
  const existing = ctx.lavalink.manager.getPlayer(place.guildId);
  if (!existing) return { player: createGuildPlayer(ctx, place), created: true };
  if (existing.voiceChannelId && existing.voiceChannelId !== place.voiceChannelId) return undefined;
  return { player: existing, created: false };
}

export type TrackSearch = Pick<SearchResult, "loadType" | "tracks" | "playlist">;

// Asked in turn when the default platform finds nothing for a song name: a platform can be up and still answer every search
// with nothing.
const FALLBACKS: readonly SearchPlatform[] = ["ytmsearch", "scsearch"];

// "deezer: song" asks for a source by name.
export const hasSourcePrefix = (text: string): boolean => Object.hasOwn(DefaultSources, (/^([a-z ]+):/i.exec(text)?.[1] ?? "").trim().toLowerCase());

type Searcher = Pick<Player, "search" | "LavalinkManager">;

// Unresolved tracks (only the client-side Bandcamp search returns them) cannot be queued as they are.
async function searchOn(player: Searcher, query: string | { query: string; source: SearchPlatform }, requester: TrackRequester): Promise<TrackSearch> {
  const result = await player.search(typeof query === "string" ? { query } : query, requester);
  const isTrack = player.LavalinkManager.utils.isTrack.bind(player.LavalinkManager.utils);
  return { loadType: result.loadType, playlist: result.playlist, tracks: result.tracks.filter(isTrack) };
}

export async function searchTracks(player: Searcher, query: string, requester: TrackRequester): Promise<TrackSearch> {
  const first = await searchOn(player, query, requester);
  // A link, or a platform chosen by name, means that one and no other.
  if (first.tracks.length > 0 || /^[a-z]+:\/\//i.test(query) || hasSourcePrefix(query)) return first;
  const asked = player.LavalinkManager.options.playerOptions?.defaultSearchPlatform;
  for (const source of FALLBACKS.filter((platform) => platform !== DefaultSources[asked ?? "ytsearch"])) {
    try {
      const found = await searchOn(player, { query, source }, requester);
      if (found.tracks.length > 0) return found;
    } catch (error) {
      logger.debug(`Could not search on ${source} instead:`, error);
    }
  }
  return first;
}

// Refreshes the guild's player message, or posts one in the channel the request came from.
export async function showPlayer(
  ctx: Pick<PlayerContext, "playerMessages" | "client">,
  player: Player,
  channelId: string,
): Promise<void> {
  if (ctx.playerMessages.has(player.guildId)) return ctx.playerMessages.update(player.guildId);
  try {
    const channel = await ctx.client.channels.fetch(channelId);
    if (channel?.isSendable()) await ctx.playerMessages.send(channel, player);
  } catch (error) {
    // The track is queued either way; the reply already said so.
    logger.error("Failed to send the player message:", error);
  }
}

// 2.x error handling for /play and /search: Lavalink failures get a specific message.
export async function withLavalinkErrors(
  interaction: Repliable & { editReply(options: CardMessage): Promise<unknown> },
  ctx: { t: Translate },
  command: string,
  run: () => Promise<void>,
): Promise<void> {
  try {
    await run();
  } catch (error) {
    if (isExpiredInteraction(error)) {
      logger.warn(`Interaction expired for /${command} command`);
      return;
    }
    if (error instanceof TooManyRequests) {
      await interaction.editReply(notice(ctx.t("TOO_MANY_REQUESTS")));
      return;
    }
    logger.error(`Error in ${command} command:`, error);
    await replyLavalinkError(interaction, error, ctx);
  }
}

const lines = new Map<string, Promise<unknown>>();

// Requests of a server run one after another: songs queue in the order they were asked for, and a request that finds
// nothing cannot take the player away from the next one.
export function inTurn<T>(guildId: string, run: () => Promise<T>): Promise<T> {
  const turn = (lines.get(guildId) ?? Promise.resolve()).then(run);
  const settled = turn.catch(() => {}).finally(() => {
    if (lines.get(guildId) === settled) lines.delete(guildId);
  });
  lines.set(guildId, settled);
  return turn;
}

const MAX_WAITING = 3;
const waiting = new Map<string, number>();

export class TooManyRequests extends Error {}

// inTurn for a search somebody asked for: one person cannot fill the line and keep the others waiting.
async function inTurnFor<T>(guildId: string, requester: { id: string }, run: () => Promise<T>): Promise<T> {
  const key = `${guildId}:${requester.id}`;
  const count = waiting.get(key) ?? 0;
  if (count >= MAX_WAITING) throw new TooManyRequests();
  waiting.set(key, count + 1);
  try {
    return await inTurn(guildId, run);
  } finally {
    const left = (waiting.get(key) ?? 1) - 1;
    if (left > 0) waiting.set(key, left);
    else waiting.delete(key);
  }
}

const ENDING_CHECK_MS = 100;
const MAX_ENDING_CHECKS = 30;
const isEnding = (player: Player | undefined): boolean => player?.getData<boolean>("internal_destroystatus") === true;

// A player that is being stopped still counts as the guild's player for a moment, and takes songs it will never play.
async function livePlayer(ctx: PlayerContext, place: PlayerPlace): Promise<ReturnType<typeof playerInChannel>> {
  for (let i = 0; i < MAX_ENDING_CHECKS && isEnding(ctx.lavalink.manager.getPlayer(place.guildId)); i++) await Bun.sleep(ENDING_CHECK_MS);
  return playerInChannel(ctx, place);
}

export interface SongRequest {
  place: PlayerPlace;
  query: string;
  requester: { id: string };
}

// Nothing came of it: a player made for a request does not stay. `connected` turns true too late to tell.
async function dropUnused({ player, created }: { player: Player; created: boolean }): Promise<void> {
  const { current, tracks } = player.queue;
  if (created && !current && tracks.length === 0) await player.destroy().catch(() => {});
}

// Searches, joins and hands both to `use`. Undefined: the bot sits in another voice channel.
export function requestSongs<T>(ctx: PlayerContext, { place, query, requester }: SongRequest, use: (player: Player, found: TrackSearch) => Promise<T>): Promise<T | undefined> {
  const isLive = (player: Player): boolean => !isEnding(player) && ctx.lavalink.manager.getPlayer(place.guildId) === player;
  return inTurnFor(place.guildId, requester, async () => {
    let target = await livePlayer(ctx, place);
    if (!target) return undefined;
    let used = target;
    try {
      const found = await searchTracks(used.player, query, requester);
      // Someone may have stopped the bot during the search.
      if (!isLive(used.player)) target = await livePlayer(ctx, place);
      if (!target) return undefined;
      used = target;
      // Only joins once there is something to play.
      if (found.tracks.length > 0 && !used.player.connected) await used.player.connect();
      return await use(used.player, found);
    } finally {
      await dropUnused(used);
    }
  });
}

// The songs for a picker, without joining voice. Undefined: the bot sits in another voice channel.
export function findSongs(ctx: PlayerContext, { place, query, requester }: SongRequest): Promise<TrackSearch["tracks"] | undefined> {
  return inTurnFor(place.guildId, requester, async () => {
    const target = await livePlayer(ctx, place);
    if (!target) return undefined;
    let tracks: TrackSearch["tracks"] = [];
    try {
      ({ tracks } = await searchTracks(target.player, query, requester));
      return tracks;
    } finally {
      // With results the player stays for the pick.
      if (tracks.length === 0) await dropUnused(target);
    }
  });
}
