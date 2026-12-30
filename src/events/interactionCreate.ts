import { tidyReply } from "../discord/musicRequests.ts";
import { handleOwnerComponent, isOwnerComponent } from "../discord/owner.ts";
import { routeInteraction } from "../discord/router.ts";
import { defineEvent } from "./define.ts";

export const interactionCreate = defineEvent({
  name: "interactionCreate",
  async execute(ctx, interaction) {
    if ((interaction.isButton() || interaction.isStringSelectMenu()) && isOwnerComponent(interaction.customId)) {
      await handleOwnerComponent(interaction, ctx.client.guilds.cache, ctx.config.ownerId);
      return;
    }
    await routeInteraction(interaction, ctx);
    if (interaction.isRepliable()) tidyReply(interaction, ctx.panels);
  },
});
