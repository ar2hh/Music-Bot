// Song names and links typed in a server's music channel. Every message there is deleted, those of other bots too;
// answers go away by themselves.
import { type MessageCreateOptions, PermissionFlagsBits } from "discord.js";
import type { Config } from "../config.ts";
import { checkPlaybackQuery } from "../guards/query.ts";
import type { MessageKey } from "../i18n.ts";
import { logger } from "../logger.ts";
import { type ActionContext, enqueue } from "../player/actions.ts";
import { type Deletable, deleteLater } from "./deleteLater.ts";
import { type PlayerContext, type PlayerPlace, playerInChannel, searchTracks } from "./guildPlayer.ts";
import { isPermitted, lavalinkErrorKey, type MemberRoles, memberRoleIds } from "./guards.ts";
import type { MusicPanels } from "./musicPanel.ts";

const NOTICE_MS = 5000;
const COOLDOWN_MS = 3000;
// As in /play.
const MAX_QUERY_LENGTH = 500;

export interface MusicMessage extends Deletable {
  author: { id: string; bot: boolean };
  client: { user: { id: string } };
  system: boolean;
  guildId: string;
  channelId: string;
  content: string;
  member: (MemberRoles & { voice: { channelId: string | null }; permissions: { has(permission: bigint): boolean } }) | null;
  channel: { send(options: MessageCreateOptions): Promise<Deletable> };
}

export type MusicRequestContext = PlayerContext &
  ActionContext & { config: Pick<Config, "allowedRoles" | "defaultVolume">; panels: Pick<MusicPanels, "isMusicChannel"> };

type Cooldown = "ready" | "warn" | "ignore";

// One request per person every 3 seconds. The first message too many gets an answer, the rest nothing.
export class RequestCooldown {
  readonly #last = new Map<string, { at: number; warned: boolean }>();

  constructor(private readonly now: () => number = Date.now) {}

  check(key: string): Cooldown {
    const now = this.now();
    for (const [other, { at }] of this.#last) if (now - at >= COOLDOWN_MS) this.#last.delete(other);
    const last = this.#last.get(key);
    if (!last) {
      this.#last.set(key, { at: now, warned: false });
      return "ready";
    }
    if (last.warned) return "ignore";
    last.warned = true;
    return "warn";
  }
}

const cooldown = new RequestCooldown();

interface Answer {
  key: MessageKey;
  args?: (string | number | null)[];
}

// Why this message is no request, before anything is searched.
function refusal(message: MusicMessage, ctx: MusicRequestContext): MessageKey | undefined {
  const { member } = message;
  const isAdmin = member?.permissions.has(PermissionFlagsBits.Administrator) === true;
  if (!isPermitted({ isAdmin, roleIds: memberRoleIds(member) }, ctx.config.allowedRoles)) return "NO_PERMISSION";
  if (!message.content.trim()) return "MUSIC_EMPTY";
  if (message.content.length > MAX_QUERY_LENGTH) return "QUERY_NOT_ALLOWED";
  if (!member?.voice.channelId) return "NOT_IN_VOICE";
  return ctx.lavalink.isAvailable() ? undefined : "LAVALINK_UNAVAILABLE";
}

// Line breaks count as spaces, and <link> is how people write a link without its preview.
const cleanQuery = (content: string): string => content.replace(/\s+/g, " ").trim().replace(/^<(\S+)>$/, "$1");

async function queueSong(ctx: MusicRequestContext, place: PlayerPlace, content: string, requester: { id: string }): Promise<Answer> {
  const check = await checkPlaybackQuery(cleanQuery(content));
  if (!check.ok) return { key: check.reason };
  const target = playerInChannel(ctx, place);
  if (!target) return { key: "ERROR_SAME_VOICE_CHANNEL" };
  const { player, created } = target;
  try {
    const found = await searchTracks(player, check.query, requester);
    // Only joins once there is something to play.
    if (found.tracks.length > 0 && !player.connected) await player.connect();
    const result = await enqueue(player, found, { requester });
    if (result.ok) ctx.lifecycle.schedulePlayerUpdate(place.guildId, 0);
    return result;
  } finally {
    // Nothing came of it: a player made for this request does not stay. `connected` turns true too late to tell.
    if (created && !player.queue.current) await player.destroy().catch(() => {});
  }
}

// Per server, one after another: songs queue in the order they were typed.
const lines = new Map<string, Promise<unknown>>();

function inTurn<T>(guildId: string, run: () => Promise<T>): Promise<T> {
  const turn = (lines.get(guildId) ?? Promise.resolve()).then(run);
  const settled = turn.catch(() => {}).finally(() => {
    if (lines.get(guildId) === settled) lines.delete(guildId);
  });
  lines.set(guildId, settled);
  return turn;
}

async function answerTo(message: MusicMessage, ctx: MusicRequestContext): Promise<Answer> {
  const reason = refusal(message, ctx);
  const voiceChannelId = message.member?.voice.channelId;
  if (reason || !voiceChannelId) return { key: reason ?? "NOT_IN_VOICE" };
  const place = { guildId: message.guildId, voiceChannelId, textChannelId: message.channelId };
  try {
    return await inTurn(message.guildId, () => queueSong(ctx, place, message.content, message.author));
  } catch (error) {
    logger.error("Error in a music channel request:", error);
    return { key: lavalinkErrorKey(error) };
  }
}

export async function handleMusicMessage(message: MusicMessage, ctx: MusicRequestContext, limiter = cooldown): Promise<void> {
  // Its own are the panel, votes and answers.
  if (message.author.id === message.client.user.id || message.system || !ctx.panels.isMusicChannel(message.guildId, message.channelId)) return;
  message.delete().catch((error: unknown) => logger.warn(`Could not delete a message in the music channel: ${error instanceof Error ? error.message : String(error)}`));
  if (message.author.bot) return;
  const pace = limiter.check(`${message.guildId}:${message.author.id}`);
  if (pace === "ignore") return;
  const { key, args = [] }: Answer = pace === "warn" ? { key: "MUSIC_SLOW_DOWN" } : await answerTo(message, ctx);
  // The title could hold a mention: nobody is pinged.
  const notice = await message.channel.send({ content: `<@${message.author.id}> ${ctx.t(key, ...args)}`, allowedMentions: { parse: [] } });
  deleteLater(notice, NOTICE_MS);
}

const SHORT_REPLIES = new Set(["play", "radio"]);
const LONG_REPLY_MS = 60_000;

export interface TidyInteraction {
  guildId: string | null;
  channelId: string | null;
  commandName?: string;
  // False for a public reply; null when it only updated a message, which must stay.
  ephemeral: boolean | null;
  deleteReply(): Promise<unknown>;
}

// Public command replies in the music channel would push the panel out of view. Votes and lyrics stay a minute.
export function tidyReply(interaction: TidyInteraction, panels: Pick<MusicPanels, "isMusicChannel">): void {
  const { guildId, channelId, commandName = "" } = interaction;
  if (interaction.ephemeral !== false || !guildId || !channelId || !panels.isMusicChannel(guildId, channelId)) return;
  deleteLater({ delete: () => interaction.deleteReply() }, SHORT_REPLIES.has(commandName) ? NOTICE_MS : LONG_REPLY_MS);
}
