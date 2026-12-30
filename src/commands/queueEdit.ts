// /remove, /move and /replay. Rules live in player/queueEdit.ts.
import { SlashCommandBuilder } from "discord.js";
import { replyEphemeral } from "../discord/guards.ts";
import { moveTrack, removeTrack, replay } from "../player/queueEdit.ts";
import type { Command } from "./index.ts";
import { type ListenerView, type PlaybackContext, type PlayerAction, requireListener, resultText } from "./playbackContext.ts";
import { forgetVotes } from "./voteSkip.ts";

interface PositionView extends ListenerView {
  options: { getInteger(name: string, required: true): number };
}

export const removeCommand = {
  data: new SlashCommandBuilder()
    .setName("remove")
    .setDescription("Removes one song from the queue.")
    .addIntegerOption((option) => option.setName("position").setDescription("The song's number in /queue").setRequired(true).setMinValue(1)),
  async execute(interaction: PositionView, ctx: PlaybackContext): Promise<void> {
    const player = await requireListener(interaction, ctx, { requireQueue: true });
    if (!player) return;
    await replyEphemeral(interaction, resultText(ctx.t, await removeTrack(player, ctx, interaction.options.getInteger("position", true))));
  },
} satisfies Command;

export const moveCommand = {
  data: new SlashCommandBuilder()
    .setName("move")
    .setDescription("Moves a song to another place in the queue.")
    .addIntegerOption((option) => option.setName("from").setDescription("The song's number in /queue").setRequired(true).setMinValue(1))
    .addIntegerOption((option) => option.setName("to").setDescription("Its new number; 1 plays next").setRequired(true).setMinValue(1)),
  async execute(interaction: PositionView, ctx: PlaybackContext): Promise<void> {
    const player = await requireListener(interaction, ctx, { requireQueue: true });
    if (!player) return;
    const places = { from: interaction.options.getInteger("from", true), to: interaction.options.getInteger("to", true) };
    await replyEphemeral(interaction, resultText(ctx.t, await moveTrack(player, ctx, places)));
  },
} satisfies Command;

// A new play of the song, which Lavalink does not announce as one: old skip votes go.
export const replaySong: PlayerAction = async (player, ctx) => {
  const result = await replay(player, ctx);
  if (result.ok) forgetVotes(player);
  return result;
};

export const replayCommand = {
  data: new SlashCommandBuilder().setName("replay").setDescription("Plays the current song again from the start."),
  async execute(interaction: ListenerView, ctx: PlaybackContext): Promise<void> {
    const player = await requireListener(interaction, ctx);
    if (player) await replyEphemeral(interaction, resultText(ctx.t, await replaySong(player, ctx)));
  },
} satisfies Command;

export const queueEditCommands: readonly Command[] = [removeCommand, moveCommand, replayCommand];
