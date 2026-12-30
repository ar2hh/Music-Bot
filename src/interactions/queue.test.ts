import { afterEach, describe, expect, test } from "bun:test";
import { MessageFlags } from "discord.js";
import { translator } from "../discord/text.ts";
import { paginate } from "../player/actions.ts";
import { type PlayerHarness, startPlayerHarness, waitUntil } from "../testing/playerHarness.ts";
import { customIds, readCard, readNotice } from "../testing/cards.ts";
import { contents, playbackStub } from "../testing/playbackStubs.ts";
import { handleQueueComponent, queueComponents, queueMessage } from "./queue.ts";

const t = translator("en");

const item = (title: string, author?: string) => ({ info: { title, author } });
const items = Array.from({ length: 20 }, (_, i) => item(`Song ${i + 1}`, "Artist"));

function pageResult(page: number, list = items) {
  return { ok: true as const, key: "QUEUE_HEADER" as const, args: [list.length], page: paginate(list, page) };
}

const show = (page: number, list = items) => readCard(queueMessage(pageResult(page, list), t));
const idsOf = (page: number, list = items) => customIds(show(page, list));

describe("queueMessage", () => {
  test("lists the page as `n. title — artist` under the 2.x header and footer", () => {
    expect(show(2)).toMatchObject({
      title: "Queue • 20 tracks",
      footer: "Page 2/3",
      body: Array.from({ length: 9 }, (_, i) => `${i + 10}. **Song ${i + 10}** — Artist`).join("\n"),
    });
  });

  test("escapes markdown and masked links in titles and artists", () => {
    const list = [item("a](https://evil.example) *b*", "_x_"), item("`c` ~~d~~ ||e|| > f", "> q")];
    expect(show(1, list).body).toBe(
      "1. **a\\]\\(https://evil.example\\) \\*b\\*** — \\_x\\_\n2. **\\`c\\` \\~\\~d\\~\\~ \\|\\|e\\|\\| \\> f** — \\> q",
    );
  });

  test("cuts titles at 45 and artists at 20 characters, escapes included, and names missing ones Unknown", () => {
    const list = [item("*".repeat(60), "_".repeat(30)), item("", undefined)];
    const [first = "", second] = show(1, list).body.split("\n");
    const [title = "", artist = ""] = first.slice("1. **".length).split("** — ");
    expect(title.length).toBeLessThanOrEqual(45);
    expect(title.endsWith("…")).toBe(true);
    expect(artist.length).toBeLessThanOrEqual(20);
    expect(second).toBe("2. **Unknown** — Unknown");
  });

  test("a single page has only the track picker", () => {
    expect(idsOf(1, items.slice(0, 9))).toEqual([["queue:select"]]);
  });

  test("navigation buttons point at the pages around the shown one", () => {
    expect(idsOf(2)[1]).toEqual(["queue:first:1", "queue:prev:1", "queue:next:3", "queue:last:3"]);
    expect(idsOf(1)[1]).toEqual(["queue:first:1", "queue:prev:0", "queue:next:2", "queue:last:3"]);
  });

  test("navigation buttons that lead nowhere are disabled", () => {
    const disabled = (page: number) => show(page).rows[1]?.map((component) => component.disabled);
    expect(disabled(1)).toEqual([true, true, false, false]);
    expect(disabled(2)).toEqual([false, false, false, false]);
    expect(disabled(3)).toEqual([false, false, true, true]);
  });

  test("a stale page number is clamped, buttons included", () => {
    expect(idsOf(9)[1]).toEqual(["queue:first:1", "queue:prev:2", "queue:next:4", "queue:last:3"]);
  });

  test("the track picker values are `index:page` and labels stay raw text", () => {
    const picker = show(2).rows[0]?.[0];
    expect(picker).toMatchObject({ custom_id: "queue:select", placeholder: "Jump to track..." });
    const options = picker?.options ?? [];
    expect(options.map((option) => option.value)).toEqual(["9:2", "10:2", "11:2", "12:2", "13:2", "14:2", "15:2", "16:2", "17:2"]);
    expect(options[0]?.label).toBe("10. Song 10");
  });

  test("a refused page replaces the list and its buttons", () => {
    expect(readNotice(queueMessage({ ok: false, key: "QUEUE_EMPTY" }, t))).toEqual({ content: t("QUEUE_EMPTY") });
  });
});

let harness: PlayerHarness | undefined;

afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

async function start(titles: string[]): Promise<PlayerHarness> {
  harness = await startPlayerHarness(titles);
  return harness;
}

const songs = (count: number) => Array.from({ length: count }, (_, i) => `Song ${String(i + 1).padStart(2, "0")}`);

const footer = (options: unknown): string | undefined => readCard(options).footer;

