// The player message buttons (player:<action>) and its menu, whose values are the same actions. Rules live in player/actions.ts.
import type { Player } from "lavalink-client";
import { type PlaybackContext, type PlayerAction, resultText } from "../commands/playbackContext.ts";
import { replaySong } from "../commands/queueEdit.ts";
import { seekBy } from "../commands/seek.ts";
import { decidesAlone, replyBack, replySkip, replyStop, type VoteView } from "../commands/voteSkip.ts";
import { replyEphemeral, requirePlayer, requireSameVoice } from "../discord/guards.ts";
import { renewMenu } from "../discord/playerCard.ts";
import { clear, cycleLoop, setVolume, shuffle, toggleAutoplay, togglePause } from "../player/actions.ts";
import { currentPosition } from "../player/progress.ts";
import type { ComponentHandler } from "./index.ts";
import { replyQueue } from "./queue.ts";

export interface PlayerButtonView extends VoteView {
  customId: string;
  // Only the menu has values.
  values?: readonly string[];
}

type Press = (interaction: PlayerButtonView, player: Player, ctx: PlaybackContext) => Promise<unknown>;

const answer =
  (action: PlayerAction): Press =>
  async (interaction, player, ctx) =>
    replyEphemeral(interaction, resultText(ctx.t, await action(player, ctx)));

const VOLUME_STEP = 10;
const SEEK_STEP_MS = 10_000;

const changeVolume =
  (step: number): PlayerAction =>
  (player, ctx) =>
    setVolume(player, ctx, player.volume + step);

// Past the end the next song starts, so there it is a skip.
const replyForward: Press = (interaction, player, ctx) => {
  const info = player.queue.current?.info;
  const endsSong = !!info && !info.isStream && currentPosition(player) + SEEK_STEP_MS >= info.duration;
  if (endsSong && !decidesAlone(interaction, player)) return replySkip(interaction, player, ctx);
  return answer(seekBy(SEEK_STEP_MS))(interaction, player, ctx);
};

const BUTTONS = new Map<string, Press>([
  ["back", replyBack],
  ["playpause", answer(togglePause)],
  ["skip", replySkip],
  ["stop", replyStop],
  ["shuffle", answer(shuffle)],
  ["clear", answer(clear)],
  ["loop", answer(cycleLoop)],
  ["queue", replyQueue],
  // Only on the music channel panel.
  ["replay", answer(replaySong)],
  ["autoplay", answer(toggleAutoplay)],
  ["volumedown", answer(changeVolume(-VOLUME_STEP))],
  ["volumeup", answer(changeVolume(VOLUME_STEP))],
  ["rewind", answer(seekBy(-SEEK_STEP_MS))],
  ["forward", replyForward],
]);

export async function handlePlayerButton(interaction: PlayerButtonView, ctx: PlaybackContext): Promise<void> {
  const [, action = ""] = interaction.customId.split(":");
  const isMenu = action === "more";
  const press = BUTTONS.get((isMenu ? interaction.values?.[0] : action) ?? "");
  if (!press) return;
  const player = await requirePlayer(interaction, ctx);
  if (player && isMenu) {
    renewMenu(player);
    ctx.lifecycle.schedulePlayerUpdate(player.guildId, 0);
  }
  if (!player || !(await requireSameVoice(interaction, player, ctx))) return;
  await press(interaction, player, ctx);
}

export const playerComponents: readonly ComponentHandler[] = [{ prefix: "player", handle: handlePlayerButton }];
