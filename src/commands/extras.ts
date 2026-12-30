import { aboutCommand } from "./about.ts";
import { alwaysOnCommand } from "./alwaysOn.ts";
import { filterCommand } from "./filter.ts";
import { helpCommand } from "./help.ts";
import { historyCommand } from "./history.ts";
import type { Command } from "./index.ts";
import { lyricsCommand } from "./lyrics.ts";
import { setupCommand } from "./setup.ts";
import { statusCommand } from "./status.ts";

export const extrasCommands: readonly Command[] = [filterCommand, lyricsCommand, aboutCommand, historyCommand, statusCommand, alwaysOnCommand, setupCommand, helpCommand];
