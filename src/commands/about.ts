import { platform } from "node:os";
import { InteractionContextType, MessageFlags, SlashCommandBuilder } from "discord.js";
import pkg from "../../package.json";
import type { Translate } from "../discord/text.ts";
import { type CardMessage, pageCard } from "../discord/theme.ts";
import type { Command } from "./index.ts";

export function formatUptime(ms: number): string {
  const totalSeconds = Math.floor(ms / 1000);
  const units: [number, string][] = [
    [Math.floor(totalSeconds / 86400), "d"],
    [Math.floor((totalSeconds % 86400) / 3600), "h"],
    [Math.floor((totalSeconds % 3600) / 60), "m"],
  ];
  const shown = units.filter(([value]) => value > 0).map(([value, unit]) => `${value}${unit}`);
  return [...shown, `${totalSeconds % 60}s`].join(" ");
}

export interface AboutStats {
  botName: string;
  version: string;
  servers: number;
  activePlayers: number;
  // -1 until the first heartbeat is acknowledged.
  pingMs: number;
  uptimeMs: number;
  runtime: string;
  platform: string;
  avatarUrl: string;
}

export function buildAboutCard(stats: AboutStats, t: Translate): CardMessage {
  const ping = stats.pingMs === -1 ? "Pinging..." : `${Math.round(stats.pingMs)}ms`;
  const facts = [
    ["Version", `v${stats.version}`],
    ["Servers", stats.servers],
    ["Active Players", stats.activePlayers],
    ["API", ping],
    ["Uptime", formatUptime(stats.uptimeMs)],
    ["Bun", `v${stats.runtime}`],
    ["Platform", stats.platform],
  ];
  const body = `${t("ABOUT_DESCRIPTION", stats.botName)}\n\n${facts.map(([name, value]) => `**${name}:** \`${value}\``).join("\n")}`;
  return pageCard({ title: t("ABOUT_TITLE", stats.botName), body, pictureUrl: stats.avatarUrl });
}

export const aboutCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("about")
    .setDescription("Displays detailed information about the bot.")
    .setContexts(InteractionContextType.Guild),
  async execute(interaction, ctx) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const { client } = interaction;
    const stats: AboutStats = {
      botName: client.user.username,
      version: pkg.version,
      servers: client.guilds.cache.size,
      activePlayers: ctx.state.activeCount,
      pingMs: client.ws.ping,
      uptimeMs: client.uptime,
      runtime: Bun.version,
      platform: platform(),
      avatarUrl: client.user.displayAvatarURL(),
    };
    await interaction.editReply(buildAboutCard(stats, ctx.t));
  },
};
