// The look every message shares: colours, icons and cards (Discord's Components V2 layout).
import {
  ActionRowBuilder,
  type APIMessageTopLevelComponent,
  ButtonBuilder,
  ButtonStyle,
  type ComponentEmojiResolvable,
  ContainerBuilder,
  type JSONEncodable,
  MessageFlags,
  SectionBuilder,
  SeparatorBuilder,
  type StringSelectMenuBuilder,
  TextDisplayBuilder,
} from "discord.js";
import { safeLinkUrl } from "./text.ts";

export const COLORS = { brand: 0x8b93ff, paused: 0xf2b84b, error: 0xe5484d } as const;

// Shown until the bot's own icons are uploaded, and when that fails.
const EMOJIS = {
  back: "⏮️",
  play: "▶️",
  pause: "⏸️",
  skip: "⏭️",
  stop: "⏹️",
  queue: "📜",
  rewind: "⏪",
  forward: "⏩",
  volumedown: "🔉",
  volumeup: "🔊",
  shuffle: "🔀",
  loop: "🔁",
  autoplay: "📻",
  replay: "🔄",
  clear: "🗑️",
  first: "⏮️",
  previous: "◀️",
  next: "▶️",
  last: "⏭️",
  cancel: "❌",
} as const;

export type IconName = keyof typeof EMOJIS;

const icons = new Map<IconName, { id: string; name: string }>();

export const setIcon = (name: IconName, emoji: { id: string; name: string }): unknown => icons.set(name, emoji);

// Back to normal emojis, for tests.
export const forgetIcons = (): void => icons.clear();

export const icon = (name: IconName): ComponentEmojiResolvable => icons.get(name) ?? EMOJIS[name];

// A message made of cards. Text in a card pings like normal text, unlike an embed: nobody is mentioned.
export interface CardMessage {
  components: JSONEncodable<APIMessageTopLevelComponent>[];
  flags: MessageFlags.IsComponentsV2;
  allowedMentions: { parse: [] };
}

export interface PrivateCard extends Omit<CardMessage, "flags"> {
  flags: [MessageFlags.IsComponentsV2, MessageFlags.Ephemeral];
}

export const cardMessage = (...components: ContainerBuilder[]): CardMessage => ({ components, flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } });

// For a reply only the person who asked sees.
export const privately = (message: CardMessage): PrivateCard => ({ ...message, flags: [MessageFlags.IsComponentsV2, MessageFlags.Ephemeral] });

export const card = (color: number): ContainerBuilder => new ContainerBuilder().setAccentColor(color);

export const line = (content: string): TextDisplayBuilder => new TextDisplayBuilder().setContent(content);

export const divider = (): SeparatorBuilder => new SeparatorBuilder().setDivider(true);

// The texts start with the sign that says how serious they are.
function noticeColor(text: string): number {
  if (text.startsWith("❌")) return COLORS.error;
  return /^(⚠|⏳|⏱)/u.test(text) ? COLORS.paused : COLORS.brand;
}

// A short answer or message.
export const notice = (text: string): CardMessage => cardMessage(card(noticeColor(text)).addTextDisplayComponents(line(text)));

export type CardRow = ActionRowBuilder<ButtonBuilder> | ActionRowBuilder<StringSelectMenuBuilder>;

export interface PageCard {
  title: string;
  body: string;
  footer?: string;
  pictureUrl?: string | null;
  rows?: readonly CardRow[];
}

// A title, some text and what can be done with it. All text of a message together may have 4000 characters.
export function pageCard({ title, body, footer, pictureUrl, rows = [] }: PageCard): CardMessage {
  const container = card(COLORS.brand);
  addWithPicture(container, `### ${plain(title)}\n${body}`, pictureUrl);
  if (footer) container.addTextDisplayComponents(line(`-# ${footer}`));
  if (rows.length > 0) container.addSeparatorComponents(divider());
  for (const row of rows) container.addActionRowComponents<ButtonBuilder | StringSelectMenuBuilder>(row);
  return cardMessage(container);
}

export const iconButton = (customId: string, name: IconName, disabled = false): ButtonBuilder =>
  new ButtonBuilder().setCustomId(customId).setEmoji(icon(name)).setStyle(ButtonStyle.Secondary).setDisabled(disabled);

export const buttonRow = (...buttons: ButtonBuilder[]): ActionRowBuilder<ButtonBuilder> => new ActionRowBuilder<ButtonBuilder>().addComponents(buttons);

// `<prefix>:<first|prev|next|last>:<page>`, for a list of more than one page.
export function pageRow(prefix: string, page: number, totalPages: number): ActionRowBuilder<ButtonBuilder> {
  return buttonRow(
    iconButton(`${prefix}:first:1`, "first", page === 1),
    iconButton(`${prefix}:prev:${page - 1}`, "previous", page === 1),
    iconButton(`${prefix}:next:${page + 1}`, "next", page === totalPages),
    iconButton(`${prefix}:last:${totalPages}`, "last", page === totalPages),
  );
}

// Text with a small picture beside it; only the text when there is no usable picture.
export function addWithPicture(container: ContainerBuilder, content: string, pictureUrl: string | null | undefined): void {
  const url = safeLinkUrl(pictureUrl);
  if (!url) container.addTextDisplayComponents(line(content));
  else container.addSectionComponents(new SectionBuilder().addTextDisplayComponents(line(content)).setThumbnailAccessory((thumbnail) => thumbnail.setURL(url)));
}

// The texts carry emojis for the places that show them as they are; titles leave the leading one out.
export const plain = (text: string): string => text.replace(/^[^\p{L}\p{N}*[<`]+/u, "");
