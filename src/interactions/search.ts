// The /search results message: its view and its buttons and track picker.
import { ActionRowBuilder, type StringSelectMenuBuilder } from "discord.js";
import type { Track } from "lavalink-client";
import { createGuildPlayer, type PlayerContext, showPlayer } from "../discord/guildPlayer.ts";
import { type Repliable, replyEphemeral } from "../discord/guards.ts";
import { type SearchSession, searchPage, searchSessions } from "../discord/searchSessions.ts";
import { escapeTruncated, formatDuration, siteLink, type Translate } from "../discord/text.ts";
import { buttonRow, type CardMessage, type CardRow, iconButton, notice, pageCard } from "../discord/theme.ts";
import { createTrackSelectMenu } from "../discord/trackSelectMenu.ts";
import { logger } from "../logger.ts";
import { type ActionContext, enqueue, type Page, stop } from "../player/actions.ts";
import type { ComponentHandler } from "./index.ts";

const TITLE_LIMIT = 100;
const AUTHOR_LIMIT = 60;

function resultLine(track: Track, position: number, t: Translate): string {
  const { title, author, uri, duration, sourceName } = track.info;
  const details = [escapeTruncated(author || "Unknown", AUTHOR_LIMIT), formatDuration(duration || 0), siteLink(sourceName, uri)].filter(Boolean);
  return `**${position}. ${escapeTruncated(title || t("UNKNOWN_TITLE"), TITLE_LIMIT)}**\n-# ${details.join(" • ")}`;
}

function resultRows(t: Translate, page: Page<Track>, sessionId: string): CardRow[] {
  const select = createTrackSelectMenu(page.items, {
    customId: `search:select:${sessionId}`,
    placeholder: t("SEARCH_SELECT_PLACEHOLDER"),
    startIndex: page.startIndex,
  });
  const nav = [
    ...(page.hasPrevious ? [iconButton(`search:prev:${sessionId}`, "previous")] : []),
    ...(page.hasNext ? [iconButton(`search:next:${sessionId}`, "next")] : []),
    iconButton(`search:cancel:${sessionId}`, "cancel").setLabel(t("SEARCH_CANCEL")),
  ];
  return [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select), buttonRow(...nav)];
}

export function searchView(t: Translate, session: SearchSession, page: Page<Track>): CardMessage {
  return pageCard({
    title: t("SEARCH_RESULTS_TITLE"),
    body: `${t("SEARCH_QUERY", session.query)}\n\n${page.items.map((track, index) => resultLine(track, page.startIndex + index + 1, t)).join("\n")}`,
    footer: t("SEARCH_PAGINATION_FOOTER", page.currentPage, page.totalPages, page.totalItems),
    rows: resultRows(t, page, session.id),
  });
}

// A cached-guild button or string select menu, reduced to what the search flow reads.
export interface SearchComponentView extends Repliable {
  customId: string;
  user: { id: string };
  member: { voice: { channelId: string | null } };
  // Select menus only.
  values?: readonly string[];
  update(options: CardMessage): Promise<unknown>;
  deferUpdate(): Promise<unknown>;
  editReply(options: CardMessage): Promise<unknown>;
}

export type SearchContext = PlayerContext & ActionContext;

type SearchAction = (interaction: SearchComponentView, ctx: SearchContext, session: SearchSession) => Promise<void>;

function turnPage(delta: number): SearchAction {
  return async (interaction, ctx, session) => {
    await interaction.editReply(searchView(ctx.t, session, searchPage(session, delta)));
  };
}

// As in 2.x, a new player joins the channel /search ran in; the user only has to be in some voice channel.
const select: SearchAction = async (interaction, ctx, session) => {
  const track = session.tracks[Number.parseInt(interaction.values?.[0] ?? "", 10)];
  if (!track) return;
  if (!interaction.member.voice.channelId) {
    await replyEphemeral(interaction, ctx.t("NOT_IN_VOICE"));
    return;
  }
  const player = ctx.lavalink.manager.getPlayer(session.guildId) ?? createGuildPlayer(ctx, session);
  if (!player.connected) await player.connect();
  await enqueue(player, track, { requester: interaction.user });
  await showPlayer(ctx, player, session.textChannelId);
  searchSessions.delete(session.id);
  await interaction.editReply(notice(ctx.t("SEARCH_TRACK_ADDED", track.info.title || null)));
};

// A player /search created only to search is dropped; one that is in use stays.
const cancel: SearchAction = async (interaction, ctx, session) => {
  const player = ctx.lavalink.manager.getPlayer(session.guildId);
  if (player && !player.connected && !player.playing) await stop(player, ctx);
  searchSessions.delete(session.id);
  await interaction.editReply(notice(ctx.t("SEARCH_CANCELLED")));
};

const ACTIONS: Partial<Record<string, SearchAction>> = { prev: turnPage(-1), next: turnPage(1), select, cancel };

async function runSearchComponent(interaction: SearchComponentView, ctx: SearchContext): Promise<void> {
  const [, action = "", sessionId = ""] = interaction.customId.split(":");
  const session = searchSessions.get(sessionId);
  if (!session) {
    await interaction.update(notice(ctx.t("SEARCH_SESSION_EXPIRED")));
    return;
  }
  if (session.userId !== interaction.user.id) {
    await replyEphemeral(interaction, ctx.t("SEARCH_NOT_YOUR_SESSION"));
    return;
  }
  if (!ctx.lavalink.isAvailable()) {
    await replyEphemeral(interaction, ctx.t("LAVALINK_UNAVAILABLE"));
    return;
  }
  await interaction.deferUpdate();
  await ACTIONS[action]?.(interaction, ctx, session);
}

export async function handleSearchComponent(interaction: SearchComponentView, ctx: SearchContext): Promise<void> {
  try {
    await runSearchComponent(interaction, ctx);
  } catch (error) {
    logger.error("Error handling search navigation:", error);
    await replyEphemeral(interaction, ctx.t("SEARCH_INTERACTION_ERROR")).catch(() => {});
  }
}

export const searchComponents: readonly ComponentHandler[] = [
  {
    prefix: "search",
    handle: async (interaction, ctx) => {
      if (interaction.inCachedGuild()) await handleSearchComponent(interaction, ctx);
    },
  },
];
