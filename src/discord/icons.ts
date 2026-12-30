// The bot's own icons: uploaded to its application once, then used on every button.
import type { ClientApplication } from "discord.js";
import { logger } from "../logger.ts";
import autoplay from "./icons/autoplay.png" with { type: "file" };
import back from "./icons/back.png" with { type: "file" };
import cancel from "./icons/cancel.png" with { type: "file" };
import clear from "./icons/clear.png" with { type: "file" };
import first from "./icons/first.png" with { type: "file" };
import forward from "./icons/forward.png" with { type: "file" };
import last from "./icons/last.png" with { type: "file" };
import loop from "./icons/loop.png" with { type: "file" };
import next from "./icons/next.png" with { type: "file" };
import pause from "./icons/pause.png" with { type: "file" };
import play from "./icons/play.png" with { type: "file" };
import previous from "./icons/previous.png" with { type: "file" };
import queue from "./icons/queue.png" with { type: "file" };
import replay from "./icons/replay.png" with { type: "file" };
import rewind from "./icons/rewind.png" with { type: "file" };
import shuffle from "./icons/shuffle.png" with { type: "file" };
import skip from "./icons/skip.png" with { type: "file" };
import stop from "./icons/stop.png" with { type: "file" };
import volumedown from "./icons/volumedown.png" with { type: "file" };
import volumeup from "./icons/volumeup.png" with { type: "file" };
import { type IconName, setIcon } from "./theme.ts";

const FILES: Record<IconName, string> = {
  autoplay, back, cancel, clear, first, forward, last, loop, next, pause, play, previous, queue, replay, rewind, shuffle, skip, stop, volumedown, volumeup,
};
// Raise the number when the drawings change, so the new ones are uploaded.
const PREFIX = "ui1_";

interface Emoji {
  id: string;
  name: string | null;
}

export interface EmojiStore {
  fetch(): Promise<ReadonlyMap<string, Emoji>>;
  create(options: { name: string; attachment: Buffer }): Promise<Emoji>;
}

// Never rejects: without an icon the button shows a normal emoji.
export async function loadIcons(emojis: EmojiStore): Promise<void> {
  try {
    const uploaded = new Map([...(await emojis.fetch()).values()].map((emoji) => [emoji.name, emoji.id]));
    for (const [icon, file] of Object.entries(FILES) as [IconName, string][]) {
      const name = `${PREFIX}${icon}`;
      const id = uploaded.get(name) ?? (await emojis.create({ name, attachment: Buffer.from(await Bun.file(file).arrayBuffer()) })).id;
      setIcon(icon, { id, name });
    }
  } catch (error) {
    logger.warn(`Could not load the bot's icons, some buttons show normal emojis: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export const iconStore = (application: ClientApplication): EmojiStore => ({
  fetch: () => application.emojis.fetch(),
  create: (options) => application.emojis.create(options),
});
