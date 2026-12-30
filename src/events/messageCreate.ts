import { handleOwnerMessage } from "../discord/owner.ts";
import { defineEvent } from "./define.ts";

// Only direct messages arrive: the bot has no intent for server messages.
export const messageCreate = defineEvent({
  name: "messageCreate",
  execute: (ctx, message) => handleOwnerMessage(message, ctx.client.guilds.cache),
});
