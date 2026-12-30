// /setup: administrator-only. Makes, changes or turns off the server's music channel.
import { ChannelType, InteractionContextType, MessageFlags, PermissionFlagsBits, SlashCommandBuilder } from "discord.js";
import { requireAdmin } from "../discord/guards.ts";
import type { MusicPanels } from "../discord/musicPanel.ts";
import { safeLinkUrl, type Translate } from "../discord/text.ts";
import { notice } from "../discord/theme.ts";
import type { MusicChannel, MusicChannelStore } from "../settings/musicChannels.ts";
import type { Command } from "./index.ts";

const CHANNEL_NAME = "song-requests";
const NO_BANNER = "none";
const NEEDED = [
  PermissionFlagsBits.ViewChannel,
  PermissionFlagsBits.SendMessages,
  PermissionFlagsBits.EmbedLinks,
  PermissionFlagsBits.ReadMessageHistory,
  PermissionFlagsBits.ManageMessages,
];

export interface SetupRequest {
  guildId: string;
  channelId?: string;
  banner?: string;
  off: boolean;
}

// What /setup needs from the server.
export interface SetupServer {
  hasChannel(channelId: string): boolean;
  // Names of the permissions the bot lacks: in a channel, or in the server to create one.
  missingIn(channelId: string): string[];
  missingToCreate(): string[];
  createChannel(name: string, topic: string): Promise<string>;
}

export interface SetupContext {
  t: Translate;
  musicChannels: MusicChannelStore;
  panels: Pick<MusicPanels, "forget" | "deleteMessage" | "refresh">;
}

// undefined keeps the picture, null goes back to the bot's avatar, false is no link.
function readBanner(text: string | undefined): string | null | undefined | false {
  if (text === undefined) return undefined;
  if (text.trim().toLowerCase() === NO_BANNER) return null;
  return safeLinkUrl(text.trim()) ?? false;
}

async function turnOff(guildId: string, ctx: SetupContext): Promise<string> {
  const current = ctx.musicChannels.get(guildId);
  if (!current) return ctx.t("SETUP_NOT_SET");
  // Forgotten first, so the deleted panel is not posted again.
  ctx.panels.forget(guildId);
  await ctx.panels.deleteMessage(current);
  return ctx.t("SETUP_OFF");
}

// Permission names as Discord shows them: ManageMessages -> Manage Messages.
const missingText = (t: Translate, missing: readonly string[]): string => `${t("SETUP_MISSING_PERMISSIONS")} ${missing.map((name) => name.replace(/(?<=[a-z])(?=[A-Z])/g, " ")).join(", ")}`;

// The channel to use, made when there is none, or why the bot cannot.
async function pickChannel(request: SetupRequest, server: SetupServer, ctx: SetupContext): Promise<{ id: string } | { problem: string }> {
  const current = ctx.musicChannels.get(request.guildId)?.channelId;
  const existing = request.channelId ?? (current && server.hasChannel(current) ? current : undefined);
  const missing = existing ? server.missingIn(existing) : server.missingToCreate();
  if (missing.length > 0) return { problem: missingText(ctx.t, missing) };
  return { id: existing ?? (await server.createChannel(CHANNEL_NAME, ctx.t("MUSIC_TOPIC"))) };
}

// Keeps the posted panel when the channel stays the same.
function save({ guildId, channelId, banner }: { guildId: string; channelId: string; banner: string | null | undefined }, ctx: SetupContext): void {
  const current = ctx.musicChannels.get(guildId);
  const stays = current?.channelId === channelId;
  const bannerUrl = banner === undefined ? (current?.bannerUrl ?? null) : banner;
  ctx.musicChannels.set({ guildId, channelId, messageId: stays ? current.messageId : null, bannerUrl });
}

// Without a player nobody would know why their messages disappear.
async function undo(guildId: string, before: MusicChannel | undefined, ctx: SetupContext): Promise<void> {
  ctx.panels.forget(guildId);
  if (!before) return;
  ctx.musicChannels.set(before);
  await ctx.panels.refresh(guildId);
}

export async function setup(request: SetupRequest, server: SetupServer, ctx: SetupContext): Promise<string> {
  const { guildId } = request;
  if (request.off) return turnOff(guildId, ctx);
  const banner = readBanner(request.banner);
  if (banner === false) return ctx.t("SETUP_BANNER_INVALID");
  const channel = await pickChannel(request, server, ctx);
  if ("problem" in channel) return channel.problem;

  const before = ctx.musicChannels.get(guildId);
  save({ guildId, channelId: channel.id, banner }, ctx);
  if (!(await ctx.panels.refresh(guildId)) || !ctx.musicChannels.get(guildId)?.messageId) {
    await undo(guildId, before, ctx);
    return ctx.t("SETUP_FAILED");
  }
  if (before && before.channelId !== channel.id) await ctx.panels.deleteMessage(before);
  return `${ctx.t("SETUP_DONE")} <#${channel.id}>`;
}

export const setupCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("setup")
    .setDescription("Sets up a music channel with a player, where people type songs (administrators only).")
    .setContexts(InteractionContextType.Guild)
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addChannelOption((option) =>
      option.setName("channel").setDescription("Channel to use; everything typed there is deleted (default: a new one)").addChannelTypes(ChannelType.GuildText),
    )
    .addStringOption((option) => option.setName("banner").setDescription(`Image link for when nothing plays, or "${NO_BANNER}" for the bot's picture`).setMaxLength(2000))
    .addBooleanOption((option) => option.setName("off").setDescription("Turn the music channel off; the channel itself stays")),
  async execute(interaction, ctx) {
    if (!interaction.inCachedGuild() || !(await requireAdmin(interaction, ctx.t))) return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const { guild, options } = interaction;
    const me = guild.members.me ?? (await guild.members.fetchMe());
    const server: SetupServer = {
      hasChannel: (id) => guild.channels.cache.has(id),
      missingIn: (id) => guild.channels.cache.get(id)?.permissionsFor(me).missing(NEEDED) ?? [],
      missingToCreate: () => me.permissions.missing([PermissionFlagsBits.ManageChannels, ...NEEDED]),
      createChannel: async (name, topic) => (await guild.channels.create({ name, topic, type: ChannelType.GuildText })).id,
    };
    const request = {
      guildId: guild.id,
      channelId: options.getChannel("channel")?.id,
      banner: options.getString("banner") ?? undefined,
      off: options.getBoolean("off") ?? false,
    };
    await interaction.editReply(notice(await setup(request, server, ctx)));
  },
};
