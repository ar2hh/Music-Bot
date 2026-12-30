// /help: every command in one private card, grouped by what it is for.
import { SlashCommandBuilder } from "discord.js";
import type { Translate } from "../discord/text.ts";
import { addWithPicture, card, type CardMessage, cardMessage, COLORS, divider, line, privately } from "../discord/theme.ts";
import type { Command } from "./index.ts";

const GROUPS = ["HELP_PLAY", "HELP_QUEUE", "HELP_SOUND", "HELP_SERVER"] as const;

export function buildHelpCard(t: Translate, bot: { name: string; avatarUrl: string }): CardMessage {
  const container = card(COLORS.brand);
  addWithPicture(container, `### ${t("HELP_TITLE", bot.name)}\n${t("HELP_INTRO")}`, bot.avatarUrl);
  for (const group of GROUPS) container.addSeparatorComponents(divider()).addTextDisplayComponents(line(t(group)));
  return cardMessage(container);
}

export const helpCommand: Command = {
  data: new SlashCommandBuilder().setName("help").setDescription("Shows what the bot can do."),
  async execute(interaction, { t }) {
    const { user } = interaction.client;
    await interaction.reply(privately(buildHelpCard(t, { name: user.username, avatarUrl: user.displayAvatarURL() })));
  },
};
