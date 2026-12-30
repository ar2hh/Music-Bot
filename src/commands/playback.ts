// Playback control slash commands. Rules live in player/actions.ts; these only check, run and reply.
import { MessageFlags, SlashCommandBuilder } from "discord.js";
import { replyEphemeral, requirePlayer } from "../discord/guards.ts";
import { buildPlayerCard } from "../discord/playerCard.ts";
import { replyQueue } from "../interactions/queue.ts";
import {
  clear,
  cycleLoop,
  nowPlaying,
  setVolume,
  shuffle,
  toggleAutoplay,
  togglePause,
} from "../player/actions.ts";
import type { Command } from "./index.ts";
import { type ListenerView, type PlaybackContext, type PlaybackView, type PlayerAction, requireListener, resultText } from "./playbackContext.ts";
import { replyBack, replySkip, replyStop, type VoteView } from "./voteSkip.ts";

interface VolumeView extends ListenerView {
  options: { getInteger(name: string, required: true): number };
}

interface PlaybackCommand<I extends PlaybackView = PlaybackView> {
  data: Command["data"];
  execute(interaction: I, ctx: PlaybackContext): Promise<void>;
}

function actionCommand(name: string, description: string, action: PlayerAction, requireQueue = false): PlaybackCommand<ListenerView> {
  return {
    data: new SlashCommandBuilder().setName(name).setDescription(description),
    async execute(interaction, ctx) {
      const player = await requireListener(interaction, ctx, { requireQueue });
      if (!player) return;
      await replyEphemeral(interaction, resultText(ctx.t, await action(player, ctx)));
    },
  };
}

const volume: PlaybackCommand<VolumeView> = {
  data: new SlashCommandBuilder()
    .setName("volume")
    .setDescription("Adjusts the playback volume.")
    .addIntegerOption((option) =>
      option.setName("level").setDescription("Volume level (1-100)").setRequired(true).setMinValue(1).setMaxValue(100),
    ),
  async execute(interaction, ctx) {
    const player = await requireListener(interaction, ctx);
    if (!player) return;
    const result = await setVolume(player, ctx, interaction.options.getInteger("level", true));
    await replyEphemeral(interaction, resultText(ctx.t, result));
  },
};

function votedCommand(name: string, description: string, reply: typeof replySkip): PlaybackCommand<VoteView> {
  return {
    data: new SlashCommandBuilder().setName(name).setDescription(description),
    async execute(interaction, ctx) {
      const player = await requireListener(interaction, ctx);
      if (player) await reply(interaction, player, ctx);
    },
  };
}

const queue: PlaybackCommand = {
  data: new SlashCommandBuilder().setName("queue").setDescription("Displays the song queue."),
  async execute(interaction, ctx) {
    const player = await requirePlayer(interaction, ctx, { requireQueue: true });
    if (player) await replyQueue(interaction, player, ctx);
  },
};

const nowplaying: PlaybackCommand = {
  data: new SlashCommandBuilder().setName("nowplaying").setDescription("Shows information about the currently playing song."),
  async execute(interaction, ctx) {
    const player = await requirePlayer(interaction, ctx);
    if (!player) return;
    const result = nowPlaying(player, ctx);
    if (!result.ok) {
      await replyEphemeral(interaction, resultText(ctx.t, result));
      return;
    }
    const { track, autoplay } = result.snapshot;
    const message = buildPlayerCard(player, track, { t: ctx.t, autoplay }, { controls: false });
    await interaction.reply({ ...message, flags: [MessageFlags.IsComponentsV2, MessageFlags.Ephemeral] });
  },
};

export const playback = {
  pause: actionCommand("pause", "Pauses or resumes playback.", togglePause),
  skip: votedCommand("skip", "Skips the current song.", replySkip),
  back: votedCommand("back", "Goes back to the previous song.", replyBack),
  stop: votedCommand("stop", "Stops playback and clears the queue.", replyStop),
  shuffle: actionCommand("shuffle", "Shuffles the queue.", shuffle, true),
  loop: actionCommand("loop", "Toggle loop mode for the current track or queue.", cycleLoop),
  volume,
  clear: actionCommand("clear", "Clears the queue.", clear, true),
  autoplay: actionCommand("autoplay", "Toggle autoplay mode to automatically play related songs.", toggleAutoplay),
  queue,
  nowplaying,
};

export const playbackCommands: readonly Command[] = Object.values(playback);
