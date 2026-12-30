// /seek: moves the current song to a time typed as 1:30, 90 or 1m30s.
import { SlashCommandBuilder } from "discord.js";
import { replyEphemeral } from "../discord/guards.ts";
import { formatDuration, type Translate } from "../discord/text.ts";
import { seek } from "../player/actions.ts";
import { currentPosition } from "../player/progress.ts";
import type { Command } from "./index.ts";
import { type ListenerView, type PlaybackContext, type PlayerAction, requireListener, resultText } from "./playbackContext.ts";

interface SeekView extends ListenerView {
  options: { getString(name: string, required: true): string };
}

// [hours:]minutes:seconds. Minutes go past 59 only without hours, so 90:00 works.
const CLOCK = /^(?:(\d{1,2}):(?=[0-5]?\d:))?(\d{1,3}):([0-5]\d)$/;
const UNITS = /^(?:(\d{1,2})h)?\s*(?:(\d{1,3})m)?\s*(?:(\d{1,5})s)?$/;
const SECONDS = /^\d{1,5}$/;

// Milliseconds, or undefined for text that is not a time.
export function parsePosition(input: string): number | undefined {
  const text = input.trim().toLowerCase();
  if (text === "") return undefined;
  if (SECONDS.test(text)) return Number(text) * 1000;
  const match = CLOCK.exec(text) ?? UNITS.exec(text);
  if (!match) return undefined;
  const [hours, minutes, seconds] = [match[1], match[2], match[3]].map((part) => Number(part ?? 0)) as [number, number, number];
  return ((hours * 60 + minutes) * 60 + seconds) * 1000;
}

async function seekReply(player: Parameters<typeof seek>[0], ctx: PlaybackContext, input: string): Promise<string> {
  const t: Translate = ctx.t;
  const position = parsePosition(input);
  if (position === undefined) return t("SEEK_INVALID");
  const info = player?.queue.current?.info;
  // The action takes a point past the end as the end, which here would skip the song on a typo.
  if (info && !info.isStream && info.isSeekable && position >= info.duration) return t("SEEK_PAST_END", formatDuration(info.duration));
  const result = await seek(player, ctx, position);
  return result.ok ? t("SEEK_MOVED", formatDuration(position)) : resultText(t, result);
}

// For the rewind and forward buttons. Stops at the start; past the end the song ends, as in any player.
export const seekBy =
  (stepMs: number): PlayerAction =>
  async (player, ctx) => {
    const position = Math.max(0, currentPosition(player) + stepMs);
    const result = await seek(player, ctx, position);
    const end = player.queue.current?.info.duration ?? position;
    return result.ok ? { ok: true, key: "SEEK_MOVED", args: [formatDuration(Math.min(position, end))] } : result;
  };

export const seekCommand = {
  data: new SlashCommandBuilder()
    .setName("seek")
    .setDescription("Moves to a point of the current song.")
    .addStringOption((option) => option.setName("position").setDescription("Where to go, e.g. 1:30, 90 or 1m30s").setRequired(true).setMaxLength(20)),
  async execute(interaction: SeekView, ctx: PlaybackContext): Promise<void> {
    const player = await requireListener(interaction, ctx);
    if (!player) return;
    await replyEphemeral(interaction, await seekReply(player, ctx, interaction.options.getString("position", true)));
  },
} satisfies Command;
