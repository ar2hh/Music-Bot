// /history: the tracks this guild played, newest first, with page buttons (src/interactions/history.ts).
import { InteractionContextType, SlashCommandBuilder } from "discord.js";
import { escapeTruncated, markdownLink, type Translate, truncateText } from "../discord/text.ts";
import { type CardMessage, notice, pageCard, pageRow, privately } from "../discord/theme.ts";
import { HISTORY_LIMIT, type HistoryStore, type PlayedTrack } from "../history/store.ts";
import type { Command } from "./index.ts";

const PAGE_SIZE = 10;
const TITLE_LENGTH = 60;
const AUTHOR_LENGTH = 30;
// A card holds 4000 characters: this is what the page's lines share.
const LINE_BUDGET = Math.floor(3800 / PAGE_SIZE) - 1;
function requestedBy(entry: PlayedTrack, t: Translate): string | undefined {
  if (entry.autoplay) return t("AUTOPLAY_REQUESTER");
  return entry.requesterId ? `<@${entry.requesterId}>` : undefined;
}

// A link too long for its share of the description falls back to the plain title.
function historyLine(entry: PlayedTrack, position: number, t: Translate): string {
  const rest = [escapeTruncated(entry.author, AUTHOR_LENGTH), requestedBy(entry, t), `<t:${Math.floor(entry.playedAt / 1000)}:R>`]
    .filter(Boolean)
    .join(" · ");
  const linked = `${position}. ${markdownLink(truncateText(entry.title, TITLE_LENGTH), entry.uri)} — ${rest}`;
  if (linked.length <= LINE_BUDGET) return linked;
  return `${position}. ${escapeTruncated(entry.title, TITLE_LENGTH)} — ${rest}`;
}

// The page is clamped to the history as it is now, so a stale button never points past the end.
export function historyMessage(history: Pick<HistoryStore, "list" | "count">, guildId: string, page: number, t: Translate): CardMessage {
  const total = Math.min(history.count(guildId), HISTORY_LIMIT);
  if (total === 0) return notice(t("HISTORY_EMPTY"));
  const totalPages = Math.ceil(total / PAGE_SIZE);
  const current = Math.min(Math.max(1, page), totalPages);
  const offset = (current - 1) * PAGE_SIZE;
  const entries = history.list(guildId, { limit: PAGE_SIZE, offset });
  return pageCard({
    title: t("HISTORY_TITLE"),
    body: entries.map((entry, index) => historyLine(entry, offset + index + 1, t)).join("\n"),
    footer: `${t("QUEUE_PAGE_FOOTER", current, totalPages)} • ${t("HISTORY_FOOTER", total)}`,
    rows: totalPages > 1 ? [pageRow("history", current, totalPages)] : [],
  });
}

export const historyCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("history")
    .setDescription("Shows songs this server played recently.")
    .setContexts(InteractionContextType.Guild),
  async execute(interaction, ctx) {
    if (!interaction.guildId) return;
    await interaction.reply(privately(historyMessage(ctx.history, interaction.guildId, 1, ctx.t)));
  },
};
