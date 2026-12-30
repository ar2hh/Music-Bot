import { afterEach, expect, test } from "bun:test";
import { type ChatInputCommandInteraction, MessageFlags } from "discord.js";
import type { BotContext } from "../discord/context.ts";
import { type PlayerHarness, startPlayerHarness } from "../testing/playerHarness.ts";
import { playbackStub } from "../testing/playbackStubs.ts";
import { filterCommand } from "./filter.ts";
import { helpCommand } from "./help.ts";
import { playback } from "./playback.ts";

let harness: PlayerHarness | undefined;

afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

// Discord refuses a card without its flag, and a flag set by hand is easy to get wrong.
test("commands that answer privately with a card send both flags", async () => {
  harness = await startPlayerHarness(["Song A", "Song B"]);
  const client = { user: { username: "Groovy Cat", displayAvatarURL: () => "https://cdn.example/a.png" } };
  for (const command of [filterCommand, helpCommand, playback.queue, playback.nowplaying]) {
    const interaction = Object.assign(playbackStub(), { client });
    await command.execute(interaction as unknown as ChatInputCommandInteraction, harness.ctx as unknown as BotContext);
    expect({ command: command.data.name, flags: interaction.calls[0]?.options.flags }).toEqual({
      command: command.data.name,
      flags: [MessageFlags.IsComponentsV2, MessageFlags.Ephemeral],
    });
  }
});
