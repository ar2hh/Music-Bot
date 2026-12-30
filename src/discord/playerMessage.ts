// The per-guild player message, and the channel it lives in.
import { type Client, type Message, RESTJSONErrorCodes, type SendableChannels } from "discord.js";
import type { LavalinkManager, Player, Track } from "lavalink-client";
import { logger } from "../logger.ts";
import type { PlayerState } from "../player/state.ts";
import type { MusicPanels } from "./musicPanel.ts";
import { deleteLater } from "./deleteLater.ts";
import { buildPlayerCard } from "./playerCard.ts";
import type { Translate } from "./text.ts";
import type { CardMessage } from "./theme.ts";

// How long a notice stays in a music channel.
const NOTICE_MS = 10_000;

interface Location {
  messageId: string;
  channelId: string;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const GONE: ReadonlySet<unknown> = new Set([
  RESTJSONErrorCodes.UnknownMessage,
  RESTJSONErrorCodes.UnknownChannel,
  RESTJSONErrorCodes.MissingAccess,
  RESTJSONErrorCodes.MissingPermissions,
]);

// The message is deleted or out of reach, so trying again is no use.
const isGone = (error: unknown): boolean => typeof error === "object" && error !== null && "code" in error && GONE.has(error.code);

export interface PlayerMessageDeps {
  client: Pick<Client, "channels">;
  manager: Pick<LavalinkManager, "getPlayer">;
  state: Pick<PlayerState, "isAutoplay">;
  t: Translate;
  // The music channels, whose panel follows every change this message does.
  panels: Pick<MusicPanels, "isMusicChannel" | "schedule">;
}

export class PlayerMessages {
  readonly #locations = new Map<string, Location>();

  constructor(private readonly deps: PlayerMessageDeps) {}

  has(guildId: string): boolean {
    return this.#locations.has(guildId);
  }

  #render(player: Player, track: Track): CardMessage {
    return buildPlayerCard(player, track, { t: this.deps.t, autoplay: this.deps.state.isAutoplay(player.guildId) });
  }

  async send(channel: SendableChannels, player: Player): Promise<Message | undefined> {
    const track = player.queue.current;
    if (!track) return undefined;
    this.deps.panels.schedule(player.guildId);
    // The panel there is already the player.
    if (this.deps.panels.isMusicChannel(player.guildId, channel.id)) return undefined;
    const message = await channel.send(this.#render(player, track));
    this.#locations.set(player.guildId, { messageId: message.id, channelId: channel.id });
    return message;
  }

  // Falls back to the player's text channel so failure notices still land after the embed is gone.
  #noticeChannel(guildId: string): SendableChannels | undefined {
    const channelId = this.#locations.get(guildId)?.channelId ?? this.deps.manager.getPlayer(guildId)?.textChannelId;
    const channel = channelId ? this.deps.client.channels.cache.get(channelId) : undefined;
    return channel?.isSendable() ? channel : undefined;
  }

  // The channel is read before the first await: callers clean the guild up right after calling this.
  // `quiet` notices say what the panel of a music channel already shows, so they are left out there.
  async sendToPlayerChannel(guildId: string, content: string, { quiet = false } = {}): Promise<void> {
    const channel = this.#noticeChannel(guildId);
    if (!channel) return;
    const inMusicChannel = this.deps.panels.isMusicChannel(guildId, channel.id);
    if (quiet && inMusicChannel) return;
    try {
      // Mentions are suppressed: with autoplay the interpolated title can come from a track nobody chose.
      const message = await channel.send({ content, allowedMentions: { parse: [] } });
      if (inMusicChannel) deleteLater(message, NOTICE_MS);
    } catch (error) {
      logger.debug(`Failed to send player channel message: ${errorMessage(error)}`);
    }
  }

  async update(guildId: string): Promise<void> {
    this.deps.panels.schedule(guildId);
    const player = this.deps.manager.getPlayer(guildId);
    const track = player?.queue.current;
    const location = this.#locations.get(guildId);
    if (!player || !track || !location) return;
    const channel = this.deps.client.channels.cache.get(location.channelId);
    if (!channel?.isTextBased()) return;
    try {
      const message = channel.messages.cache.get(location.messageId) ?? (await channel.messages.fetch(location.messageId));
      await message.edit(this.#render(player, track));
    } catch (error) {
      this.#editFailed(guildId, location, error);
    }
  }

  #editFailed(guildId: string, location: Location, error: unknown): void {
    logger.warn(`Could not update the player message: ${errorMessage(error)}`);
    // Anything else may work next time; the song may have ended meanwhile.
    if (isGone(error) && this.#locations.get(guildId) === location) this.#locations.delete(guildId);
  }

  async delete(guildId: string): Promise<void> {
    this.deps.panels.schedule(guildId);
    const location = this.#locations.get(guildId);
    if (!location) return;
    this.#locations.delete(guildId);
    const channel = this.deps.client.channels.cache.get(location.channelId);
    if (!channel?.isTextBased()) return;
    // The message may already be gone (deleted by hand); nothing to do then.
    await channel.messages
      .fetch(location.messageId)
      .then((message) => message.delete())
      .catch(() => {});
  }
}
