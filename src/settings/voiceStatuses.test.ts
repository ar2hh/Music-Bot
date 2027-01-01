import { expect, test } from "bun:test";
import { openDatabase } from "../db.ts";
import { openVoiceStatuses } from "./voiceStatuses.ts";

test("takes over the first version of its table, which kept no text", () => {
  const db = openDatabase(":memory:");
  db.run("CREATE TABLE voice_statuses (channel_id TEXT PRIMARY KEY, guild_id TEXT NOT NULL)");
  db.run("INSERT INTO voice_statuses VALUES ('5', '1')");
  const store = openVoiceStatuses(db);
  expect(store.ofGuild("1")).toEqual([{ channelId: "5", status: "", accepted: null }]);
  store.add({ guildId: "1", channelId: "5", status: "🎵 Song" });
  store.accept("5", "🎵 Song");
  // And opens again, as after a restart.
  expect(openVoiceStatuses(db).ofGuild("1")).toEqual([{ channelId: "5", status: "🎵 Song", accepted: "🎵 Song" }]);
  db.close();
});