describe("queue page buttons", () => {
  test("are handled under the queue prefix", () => {
    expect(queueComponents).toEqual([{ prefix: "queue", handle: handleQueueComponent }]);
  });

  test("update the message to the requested page, from anywhere", async () => {
    const h = await start(songs(13));
    const interaction = playbackStub({ customId: "queue:next:2", voiceChannelId: null });
    await handleQueueComponent(interaction, h.ctx);
    expect(interaction.calls.map((call) => call.method)).toEqual(["update"]);
    expect(footer(interaction.calls[0]?.options)).toBe("Page 2/2");
  });

  test("a page past the end shows the last page", async () => {
    const h = await start(songs(13));
    const interaction = playbackStub({ customId: "queue:last:9" });
    await handleQueueComponent(interaction, h.ctx);
    expect(footer(interaction.calls[0]?.options)).toBe("Page 2/2");
  });

  test("an emptied queue turns the message into QUEUE_EMPTY", async () => {
    const h = await start(["Song A"]);
    const interaction = playbackStub({ customId: "queue:prev:1" });
    await handleQueueComponent(interaction, h.ctx);
    expect(interaction.calls).toEqual([{ method: "update", options: { content: t("QUEUE_EMPTY") } }]);
  });

  test("ignore a page that is not a number and unknown actions", async () => {
    const h = await start(songs(3));
    for (const customId of ["queue:next:abc", "queue:next", "queue:jump:1"]) {
      const interaction = playbackStub({ customId });
      await handleQueueComponent(interaction, h.ctx);
      expect(interaction.calls).toEqual([]);
    }
  });

  test("without a player answer NOTHING_PLAYING", async () => {
    const h = await start([]);
    const interaction = playbackStub({ customId: "queue:next:2", guildId: "999999999999999999" });
    await handleQueueComponent(interaction, h.ctx);
    expect(interaction.calls).toEqual([{ method: "reply", options: { content: t("NOTHING_PLAYING"), flags: MessageFlags.Ephemeral } }]);
  });
});

describe("queue track picker", () => {
  test("jumps to the picked track, shows page one and names the track escaped", async () => {
    const title = "*Star* [x](https://evil.example)";
    const h = await start(["Song A", "Song B", title, "Song D"]);
    const interaction = playbackStub({ customId: "queue:select", values: ["1:1"] });
    await handleQueueComponent(interaction, h.ctx);

    // Asks the fake, not the client: the client names the track before its request ends, and a test must not leave one in flight.
    await waitUntil(() => h.fake.players.get(h.player.guildId)?.track?.info.title === title);
    expect(interaction.calls.map((call) => call.method)).toEqual(["update", "followUp"]);
    expect(footer(interaction.calls[0]?.options)).toBe("Page 1/1");
    expect(interaction.calls[1]?.options).toEqual({
      content: "▶️ Jumped to **\\*Star\\* \\[x\\]\\(https://evil.example\\)** and removed all previous tracks from the queue.",
      flags: MessageFlags.Ephemeral,
    });
  });

  test("needs the member in the player's voice channel", async () => {
    const h = await start(["Song A", "Song B"]);
    for (const voiceChannelId of [null, "555555555555555555"]) {
      const interaction = playbackStub({ customId: "queue:select", values: ["0:1"], voiceChannelId });
      await handleQueueComponent(interaction, h.ctx);
      expect(contents(interaction.calls)).toEqual([t("NOT_IN_VOICE")]);
    }
    expect(h.player.queue.tracks).toHaveLength(1);
  });

  test("a track that is gone answers QUEUE_JUMP_INVALID", async () => {
    const h = await start(["Song A", "Song B"]);
    const interaction = playbackStub({ customId: "queue:select", values: ["5:1"] });
    await handleQueueComponent(interaction, h.ctx);
    expect(interaction.calls).toEqual([{ method: "reply", options: { content: t("QUEUE_JUMP_INVALID"), flags: MessageFlags.Ephemeral } }]);
  });

  test("a queue emptied meanwhile turns the message into QUEUE_EMPTY", async () => {
    const h = await start(["Song A"]);
    const interaction = playbackStub({ customId: "queue:select", values: ["0:1"] });
    await handleQueueComponent(interaction, h.ctx);
    expect(interaction.calls).toEqual([{ method: "update", options: { content: t("QUEUE_EMPTY") } }]);
  });

  test("ignores a value that is not an index", async () => {
    const h = await start(["Song A", "Song B"]);
    for (const values of [["x:1"], []]) {
      const interaction = playbackStub({ customId: "queue:select", values });
      await handleQueueComponent(interaction, h.ctx);
      expect(interaction.calls).toEqual([]);
    }
  });
});
