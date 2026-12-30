// The look every message shares: colours, icons and cards (Discord's Components V2 layout).
import { ContainerBuilder, type JSONEncodable, type APIMessageTopLevelComponent, MessageFlags, SectionBuilder, SeparatorBuilder, TextDisplayBuilder } from "discord.js";
import { safeLinkUrl } from "./text.ts";

export const COLORS = { brand: 0x8b93ff, paused: 0xf2b84b, error: 0xe5484d } as const;

const ICONS = {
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
} as const;

export type IconName = keyof typeof ICONS;

export const icon = (name: IconName): string => ICONS[name];

// A message made of cards. Text in a card pings like normal text, unlike an embed: nobody is mentioned.
export interface CardMessage {
  components: JSONEncodable<APIMessageTopLevelComponent>[];
  flags: MessageFlags.IsComponentsV2;
  allowedMentions: { parse: [] };
}

export const cardMessage = (...components: ContainerBuilder[]): CardMessage => ({ components, flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } });

export const card = (color: number): ContainerBuilder => new ContainerBuilder().setAccentColor(color);

export const line = (content: string): TextDisplayBuilder => new TextDisplayBuilder().setContent(content);

export const divider = (): SeparatorBuilder => new SeparatorBuilder().setDivider(true);

// Text with a small picture beside it; only the text when there is no usable picture.
export function addWithPicture(container: ContainerBuilder, content: string, pictureUrl: string | null | undefined): void {
  const url = safeLinkUrl(pictureUrl);
  if (!url) container.addTextDisplayComponents(line(content));
  else container.addSectionComponents(new SectionBuilder().addTextDisplayComponents(line(content)).setThumbnailAccessory((thumbnail) => thumbnail.setURL(url)));
}

// The texts carry emojis for the places that show them as they are; cards leave the leading one out.
export const plain = (text: string): string => text.replace(/^[^\p{L}\p{N}*[]+/u, "");
