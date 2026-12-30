// Edits to single queued songs. Positions count from 1, as /queue shows them. Autoplay does not block these.
import type { Player } from "lavalink-client";
import { type ActionContext, type ActionResult, seek } from "./actions.ts";

const REFRESH_DELAY_MS = 100;

type Refusal = Extract<ActionResult, { ok: false }>;

function positionRefusal(player: Player, positions: readonly number[]): Refusal | undefined {
  const { length } = player.queue.tracks;
  if (length === 0) return { ok: false, key: "QUEUE_EMPTY" };
  const valid = positions.every((position) => Number.isInteger(position) && position >= 1 && position <= length);
  return valid ? undefined : { ok: false, key: "QUEUE_POSITION_INVALID", args: [length] };
}

export async function removeTrack(player: Player, ctx: ActionContext, position: number): Promise<ActionResult> {
  const refusal = positionRefusal(player, [position]);
  if (refusal) return refusal;
  const title = player.queue.tracks[position - 1]?.info.title;
  await player.queue.splice(position - 1, 1);
  ctx.lifecycle.schedulePlayerUpdate(player.guildId, REFRESH_DELAY_MS);
  return { ok: true, key: "SONG_REMOVED", args: [title || null] };
}

export async function moveTrack(player: Player, ctx: ActionContext, { from, to }: { from: number; to: number }): Promise<ActionResult> {
  const refusal = positionRefusal(player, [from, to]);
  if (refusal) return refusal;
  const tracks = [...player.queue.tracks];
  const moved = tracks.splice(from - 1, 1);
  tracks.splice(to - 1, 0, ...moved);
  // One splice: a song that ends meanwhile never finds the moved one missing.
  await player.queue.splice(0, tracks.length, tracks);
  ctx.lifecycle.schedulePlayerUpdate(player.guildId, REFRESH_DELAY_MS);
  return { ok: true, key: "SONG_MOVED", args: [moved[0]?.info.title || null, to] };
}

export async function replay(player: Player, ctx: ActionContext): Promise<ActionResult> {
  const result = await seek(player, ctx, 0);
  return result.ok ? { ok: true, key: "REPLAYED" } : result;
}
