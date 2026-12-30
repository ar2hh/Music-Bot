import { handleOwnerComponent, isOwnerComponent } from "../discord/owner.ts";
import { routeInteraction } from "../discord/router.ts";
import { defineEvent } from "./define.ts";

export const interactionCreate = defineEvent({
  name: "interactionCreate",
  execute(ctx, interaction) {
    if ((interaction.isButton() || interaction.isStringSelectMenu()) && isOwnerComponent(interaction.customId)) {
      return handleOwnerComponent(interaction, ctx.client.guilds.cache);
    }
    return routeInteraction(interaction, ctx);
  },
});
