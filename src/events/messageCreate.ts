import { handleMusicMessage } from "../discord/musicRequests.ts";
import { handleOwnerMessage } from "../discord/owner.ts";
import { defineEvent } from "./define.ts";

export const messageCreate = defineEvent({
  name: "messageCreate",
  execute(ctx, message) {
    if (message.inGuild()) return handleMusicMessage(message, ctx);
    return handleOwnerMessage(message, ctx.client.guilds.cache, ctx.config.ownerId);
  },
});
