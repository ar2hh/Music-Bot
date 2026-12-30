// The voice channels that show a status of the bot, so one left behind by a crash can be cleared after the restart.
import type { Database } from "bun:sqlite";

// A type, not an interface: bun:sqlite binds only index-signature objects.
export type ShownStatus = { guildId: string; channelId: string };

export interface VoiceStatusStore {
  add(entry: ShownStatus): void;
  has(channelId: string): boolean;
  list(): ShownStatus[];
  remove(channelId: string): void;
  removeGuild(guildId: string): void;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS voice_statuses (
  channel_id TEXT PRIMARY KEY,
  guild_id TEXT NOT NULL
);
`;

export function openVoiceStatuses(db: Database): VoiceStatusStore {
  db.run(SCHEMA);
  const insert = db.query<void, [ShownStatus]>("INSERT OR REPLACE INTO voice_statuses (channel_id, guild_id) VALUES ($channelId, $guildId)");
  const select = db.query<ShownStatus, [{ channelId: string }]>("SELECT guild_id AS guildId, channel_id AS channelId FROM voice_statuses WHERE channel_id = $channelId");
  const selectAll = db.query<ShownStatus, []>("SELECT guild_id AS guildId, channel_id AS channelId FROM voice_statuses ORDER BY channel_id");
  const remove = db.query<void, [{ channelId: string }]>("DELETE FROM voice_statuses WHERE channel_id = $channelId");
  const removeGuild = db.query<void, [{ guildId: string }]>("DELETE FROM voice_statuses WHERE guild_id = $guildId");
  return {
    add: (entry) => void insert.run(entry),
    has: (channelId) => select.get({ channelId }) !== null,
    list: () => selectAll.all(),
    remove: (channelId) => void remove.run({ channelId }),
    removeGuild: (guildId) => void removeGuild.run({ guildId }),
  };
}
