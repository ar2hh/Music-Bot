// Private server manager: the owner sends the bot the DM "servers" to list its servers and make it leave one.
// Not a slash command, so Discord shows it to nobody, and anyone else gets no answer.
import {
  ActionRowBuilder,
  type BaseMessageOptions,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  type InteractionUpdateOptions,
  type MessageReplyOptions,
  StringSelectMenuBuilder,
} from "discord.js";
import { logger } from "../logger.ts";
import { paginate } from "../player/actions.ts";
import { escapeText, escapeTruncated, truncateText } from "./text.ts";

export const OWNER_ID = "382879867114618883";
const TRIGGER = "servers";
const PREFIX = "owner:";
// A select menu holds at most 25 options.
const PAGE_SIZE = 25;
const COLOR = 0x0099ff;

export interface OwnedGuild {
  id: string;
  name: string;
  memberCount: number;
  available: boolean;
  leave(): Promise<unknown>;
}

type Guilds = ReadonlyMap<string, OwnedGuild>;
type View = Required<Pick<BaseMessageOptions, "embeds" | "components">>;

export interface OwnerMessage {
  author: { id: string };
  guildId: string | null;
  content: string;
  reply(options: MessageReplyOptions): Promise<unknown>;
}

// `owner:page:<page>`, `owner:pick:<page>` (the menu), `owner:leave:<page>:<guild id>`.
export interface OwnerComponent {
  customId: string;
  user: { id: string };
  values?: string[];
  update(options: InteractionUpdateOptions): Promise<unknown>;
}

const button = (customId: string, label: string, style: ButtonStyle): ButtonBuilder => new ButtonBuilder().setCustomId(customId).setLabel(label).setStyle(style);

function serverList(guilds: readonly OwnedGuild[], requestedPage: number, notice = ""): View {
  // Discord sends no name for a server during an outage.
  const sorted = guilds.filter((guild) => guild.available).sort((a, b) => a.name.localeCompare(b.name));
  const page = paginate(sorted, requestedPage, PAGE_SIZE);
  const lines = page.items.map((guild) => `**${escapeTruncated(guild.name, 60)}** • ${guild.memberCount} members • \`${guild.id}\``);
  const embed = new EmbedBuilder()
    .setColor(COLOR)
    .setTitle(`Servers (${page.totalItems})`)
    .setDescription([notice, lines.join("\n") || "The bot is not in any server."].filter(Boolean).join("\n\n"))
    .setFooter({ text: `Page ${page.currentPage}/${page.totalPages}` });
  if (page.items.length === 0) return { embeds: [embed], components: [] };

  const menu = new StringSelectMenuBuilder()
    .setCustomId(`${PREFIX}pick:${page.currentPage}`)
    .setPlaceholder("Choose a server to leave...")
    .addOptions(page.items.map((guild) => ({ label: truncateText(guild.name, 100), description: `${guild.memberCount} members • ${guild.id}`, value: guild.id })));
  const pages = new ActionRowBuilder<ButtonBuilder>().addComponents(
    button(`${PREFIX}page:${page.currentPage - 1}`, "Previous", ButtonStyle.Secondary).setDisabled(!page.hasPrevious),
    button(`${PREFIX}page:${page.currentPage + 1}`, "Next", ButtonStyle.Secondary).setDisabled(!page.hasNext),
  );
  const menuRow = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu);
  return { embeds: [embed], components: page.totalPages > 1 ? [menuRow, pages] : [menuRow] };
}

function confirmation(guild: OwnedGuild, page: number): View {
  const embed = new EmbedBuilder()
    .setColor(COLOR)
    .setTitle("Leave this server?")
    .setDescription(`**${escapeText(guild.name)}** • ${guild.memberCount} members • \`${guild.id}\`\n\nThe bot's history and 24/7 setting for it are deleted.`);
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    button(`${PREFIX}leave:${page}:${guild.id}`, "Leave server", ButtonStyle.Danger),
    button(`${PREFIX}page:${page}`, "Cancel", ButtonStyle.Secondary),
  );
  return { embeds: [embed], components: [row] };
}

async function leaveServer(guild: OwnedGuild, guilds: Guilds, page: number): Promise<View> {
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

export async function handleOwnerMessage(message: OwnerMessage, guilds: Guilds): Promise<void> {
  if (message.author.id !== OWNER_ID || message.guildId !== null) return;
  if (message.content.trim().toLowerCase() !== TRIGGER) return;
  await message.reply(serverList([...guilds.values()], 1));
}

export const isOwnerComponent = (customId: string): boolean => customId.startsWith(PREFIX);

export async function handleOwnerComponent(interaction: OwnerComponent, guilds: Guilds): Promise<void> {
  if (interaction.user.id !== OWNER_ID) return;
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
