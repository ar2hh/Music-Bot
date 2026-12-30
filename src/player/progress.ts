// The progress line of the player messages, and the clock that moves it.
import type { LavalinkManager, Player } from "lavalink-client";
import { formatDuration } from "../discord/text.ts";

export const PROGRESS_INTERVAL_MS = 30_000;
const SEGMENTS = 16;

export type ProgressView = Pick<Player, "position" | "lastPosition" | "paused">;

// The library's clock runs on between two reports of a paused player.
export const currentPosition = (player: ProgressView): number => (player.paused ? player.lastPosition : player.position);

export function progressLine(player: ProgressView, info: { duration: number; isStream: boolean }): string {
  if (info.isStream || !(info.duration > 0)) return "🔴 LIVE";
  const position = Math.min(Math.max(currentPosition(player), 0), info.duration);
  const done = Math.round((position / info.duration) * SEGMENTS);
  return `${formatDuration(position)} ${"━".repeat(done)}🔘${"─".repeat(SEGMENTS - done)} ${formatDuration(info.duration)}`;
}

// The library keeps the last song's position until Lavalink reports the new one, up to 5 seconds later.
export function restartClock(player: Player): void {
  player.lastPosition = 0;
  player.lastPositionChange = Date.now();
}

export interface ProgressDeps {
  // Nobody would see the line move.
  isAlone(guildId: string): boolean;
  update(guildId: string): Promise<void>;
}

const moves = (player: Player): boolean => player.playing && !player.paused && !!player.queue.current && !player.queue.current.info.isStream;

// Returns how to stop it. `update` handles its own errors.
export function startProgressUpdates(manager: Pick<LavalinkManager, "players">, deps: ProgressDeps, intervalMs = PROGRESS_INTERVAL_MS): () => void {
  const timer = setInterval(() => {
    for (const player of manager.players.values()) if (moves(player) && !deps.isAlone(player.guildId)) void deps.update(player.guildId);
  }, intervalMs);
  return () => clearInterval(timer);
}
