// What playback commands and the player/queue components share: their context, interaction view and reply text.
import type { APIInteractionGuildMember, GuildMember, InteractionReplyOptions } from "discord.js";
import type { Player } from "lavalink-client";
import type { BotContext } from "../discord/context.ts";
import { memberVoiceChannelId, type Repliable, replyEphemeral, requirePlayer, sameVoiceRefusal } from "../discord/guards.ts";
import type { Translate } from "../discord/text.ts";
import type { MessageKey } from "../i18n.ts";
import type { Lavalink } from "../lavalink/manager.ts";
import { type ActionContext, type ActionResult, type Args, stop, stopInVoice } from "../player/actions.ts";
import type { GuildSettingsStore } from "../settings/store.ts";

export type PlaybackContext = Pick<BotContext, "t" | "state" | "lifecycle"> & {
  lavalink: Pick<Lavalink, "manager" | "isAvailable">;
  settings: Pick<GuildSettingsStore, "get">;
};

// What these commands and the player/queue components read from an interaction.
export interface PlaybackView extends Repliable {
  guildId: string | null;
  reply(options: InteractionReplyOptions): Promise<unknown>;
}

// Commands that change playback also read the member, whose voice channel must be the bot's.
export interface ListenerView extends PlaybackView {
  member: GuildMember | APIInteractionGuildMember | null;
}

// requirePlayer for those commands: also refuses anyone outside the bot's voice channel, administrators included.
export async function requireListener(interaction: ListenerView, ctx: PlaybackContext, options?: { requireQueue?: boolean }): Promise<Player | undefined> {
  const player = await requirePlayer(interaction, ctx, options);
  if (!player || !sameVoiceRefusal(memberVoiceChannelId(interaction.member), player.voiceChannelId)) return player;
  await replyEphemeral(interaction, ctx.t("ERROR_SAME_VOICE_CHANNEL"));
  return undefined;
}

export type PlayerAction = (player: Player, ctx: ActionContext & Pick<PlaybackContext, "settings">) => Promise<ActionResult>;

// /stop and the stop button: a 24/7 guild keeps the bot in voice.
export const stopPlayback: PlayerAction = (player, ctx) => (ctx.settings.get(player.guildId).alwaysOn ? stopInVoice : stop)(player, ctx);

export function resultText(t: Translate, result: { key: MessageKey; args?: Args }): string {
  return t(result.key, ...(result.args ?? []));
}

