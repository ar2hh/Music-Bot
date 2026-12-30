// The current song as the status of the voice channel, for VOICE_CHANNEL_STATUS.
import { type Client, RESTJSONErrorCodes, type RESTPutAPIChannelVoiceStatusJSONBody } from "discord.js";
import type { LavalinkManager, Player, Track } from "lavalink-client";
import { logger } from "../logger.ts";
import { finishWithin } from "../runtime.ts";
import type { ShownStatus, VoiceStatusStore } from "../settings/voiceStatuses.ts";
import { truncateText } from "./text.ts";

const MAX_STATUS_LENGTH = 500;
// The bot leaves voice only after its status is cleared, so a slow Discord must not hold it there.
const CLEAR_TIMEOUT_MS = 1000;
const NO_PERMISSION: ReadonlySet<unknown> = new Set([RESTJSONErrorCodes.MissingAccess, RESTJSONErrorCodes.MissingPermissions]);

export function statusText({ title, author }: Pick<Track["info"], "title" | "author">): string {
  const song = title.toLowerCase().includes(author.toLowerCase()) ? title : `${title} - ${author}`;
  return truncateText(`🎵 ${song}`, MAX_STATUS_LENGTH);
}

const isUnknownChannel = (error: unknown): boolean => error instanceof Error && "code" in error && error.code === RESTJSONErrorCodes.UnknownChannel;

function lacksPermission(error: unknown): boolean {
  return error instanceof Error && "code" in error && NO_PERMISSION.has(error.code);
}

interface StatusRest {
  put(path: `/${string}`, options: { body: RESTPutAPIChannelVoiceStatusJSONBody }): Promise<unknown>;
}

export class VoiceStatus {
  // The channel that shows a status, by guild.
  readonly #channels = new Map<string, string>();
  // The last clear, by guild.
  readonly #clears = new Map<string, Promise<unknown>>();
  readonly #warned = new Set<string>();

  constructor(
    private readonly rest: StatusRest,
    private readonly store: VoiceStatusStore,
  ) {}

  // Never rejects. Also waits for a clear that is already on its way.
  async clear(guildId: string): Promise<void> {
    const channelId = this.#channels.get(guildId);
    if (channelId) {
      this.#channels.delete(guildId);
      const request = this.#erase({ guildId, channelId }).catch((error: unknown) => {
        logger.debug(`Could not clear the voice channel status in guild ${guildId}:`, error);
      });
      this.#clears.set(guildId, finishWithin(request, CLEAR_TIMEOUT_MS));
    }
    await this.#clears.get(guildId);
  }

  show(guildId: string, channelId: string | null, track: Track | null): void {
    if (!channelId || !track) return;
    const isNew = this.#channels.get(guildId) !== channelId;
    if (isNew) void this.clear(guildId);
    this.#channels.set(guildId, channelId);
    this.#display({ guildId, channelId }, statusText(track.info), isNew).catch((error: unknown) => this.#report(guildId, error));
  }

  // After a start: the statuses the last run left behind.
  async clearLeftovers(): Promise<void> {
    await Promise.all(this.store.list().map((entry) => this.#clearLeftover(entry)));
  }

  // In the channel the bot may clear a status it could not clear from outside.
  async joined(guildId: string, channelId: string): Promise<void> {
    if (this.store.has(channelId)) await this.#clearLeftover({ guildId, channelId });
  }

  // The bot is no longer in that server.
  forgetGuild(guildId: string): void {
    this.store.removeGuild(guildId);
  }

  async #clearLeftover(entry: ShownStatus): Promise<void> {
    // Already showing a new song there.
    if (this.#channels.get(entry.guildId) === entry.channelId) return;
    try {
      await this.#erase(entry);
    } catch (error) {
      const reason = lacksPermission(error) ? "outside the channel the bot needs the \"Manage Channels\" permission" : String(error);
      logger.warn(`Could not clear an old voice channel status in guild ${entry.guildId}: ${reason}. It tries again when it joins that channel.`);
    }
  }

  // Saved before it shows, so a crash in between leaves nothing unknown.
  async #display(entry: ShownStatus, text: string, isNew: boolean): Promise<void> {
    if (isNew) this.store.add(entry);
    await this.#put(entry.channelId, text);
  }

  async #erase({ guildId, channelId }: ShownStatus): Promise<void> {
    try {
      await this.#put(channelId, null);
    } catch (error) {
      if (!isUnknownChannel(error)) throw error;
    }
    // A song that started meanwhile shows there again.
    if (this.#channels.get(guildId) !== channelId) this.store.remove(channelId);
  }

  async #put(channelId: string, status: string | null): Promise<void> {
    await this.rest.put(`/channels/${channelId}/voice-status`, { body: { status } });
  }

  #report(guildId: string, error: unknown): void {
    if (!lacksPermission(error) || this.#warned.has(guildId)) {
      logger.debug(`Could not set the voice channel status in guild ${guildId}:`, error);
      return;
    }
    this.#warned.add(guildId);
    logger.warn(`Could not set the voice channel status in guild ${guildId}: the bot needs the "Set Voice Channel Status" permission there`);
  }
}

// Outside the channel Discord asks for one more permission, so the status goes before the bot does. Every way out of
// voice goes through disconnect(), and lavalink-client has no event before it.
// shortcut: a song queued while this waits is lost with the player, make new requests wait for it if that is ever reported.
function clearBeforeLeaving(player: Player, status: VoiceStatus): void {
  const disconnect = player.disconnect.bind(player);
  player.disconnect = async (force) => {
    await status.clear(player.guildId);
    return disconnect(force);
  };
}

// Also with VOICE_CHANNEL_STATUS off: it may have been on before the restart.
export function cleanUpVoiceStatus(client: Pick<Client, "on" | "once" | "user">, status: VoiceStatus): void {
  client.once("clientReady", () => void status.clearLeftovers());
  client.on("voiceStateUpdate", (_before, { id, channelId, guild }) => {
    if (id === client.user?.id && channelId) void status.joined(guild.id, channelId);
  });
  client.on("guildDelete", (guild) => status.forgetGuild(guild.id));
}

export function showVoiceStatus(manager: LavalinkManager, status: VoiceStatus): void {
  manager.on("playerCreate", (player) => clearBeforeLeaving(player, status));
  manager.on("trackStart", (player, track) => {
    // Its status is already cleared, and nothing would clear this one.
    if (player.getData("internal_destroystatus") !== true) status.show(player.guildId, player.voiceChannelId, track);
  });
  manager.on("playerMove", (player, _from, channelId) => status.show(player.guildId, channelId, player.queue.current));
  manager.on("queueEnd", (player) => void status.clear(player.guildId));
}
