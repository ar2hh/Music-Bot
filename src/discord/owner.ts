// Private server manager: the owner sends the bot the DM "servers" to list its servers and make it leave one.
// Not a slash command, so Discord shows it to nobody, and anyone else gets no answer.
// The owner is OWNER_ID; without it nobody is.
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder } from "discord.js";
import { logger } from "../logger.ts";
import { paginate } from "../player/actions.ts";
import { escapeText, escapeTruncated, truncateText } from "./text.ts";
import { buttonRow, type CardMessage, notice, pageCard } from "./theme.ts";

const TRIGGER = "servers";
const PREFIX = "owner:";
// A select menu holds at most 25 options.
const PAGE_SIZE = 25;

export interface OwnedGuild {
  id: string;
  name: string;
  memberCount: number;
  available: boolean;
  leave(): Promise<unknown>;
}

type Guilds = ReadonlyMap<string, OwnedGuild>;

export interface OwnerMessage {
  author: { id: string };
  guildId: string | null;
  content: string;
  reply(options: CardMessage): Promise<unknown>;
}

// `owner:page:<page>`, `owner:pick:<page>` (the menu), `owner:leave:<page>:<guild id>`.
export interface OwnerComponent {
  customId: string;
  user: { id: string };
  values?: string[];
  update(options: CardMessage): Promise<unknown>;
}

const button = (customId: string, label: string, style: ButtonStyle): ButtonBuilder => new ButtonBuilder().setCustomId(customId).setLabel(label).setStyle(style);

function serverList(guilds: readonly OwnedGuild[], requestedPage: number, news = ""): CardMessage {
  // Discord sends no name for a server during an outage.
  const sorted = guilds.filter((guild) => guild.available).sort((a, b) => a.name.localeCompare(b.name));
  const page = paginate(sorted, requestedPage, PAGE_SIZE);
  const lines = page.items.map((guild) => `**${escapeTruncated(guild.name, 60)}** • ${guild.memberCount} members • \`${guild.id}\``);
  const look = {
    title: `Servers (${page.totalItems})`,
    body: [news, lines.join("\n") || "The bot is not in any server."].filter(Boolean).join("\n\n"),
    footer: `Page ${page.currentPage}/${page.totalPages}`,
  };
  if (page.items.length === 0) return pageCard(look);

  const menu = new StringSelectMenuBuilder()
    .setCustomId(`${PREFIX}pick:${page.currentPage}`)
    .setPlaceholder("Choose a server to leave...")
    .addOptions(page.items.map((guild) => ({ label: truncateText(guild.name, 100), description: `${guild.memberCount} members • ${guild.id}`, value: guild.id })));
  const pages = buttonRow(
    button(`${PREFIX}page:${page.currentPage - 1}`, "Previous", ButtonStyle.Secondary).setDisabled(!page.hasPrevious),
    button(`${PREFIX}page:${page.currentPage + 1}`, "Next", ButtonStyle.Secondary).setDisabled(!page.hasNext),
  );
  const menuRow = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu);
  return pageCard({ ...look, rows: page.totalPages > 1 ? [menuRow, pages] : [menuRow] });
}

function confirmation(guild: OwnedGuild, page: number): CardMessage {
  const body = `**${escapeText(guild.name)}** • ${guild.memberCount} members • \`${guild.id}\`\n\nThe bot's history and 24/7 setting for it are deleted.`;
  const row = buttonRow(
    button(`${PREFIX}leave:${page}:${guild.id}`, "Leave server", ButtonStyle.Danger),
    button(`${PREFIX}page:${page}`, "Cancel", ButtonStyle.Secondary),
  );
  return pageCard({ title: "Leave this server?", body, rows: [row] });
}

async function leaveServer(guild: OwnedGuild, guilds: Guilds, page: number): Promise<CardMessage> {
  const name = escapeText(guild.name);
  try {
    await guild.leave();
  } catch (error) {
    logger.error(`Could not leave server ${guild.name} (${guild.id}):`, error);
    return serverList([...guilds.values()], page, `❌ Could not leave **${name}**. The console has the reason.`);
  }
  logger.info(`Left server ${guild.name} (${guild.id}) on the owner's request`);
  // The cache drops the server only when Discord's own event arrives.
  const others = [...guilds.values()].filter(({ id }) => id !== guild.id);
  return serverList(others, page, `✅ Left **${name}**.`);
}

export async function handleOwnerMessage(message: OwnerMessage, guilds: Guilds, ownerId: string | undefined): Promise<void> {
  if (message.author.id !== ownerId || message.guildId !== null) return;
  if (message.content.trim().toLowerCase() !== TRIGGER) return;
  await message.reply(serverList([...guilds.values()], 1));
}

export const isOwnerComponent = (customId: string): boolean => customId.startsWith(PREFIX);

export async function handleOwnerComponent(interaction: OwnerComponent, guilds: Guilds, ownerId: string | undefined): Promise<void> {
  if (interaction.user.id !== ownerId) return;
  const [, action, pageText, buttonGuildId] = interaction.customId.split(":");
  const page = Number(pageText);
  if (action === "page") {
    await interaction.update(serverList([...guilds.values()], page));
    return;
  }
  const guild = guilds.get((action === "pick" ? interaction.values?.[0] : buttonGuildId) ?? "");
  if (!guild) await interaction.update(serverList([...guilds.values()], page, "The bot is no longer in that server."));
  else if (action === "leave") await interaction.update(await leaveServer(guild, guilds, page));
  else await interaction.update(confirmation(guild, page));
}

export interface OwnerInbox {
  ownerId: string | undefined;
  users: { fetch(id: string): Promise<{ send(options: CardMessage): Promise<unknown> }> };
}

// Tells the owner about a server that added or removed the bot. Never rejects: the owner may have DMs closed.
export async function alertOwner({ ownerId, users }: OwnerInbox, change: "added" | "removed", guild: Pick<OwnedGuild, "id" | "name" | "memberCount">, total: number): Promise<void> {
  if (!ownerId) return;
  const what = change === "added" ? "📥 Added to" : "📤 Removed from";
  try {
    const owner = await users.fetch(ownerId);
    await owner.send(notice(`${what} **${escapeText(guild.name)}** • ${guild.memberCount} members • \`${guild.id}\`\nServers now: ${total}`));
  } catch (error) {
    logger.warn(`Could not send the owner a server alert: ${error instanceof Error ? error.message : String(error)}`);
  }
}
