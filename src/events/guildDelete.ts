import type { MusicPanels } from "../discord/musicPanel.ts";
import { alertOwner } from "../discord/owner.ts";
import { type TeardownContext, teardownGuild } from "../discord/teardown.ts";
import type { HistoryStore } from "../history/store.ts";
import type { GuildSettingsStore } from "../settings/store.ts";
import { defineEvent } from "./define.ts";
import { clearEmptyChannelTimer } from "./voiceStateUpdate.ts";

export function leaveGuild(
  ctx: TeardownContext & { settings: Pick<GuildSettingsStore, "remove">; history: Pick<HistoryStore, "remove">; panels: Pick<MusicPanels, "forget"> },
  guildId: string,
): void {
  teardownGuild(ctx, guildId);
  clearEmptyChannelTimer(guildId);
  ctx.settings.remove(guildId);
  ctx.history.remove(guildId);
  ctx.panels.forget(guildId);
}

export const guildDelete = defineEvent({
  name: "guildDelete",
  execute(ctx, guild) {
    leaveGuild(ctx, guild.id);
    void alertOwner({ ownerId: ctx.config.ownerId, users: guild.client.users }, "removed", guild, guild.client.guilds.cache.size);
  },
});
