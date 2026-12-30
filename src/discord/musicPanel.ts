// The panel of a server's music channel: one message that always shows the player, playing or idle.
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, type Client, EmbedBuilder, type GuildTextBasedChannel, RESTJSONErrorCodes } from "discord.js";
import type { LavalinkManager, Player } from "lavalink-client";
import { logger } from "../logger.ts";
import type { PlayerState } from "../player/state.ts";
import type { MusicChannel, MusicChannelStore } from "../settings/musicChannels.ts";
import { buildProgressEmbed } from "./playerMessage.ts";
import type { Translate } from "./text.ts";

const COLOR = 0x0099ff;
// Bursts of changes become one edit.
const REFRESH_DELAY_MS = 500;
// A deleted panel comes back, but not in an endless fight with whatever deletes it.
const REPOST_DELAY_MS = 3000;
const REPOST_WINDOW_MS = 10 * 60_000;
const MAX_REPOSTS = 5;
// Discord gives and deletes at most 100 messages at a time; this is up to 1000.
const PAGE_SIZE = 100;
const MAX_PAGES = 10;

export interface PanelView {
  embeds: EmbedBuilder[];
  components: ActionRowBuilder<ButtonBuilder>[];
}

interface PanelLook {
  t: Translate;
  autoplay: boolean;
  // The server's own picture, or the bot's avatar.
  bannerUrl: string | null;
}

function panelButtons(player: Player | undefined, autoplay: boolean): ActionRowBuilder<ButtonBuilder>[] {
  const mode = player?.repeatMode ?? "off";
  const button = (action: string, emoji: string, style = ButtonStyle.Secondary): ButtonBuilder =>
    new ButtonBuilder().setCustomId(`player:${action}`).setEmoji(emoji).setStyle(style).setDisabled(!player);
  const row = (...buttons: ButtonBuilder[]): ActionRowBuilder<ButtonBuilder> => new ActionRowBuilder<ButtonBuilder>().addComponents(buttons);
  return [
    row(button("back", "⏮️"), button("playpause", player?.paused ? "▶️" : "⏸️", ButtonStyle.Primary), button("skip", "⏭️"), button("stop", "⏹️", ButtonStyle.Danger), button("replay", "🔄")),
    row(
      button("shuffle", "🔀"),
      button("loop", mode === "track" ? "🔂" : "🔁", mode === "off" ? ButtonStyle.Secondary : ButtonStyle.Success),
      button("queue", "📜"),
      button("clear", "🗑️"),
      button("autoplay", "📻", autoplay ? ButtonStyle.Success : ButtonStyle.Secondary),
    ),
    row(button("rewind", "⏪"), button("forward", "⏩"), button("volumedown", "🔉"), button("volumeup", "🔊")),
  ];
}

export function buildPanel(player: Player | undefined, { t, autoplay, bannerUrl }: PanelLook): PanelView {
  const track = player?.queue.current;
  if (!player || !track) {
    const embed = new EmbedBuilder().setColor(COLOR).setTitle(t("PLAYER_TITLE")).setDescription(t("MUSIC_IDLE")).setImage(bannerUrl);
    return { embeds: [embed], components: panelButtons(undefined, false) };
  }
  // Without the time, an unchanged panel renders the same and is not sent again.
  const embed = buildProgressEmbed(player, track, { t, autoplay }).setTimestamp(null);
  return { embeds: [embed], components: panelButtons(player, autoplay) };
}

export interface MusicPanelDeps {
  client: Pick<Client, "channels" | "user">;
  manager: Pick<LavalinkManager, "getPlayer">;
  state: Pick<PlayerState, "isAutoplay">;
  store: MusicChannelStore;
  t: Translate;
}

const hasCode = (error: unknown, code: number): boolean => typeof error === "object" && error !== null && "code" in error && error.code === code;

// Deletes what came after a message: from people, other bots and this one. Pinned and system messages stay, and Discord
// refuses the ones older than 14 days.
async function deleteAfter(channel: GuildTextBasedChannel, messageId: string): Promise<number> {
  let after = messageId;
  let deleted = 0;
  for (let page = 0; page < MAX_PAGES; page++) {
    const found = await channel.messages.fetch({ after, limit: PAGE_SIZE, cache: false });
    const clutter = found.filter((message) => !message.pinned && !message.system);
    if (clutter.size > 0) deleted += (await channel.bulkDelete(clutter, true)).size;
    if (found.size < PAGE_SIZE) break;
    after = [...found.keys()].reduce((newest, id) => (BigInt(id) > BigInt(newest) ? id : newest), after);
  }
  return deleted;
}

export class MusicPanels {
  readonly #timers = new Map<string, ReturnType<typeof setTimeout>>();
  // One edit or post at a time per server, or two posts could both become the panel.
  readonly #work = new Map<string, Promise<void>>();
  // What each panel shows, to leave out edits that change nothing.
  readonly #shown = new Map<string, string>();
  readonly #reposts = new Map<string, number[]>();

  constructor(private readonly deps: MusicPanelDeps) {}

