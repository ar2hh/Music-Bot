// Reads card messages back, so tests compare texts and buttons and not Discord's nesting.
import { ComponentType, MessageFlags } from "discord.js";

interface Part {
  type: ComponentType;
  content?: string;
  accent_color?: number;
  components?: Part[];
  accessory?: { media?: { url: string } };
}

export interface CardItem {
  custom_id?: string;
  disabled?: boolean;
  placeholder?: string;
  options?: { label: string; value: string; description?: string }[];
}

export interface CardContent {
  color?: number;
  title?: string;
  body: string;
  footer?: string;
  pictureUrl?: string;
  // Buttons and menus, by row.
  rows: CardItem[][];
}

function container(message: unknown): Part {
  const { components = [] } = JSON.parse(JSON.stringify(message ?? {})) as { components?: Part[] };
  const [first] = components;
  if (first?.type !== ComponentType.Container) throw new Error("not a card");
  return first;
}

export function readCard(message: unknown): CardContent {
  const { accent_color: color, components: parts = [] } = container(message);
  const texts = parts.flatMap((part) => (part.type === ComponentType.Section ? (part.components ?? []) : [part])).flatMap(({ content }) => content ?? []);
  const footer = texts.length > 1 && texts.at(-1)?.startsWith("-# ") ? texts.pop()?.slice(3) : undefined;
  const [, title, body] = /^### (.*)\n([^]*)$/.exec(texts.join("\n")) ?? [undefined, undefined, texts.join("\n")];
  const rows = parts.filter((part) => part.type === ComponentType.ActionRow).map((row) => (row.components ?? []) as unknown as CardItem[]);
  return { color, title, body, footer, pictureUrl: parts.flatMap(({ accessory }) => accessory?.media?.url ?? [])[0], rows };
}

export const customIds = (card: CardContent): (string | undefined)[][] => card.rows.map((row) => row.map((item) => item.custom_id));

export interface Notice {
  content: string;
  flags?: MessageFlags.Ephemeral;
}

interface Sent {
  components?: readonly unknown[];
  flags?: unknown;
  allowedMentions?: unknown;
}

// Without the flag Discord refuses the card, and text in a card can ping.
function assertSendable({ flags, allowedMentions }: Sent): void {
  if (![flags].flat().includes(MessageFlags.IsComponentsV2)) throw new Error("a card without its flag");
  if (JSON.stringify(allowedMentions) !== '{"parse":[]}') throw new Error("a card that can ping");
}

// A card that is one text only, as { content } and the ephemeral flag; undefined for anything else.
export function readNotice(message: Sent): Notice | undefined {
  if (!message.components?.length) return undefined;
  const { components: parts = [] } = container(message);
  const [text] = parts;
  if (parts.length !== 1 || text?.type !== ComponentType.TextDisplay) return undefined;
  assertSendable(message);
  const isPrivate = [message.flags].flat().includes(MessageFlags.Ephemeral);
  return { content: text.content ?? "", ...(isPrivate && { flags: MessageFlags.Ephemeral }) };
}

export const simplify = <T extends object>(message: T): T | Notice => readNotice(message) ?? message;
