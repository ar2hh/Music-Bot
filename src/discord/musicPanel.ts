// The panel of a server's music channel: one message that always shows the player, playing or idle.
import { type Client, type GuildTextBasedChannel, RESTJSONErrorCodes, type SendableChannels } from "discord.js";
import type { LavalinkManager } from "lavalink-client";
import { logger } from "../logger.ts";
import type { PlayerState } from "../player/state.ts";
import type { MusicChannel, MusicChannelStore } from "../settings/musicChannels.ts";
import { buildIdleCard, buildPlayerCard } from "./playerCard.ts";
import type { Translate } from "./text.ts";
import type { CardMessage } from "./theme.ts";

// Bursts of changes become one edit.
const REFRESH_DELAY_MS = 500;
// A deleted panel comes back, but not in an endless fight with whatever deletes it.
const REPOST_DELAY_MS = 3000;
const REPOST_WINDOW_MS = 10 * 60_000;
const MAX_REPOSTS = 5;
const RETRY_MS = 15_000;
const MAX_RETRIES = 5;
// Discord gives and deletes at most 100 messages at a time; this is up to 1000.
const PAGE_SIZE = 100;
const MAX_PAGES = 10;

export interface MusicPanelDeps {
  client: Pick<Client, "channels" | "user">;
  manager: Pick<LavalinkManager, "getPlayer">;
  state: Pick<PlayerState, "isAutoplay">;
  store: MusicChannelStore;
  t: Translate;
}

const hasCode = (error: unknown, code: number): boolean => typeof error === "object" && error !== null && "code" in error && error.code === code;
// Discord refuses to turn a message in the old embed layout into a card.
const isRefused = (error: unknown): boolean => typeof error === "object" && error !== null && "status" in error && error.status === 400;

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
  readonly #work = new Map<string, Promise<boolean>>();
  readonly #failures = new Map<string, number>();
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

  refreshAll(): void {
    for (const { guildId } of this.deps.store.list()) this.schedule(guildId, 0);
  }

  // Never rejects: false when it failed, and then it is tried again.
  refresh(guildId: string): Promise<boolean> {
    return this.#inTurn(guildId, () => this.#sync(guildId));
  }

  #inTurn(guildId: string, work: () => Promise<void>): Promise<boolean> {
    const previous = this.#work.get(guildId) ?? Promise.resolve(true);
    const next = previous
      .then(work)
      .then(() => {
        this.#failures.delete(guildId);
        return true;
      })
      .catch((error: unknown) => {
        logger.warn(`Could not update the music channel in guild ${guildId}: ${error instanceof Error ? error.message : String(error)}`);
        this.#retry(guildId);
        return false;
      })
      .finally(() => {
        if (this.#work.get(guildId) === next) this.#work.delete(guildId);
      });
    this.#work.set(guildId, next);
    return next;
  }

  // After the last song no change would come to put it right.
  #retry(guildId: string): void {
    const failures = (this.#failures.get(guildId) ?? 0) + 1;
    this.#failures.set(guildId, failures);
    if (failures <= MAX_RETRIES && !this.#timers.has(guildId)) this.schedule(guildId, RETRY_MS * failures);
  }

  #render({ guildId, bannerUrl }: MusicChannel): CardMessage {
    const { t, state, manager, client } = this.deps;
    const player = manager.getPlayer(guildId);
    const track = player?.queue.current;
    if (player && track) return buildPlayerCard(player, track, { t, autoplay: state.isAutoplay(guildId) });
    return buildIdleCard(t, { bannerUrl, avatarUrl: client.user?.displayAvatarURL({ size: 512 }) ?? null });
  }

  async #sync(guildId: string): Promise<void> {
    const entry = this.deps.store.get(guildId);
    const channel = entry && this.deps.client.channels.cache.get(entry.channelId);
    if (entry && channel?.isSendable()) await this.#showIn(channel, entry);
  }

  async #showIn(channel: SendableChannels, entry: MusicChannel): Promise<void> {
    const { guildId } = entry;
    const view = this.#render(entry);
    const shown = JSON.stringify([entry.channelId, view]);
    if (entry.messageId && this.#shown.get(guildId) === shown) return;
    const edited = entry.messageId ? await this.#edit(channel, entry.messageId, view) : "gone";
    if (edited === "done" || (await this.#post(channel, entry, view))) this.#shown.set(guildId, shown);
    if (edited === "refused") await this.deleteMessage(entry);
  }

  // False when the music channel was turned off or moved while the message was on its way.
  async #post(channel: SendableChannels, { guildId, channelId }: MusicChannel, view: CardMessage): Promise<boolean> {
    const message = await channel.send(view);
    const kept = this.deps.store.setMessage(guildId, channelId, message.id);
    if (!kept) await message.delete();
    return kept;
  }

  async #edit(channel: SendableChannels, messageId: string, view: CardMessage): Promise<"done" | "gone" | "refused"> {
    try {
      await channel.messages.edit(messageId, view);
      return "done";
    } catch (error) {
      if (hasCode(error, RESTJSONErrorCodes.UnknownMessage)) return "gone";
      if (isRefused(error)) return "refused";
      throw error;
    }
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
    this.#failures.delete(guildId);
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
