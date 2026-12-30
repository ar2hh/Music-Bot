// The paginated queue message (/queue and the player's queue button), its page buttons and its track picker.
import { ActionRowBuilder, type InteractionReplyOptions, type InteractionUpdateOptions, type StringSelectMenuBuilder } from "discord.js";
import type { Player } from "lavalink-client";
import { type PlaybackContext, type PlaybackView, resultText } from "../commands/playbackContext.ts";
import { refuseWithoutVote, type VoteView } from "../commands/voteSkip.ts";
import { replyEphemeral, requirePlayer, requireSameVoice } from "../discord/guards.ts";
import { escapeTruncated, type Translate } from "../discord/text.ts";
import { type CardMessage, notice, pageCard, pageRow, privately } from "../discord/theme.ts";
import { createTrackSelectMenu } from "../discord/trackSelectMenu.ts";
import { type ActionResult, jumpTo, type Page, queuePage } from "../player/actions.ts";
import type { ComponentHandler } from "./index.ts";

const TITLE_LENGTH = 45;
const ARTIST_LENGTH = 20;
const PAGE_ACTIONS = new Set(["first", "prev", "next", "last"]);

interface QueueItem {
  info: { title: string; author?: string };
}

function trackLine(track: QueueItem, position: number): string {
  const title = escapeTruncated(track.info.title, TITLE_LENGTH);
  return `${position}. **${title}** — ${escapeTruncated(track.info.author ?? "", ARTIST_LENGTH)}`;
}

// A refusal (empty queue) replaces the whole card. The buttons follow the page actually shown, so a stale page number never
// points past the end.
export function queueMessage(result: ActionResult<{ page: Page<QueueItem> }>, t: Translate): CardMessage {
  if (!result.ok) return notice(resultText(t, result));
  const { page } = result;
  const picker = createTrackSelectMenu(page.items, {
    customId: "queue:select",
    placeholder: t("QUEUE_SELECT_PLACEHOLDER"),
    startIndex: page.startIndex,
    valueFormatter: (index) => `${index}:${page.currentPage}`,
  });
  const pickerRow = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(picker);
  return pageCard({
    title: resultText(t, result),
    body: page.items.map((track, index) => trackLine(track, page.startIndex + index + 1)).join("\n"),
    footer: t("QUEUE_PAGE_FOOTER", page.currentPage, page.totalPages),
    rows: page.totalPages > 1 ? [pickerRow, pageRow("queue", page.currentPage, page.totalPages)] : [pickerRow],
  });
}

export function replyQueue(interaction: PlaybackView, player: Player, ctx: PlaybackContext): Promise<unknown> {
  return interaction.reply(privately(queueMessage(queuePage(player, 1), ctx.t)));
}

export interface QueueComponentView extends VoteView {
  customId: string;
  values?: readonly string[];
  reply(options: InteractionReplyOptions): Promise<unknown>;
  update(options: InteractionUpdateOptions): Promise<unknown>;
}

async function showPage(interaction: QueueComponentView, ctx: PlaybackContext, page: number): Promise<void> {
  const player = await requirePlayer(interaction, ctx);
  if (!player || Number.isNaN(page)) return;
  await interaction.update(queueMessage(queuePage(player, page), ctx.t));
}

// The picker value is `index:page`; only the index matters.
const pickedIndex = (interaction: QueueComponentView): number => Number.parseInt(interaction.values?.[0]?.split(":")[0] ?? "", 10);

async function jump(interaction: QueueComponentView, ctx: PlaybackContext): Promise<void> {
  const player = await requirePlayer(interaction, ctx);
  if (!player || !(await requireSameVoice(interaction, player, ctx))) return;
  const index = pickedIndex(interaction);
  if (Number.isNaN(index) || (await refuseWithoutVote(interaction, player, ctx))) return;
  const result = await jumpTo(player, ctx, index);
  if (!result.ok && result.key !== "QUEUE_EMPTY") {
    await replyEphemeral(interaction, resultText(ctx.t, result));
    return;
  }
  await interaction.update(queueMessage(queuePage(player, 1), ctx.t));
  if (result.ok) await interaction.followUp(privately(notice(resultText(ctx.t, result))));
}

export function handleQueueComponent(interaction: QueueComponentView, ctx: PlaybackContext): Promise<void> {
  const [, action = "", page = ""] = interaction.customId.split(":");
  if (action === "select") return jump(interaction, ctx);
  if (PAGE_ACTIONS.has(action)) return showPage(interaction, ctx, Number.parseInt(page, 10));
  return Promise.resolve();
}

export const queueComponents: readonly ComponentHandler[] = [{ prefix: "queue", handle: handleQueueComponent }];
