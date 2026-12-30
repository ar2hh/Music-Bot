// Keeps the music channels whole: a deleted panel is posted again, a deleted channel turns the feature off, and what was
// typed while the bot was away is cleaned up.
import { defineEvent } from "./define.ts";

export const messageDelete = defineEvent({
  name: "messageDelete",
  execute(ctx, message) {
    if (message.guildId) ctx.panels.messagesDeleted(message.guildId, [message.id]);
  },
});

export const messageDeleteBulk = defineEvent({
  name: "messageDeleteBulk",
  execute(ctx, messages, channel) {
    ctx.panels.messagesDeleted(channel.guildId, [...messages.keys()]);
  },
});

export const channelDelete = defineEvent({
  name: "channelDelete",
  execute(ctx, channel) {
    if (!channel.isDMBased()) ctx.panels.channelDeleted(channel.guildId, channel.id);
  },
});

// On every new session: the start, and a connection Discord could not resume, whose events are lost.
export const shardReady = defineEvent({
  name: "shardReady",
  execute: (ctx) => ctx.panels.catchUp(),
});
