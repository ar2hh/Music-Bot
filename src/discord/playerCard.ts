// The player as a card: in the music channel, where /play was used and in /nowplaying.
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, MediaGalleryBuilder, StringSelectMenuBuilder } from "discord.js";
import type { Player, RepeatMode, Track } from "lavalink-client";
import type { MessageKey } from "../i18n.ts";
import { progressLine, type ProgressView } from "../player/progress.ts";
import { coverColor } from "./coverColor.ts";
import { escapeTruncated, markdownLink, type Translate, truncateText } from "./text.ts";
import { addWithPicture, card, type CardMessage, cardMessage, COLORS, divider, icon, type IconName, line, plain } from "./theme.ts";

const TITLE_LENGTH = 200;
const ARTIST_LENGTH = 100;

export type PlayerView = ProgressView & Pick<Player, "volume" | "repeatMode"> & { queue: { tracks: readonly unknown[] }; getData(key: string): unknown };

export interface PlayerLook {
  t: Translate;
  autoplay: boolean;
}

// lavalink-client stores whatever was passed as requester; we pass the Discord user.
export function requesterId(requester: unknown): string | undefined {
  if (typeof requester !== "object" || requester === null || !("id" in requester)) return undefined;
  const { id } = requester;
  return typeof id === "string" && /^\d+$/.test(id) ? id : undefined;
}

function addedBy(track: Track, t: Translate): string | undefined {
  const id = requesterId(track.requester);
  const who = track.userData?.autoplay ? plain(t("AUTOPLAY_REQUESTER")) : id && `<@${id}>`;
  return who ? `${plain(t("PLAYER_REQUESTED_BY"))} ${who}` : undefined;
}

const LOOP_KEYS = { off: "PANEL_LOOP_OFF", track: "PANEL_LOOP_TRACK", queue: "PANEL_LOOP_QUEUE" } as const satisfies Record<RepeatMode, MessageKey>;
const loopText = (mode: RepeatMode, t: Translate): string => t("PANEL_LOOP_LABEL", t(LOOP_KEYS[mode]));

function details(player: PlayerView, track: Track, { t, autoplay }: PlayerLook): string {
  const parts = [
    addedBy(track, t),
    `${plain(t("PLAYER_QUEUE_COUNT"))}: ${t("PLAYER_SONGS_COUNT", player.queue.tracks.length)}`,
    t("PLAYER_VOLUME", player.volume),
    player.repeatMode === "off" ? undefined : loopText(player.repeatMode, t),
    autoplay ? t("PANEL_BUTTON_AUTOPLAY_ON") : undefined,
  ];
  return parts.filter(Boolean).join("  •  ");
}

const button = (action: string, name: IconName): ButtonBuilder => new ButtonBuilder().setCustomId(`player:${action}`).setEmoji(icon(name)).setStyle(ButtonStyle.Secondary);

const row = (...buttons: ButtonBuilder[]): ActionRowBuilder<ButtonBuilder> => new ActionRowBuilder<ButtonBuilder>().addComponents(buttons);

const MENU_USES = "menuUses";

// Discord keeps a pick selected, and picking it again does nothing, until the menu changes: each use gives it a new id.
export function renewMenu(player: Player): void {
  player.setData(MENU_USES, Number(player.getData<number | undefined>(MENU_USES) ?? 0) + 1);
}

function moreMenu(player: PlayerView, { t, autoplay }: PlayerLook): ActionRowBuilder<StringSelectMenuBuilder> {
  const option = (value: IconName, label: string) => ({ value, label, emoji: icon(value) });
  const menu = new StringSelectMenuBuilder()
    .setCustomId(`player:more:${Number(player.getData(MENU_USES) ?? 0)}`)
    .setPlaceholder(t("PLAYER_MORE"))
    .addOptions(
      option("shuffle", t("PANEL_BUTTON_SHUFFLE")),
      option("loop", loopText(player.repeatMode, t)),
      option("autoplay", t(autoplay ? "PANEL_BUTTON_AUTOPLAY_ON" : "PANEL_BUTTON_AUTOPLAY_OFF")),
      option("replay", t("PLAYER_MENU_REPLAY")),
      option("clear", t("PANEL_BUTTON_CLEAR")),
    );
  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu);
}

export function buildPlayerCard(player: PlayerView, track: Track, look: PlayerLook, { controls = true } = {}): CardMessage {
  const { t } = look;
  const { info } = track;
  const title = markdownLink(truncateText(info.title || t("UNKNOWN_TITLE"), TITLE_LENGTH), info.uri);
  const state = player.paused ? plain(t("PAUSED")) : t("PLAYER_NOW_PLAYING");
  const container = card(player.paused ? COLORS.paused : (coverColor(info.artworkUrl) ?? COLORS.brand));
  addWithPicture(container, `-# ${state}\n### ${title}\n${escapeTruncated(info.author || "Unknown", ARTIST_LENGTH)}`, info.artworkUrl);
  container.addTextDisplayComponents(line(progressLine(player, info)), line(`-# ${details(player, track, look)}`));
  if (!controls) return cardMessage(container);
  container
    .addSeparatorComponents(divider())
    .addActionRowComponents(
      row(button("back", "back"), button("playpause", player.paused ? "play" : "pause"), button("skip", "skip"), button("stop", "stop"), button("queue", "queue")),
      row(button("rewind", "rewind"), button("forward", "forward"), button("volumedown", "volumedown"), button("volumeup", "volumeup")),
    )
    .addActionRowComponents(moreMenu(player, look));
  return cardMessage(container);
}

// Nothing plays: the server's own banner across the card, or the bot's picture in the corner.
export function buildIdleCard(t: Translate, { bannerUrl, avatarUrl }: { bannerUrl: string | null; avatarUrl: string | null }): CardMessage {
  const container = card(COLORS.brand);
  addWithPicture(container, `### ${plain(t("PLAYER_TITLE"))}\n${t("MUSIC_IDLE")}`, bannerUrl ? null : avatarUrl);
  if (bannerUrl) container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems((item) => item.setURL(bannerUrl)));
  return cardMessage(container);
}