  isMusicChannel(guildId: string, channelId: string): boolean {
    return this.deps.store.get(guildId)?.channelId === channelId;
  }

  schedule(guildId: string, delayMs = REFRESH_DELAY_MS): void {
    if (!this.deps.store.get(guildId)) return;
    clearTimeout(this.#timers.get(guildId));
    this.#timers.set(
      guildId,
      setTimeout(() => {
        this.#timers.delete(guildId);
        void this.refresh(guildId);
      }, delayMs),
    );
  }

  // After a start or a lost connection: panels may show an old song, with everything typed meanwhile below them.
  catchUp(): void {
    for (const { guildId } of this.deps.store.list()) void this.#inTurn(guildId, () => this.#catchUp(guildId));
  }

  // Never rejects; a failure is logged and the next change tries again.
  refresh(guildId: string): Promise<void> {
    return this.#inTurn(guildId, () => this.#sync(guildId));
  }

  #inTurn(guildId: string, work: () => Promise<void>): Promise<void> {
    const previous = this.#work.get(guildId) ?? Promise.resolve();
    const next = previous
      .then(work)
      .catch((error: unknown) => logger.warn(`Could not update the music channel in guild ${guildId}: ${error instanceof Error ? error.message : String(error)}`))
      .finally(() => {
        if (this.#work.get(guildId) === next) this.#work.delete(guildId);
      });
    this.#work.set(guildId, next);
    return next;
  }

  #render(entry: MusicChannel): PanelView {
    const avatar = this.deps.client.user?.displayAvatarURL({ size: 512 }) ?? null;
    return buildPanel(this.deps.manager.getPlayer(entry.guildId), {
      t: this.deps.t,
      autoplay: this.deps.state.isAutoplay(entry.guildId),
      bannerUrl: entry.bannerUrl ?? avatar,
    });
  }

  async #sync(guildId: string): Promise<void> {
    const entry = this.deps.store.get(guildId);
    const channel = entry && this.deps.client.channels.cache.get(entry.channelId);
    if (!entry || !channel?.isSendable()) return;
    const view = this.#render(entry);
    const shown = JSON.stringify([entry.channelId, view]);
    if (entry.messageId) {
      if (this.#shown.get(guildId) === shown) return;
      try {
        await channel.messages.edit(entry.messageId, view);
        this.#shown.set(guildId, shown);
        return;
      } catch (error) {
        if (!hasCode(error, RESTJSONErrorCodes.UnknownMessage)) throw error;
      }
    }
    const message = await channel.send(view);
    // Turned off or moved while the message was on its way.
    if (this.deps.store.setMessage(guildId, entry.channelId, message.id)) this.#shown.set(guildId, shown);
    else await message.delete();
  }

  async #catchUp(guildId: string): Promise<void> {
    const panelId = this.deps.store.get(guildId)?.messageId;
    // Discord may have lost the edit of a connection that dropped.
    this.#shown.delete(guildId);
    await this.#sync(guildId);
    const entry = this.deps.store.get(guildId);
    // A panel posted just now is already the last message, and says nothing about which of the others are new.
    if (!panelId || entry?.messageId !== panelId) return;
    const channel = this.deps.client.channels.cache.get(entry.channelId);
    if (!channel?.isSendable() || channel.isDMBased()) return;
    const deleted = await deleteAfter(channel, panelId);
    if (deleted > 0) logger.info(`Deleted ${deleted} messages posted in the music channel of guild ${guildId} while the bot was away`);
  }

  // Someone deleted messages: when the panel is among them it is posted again.
  messagesDeleted(guildId: string, messageIds: readonly string[]): void {
    const entry = this.deps.store.get(guildId);
    if (!entry?.messageId || !messageIds.includes(entry.messageId)) return;
    this.deps.store.setMessage(guildId, entry.channelId, null);
    this.#shown.delete(guildId);
    const now = Date.now();
    const recent = (this.#reposts.get(guildId) ?? []).filter((at) => now - at < REPOST_WINDOW_MS);
    if (recent.length >= MAX_REPOSTS) {
      logger.warn(`The music channel panel in guild ${guildId} keeps being deleted; it comes back with the next song.`);
      return;
    }
    this.#reposts.set(guildId, [...recent, now]);
    this.schedule(guildId, REPOST_DELAY_MS);
  }

  channelDeleted(guildId: string, channelId: string): void {
    if (this.isMusicChannel(guildId, channelId)) this.forget(guildId);
  }

  // Turns the music channel off without touching Discord.
  forget(guildId: string): void {
    clearTimeout(this.#timers.get(guildId));
    this.#timers.delete(guildId);
    this.#shown.delete(guildId);
    this.#reposts.delete(guildId);
    this.deps.store.remove(guildId);
  }

  async deleteMessage({ channelId, messageId }: MusicChannel): Promise<void> {
    const channel = this.deps.client.channels.cache.get(channelId);
    if (!messageId || !channel?.isTextBased()) return;
    // It may already be gone.
    await channel.messages.delete(messageId).catch(() => {});
  }

  stop(): void {
    for (const timer of this.#timers.values()) clearTimeout(timer);
    this.#timers.clear();
  }
}
