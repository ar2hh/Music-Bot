// The music channel of each server: where its panel lives and what its idle picture is.
import type { Database } from "bun:sqlite";

// A type, not an interface: bun:sqlite binds only index-signature objects.
export type MusicChannel = {
  guildId: string;
  channelId: string;
  // Null until the panel is posted, and after someone deletes it.
  messageId: string | null;
  bannerUrl: string | null;
};

export interface MusicChannelStore {
  get(guildId: string): MusicChannel | undefined;
  list(): MusicChannel[];
  set(entry: MusicChannel): void;
  // False when that channel is no longer the server's music channel.
  setMessage(guildId: string, channelId: string, messageId: string | null): boolean;
  remove(guildId: string): void;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS music_channels (
  guild_id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL,
  message_id TEXT,
  banner_url TEXT
);
`;

const COLUMNS = "guild_id AS guildId, channel_id AS channelId, message_id AS messageId, banner_url AS bannerUrl";

export function openMusicChannels(db: Database): MusicChannelStore {
  db.run(SCHEMA);
  const select = db.query<MusicChannel, [{ guildId: string }]>(`SELECT ${COLUMNS} FROM music_channels WHERE guild_id = $guildId`);
  const selectAll = db.query<MusicChannel, []>(`SELECT ${COLUMNS} FROM music_channels ORDER BY guild_id`);
  const upsert = db.query<void, [MusicChannel]>(
    `INSERT OR REPLACE INTO music_channels (guild_id, channel_id, message_id, banner_url) VALUES ($guildId, $channelId, $messageId, $bannerUrl)`,
  );
  const updateMessage = db.query<void, [Omit<MusicChannel, "bannerUrl">]>(
    "UPDATE music_channels SET message_id = $messageId WHERE guild_id = $guildId AND channel_id = $channelId",
  );
  const remove = db.query<void, [{ guildId: string }]>("DELETE FROM music_channels WHERE guild_id = $guildId");
  return {
    get: (guildId) => select.get({ guildId }) ?? undefined,
    list: () => selectAll.all(),
    set: (entry) => void upsert.run(entry),
    setMessage: (guildId, channelId, messageId) => updateMessage.run({ guildId, channelId, messageId }).changes > 0,
    remove: (guildId) => void remove.run({ guildId }),
  };
}
