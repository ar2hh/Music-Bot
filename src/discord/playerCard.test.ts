import { describe, expect, test } from "bun:test";
import type { APIContainerComponent } from "discord.js";
import type { Track } from "lavalink-client";
import { cardText } from "../testing/playbackStubs.ts";
import { buildIdleCard, buildPlayerCard, type PlayerView } from "./playerCard.ts";
import { translator } from "./text.ts";
import { type CardMessage, COLORS } from "./theme.ts";

const t = translator("en");

function track(info: Partial<Track["info"]> = {}, extra: Partial<Track> = {}): Track {
  const base = { identifier: "id", title: "One More Time", author: "Daft Punk", duration: 160_000, artworkUrl: "https://img.example/a.jpg", uri: "https://www.youtube.com/watch?v=id", sourceName: "youtube", isSeekable: true, isStream: false, isrc: null };
  return { info: { ...base, ...info }, pluginInfo: {}, ...extra } as Track;
}

const view: PlayerView = { volume: 80, paused: false, repeatMode: "off", position: 80_000, lastPosition: 80_000, queue: { tracks: [1, 2] }, getData: () => undefined };
const container = (message: CardMessage) => message.components[0]?.toJSON() as APIContainerComponent;
const show = (player: Partial<PlayerView> = {}, current = track(), autoplay = false) => buildPlayerCard({ ...view, ...player }, current, { t, autoplay });

describe("buildPlayerCard", () => {
  test("shows the song, its progress and the details", () => {
    const message = show({}, track({}, { requester: { id: "42" } }));
    expect(cardText(message)).toBe(
      ["-# Now playing\n### One More Time\nDaft Punk • [YouTube](https://www.youtube.com/watch?v=id)", "1:20 ━━━━━━━━🔘──────── 2:40", "-# Added by <@42>  •  In queue: 2 songs  •  Volume: 80%"].join("\n"),
    );
    expect(JSON.stringify(container(message))).toContain("https://img.example/a.jpg");
    expect(message.allowedMentions).toEqual({ parse: [] });
  });

  test("paused, loop and autoplay show", () => {
    const message = show({ paused: true, repeatMode: "queue" }, track({}, { userData: { autoplay: 1 }, requester: { id: "42" } }), true);
    expect(cardText(message)).toContain("-# Paused");
    expect(cardText(message)).toContain("Added by Autoplay  •  In queue: 2 songs  •  Volume: 80%  •  Loop: queue  •  Autoplay on");
    expect(container(message).accent_color).toBe(COLORS.paused);
  });

  test("titles cannot break the layout or link anywhere but http(s)", () => {
    const text = cardText(show({}, track({ title: "x](https://evil.example) *b*", author: "__a__", uri: "javascript:alert(1)" })));
    expect(text).toContain("### x\\]\\(https://evil.example\\) \\*b\\*\n\\_\\_a\\_\\_");
    expect(cardText(show({}, track({ title: "", author: "" })))).toContain("### Unknown Title\nUnknown • [YouTube]");
    expect(cardText(show({}, track({ title: "]".repeat(5000), author: "*".repeat(5000) }))).length).toBeLessThan(4000);
  });

  test("a title with emojis and brackets is no link, which Discord would show as raw code", () => {
    const text = cardText(show({}, track({ title: "1 A.M Study Session 📚 [lofi hip hop]", author: "Lofi Girl" })));
    expect(text).toContain("### 1 A.M Study Session 📚 \\[lofi hip hop\\]\nLofi Girl • [YouTube](https://www.youtube.com/watch?v=id)");
  });

  test("works without a usable cover", () => {
    for (const artworkUrl of [null, "file:///etc/passwd"]) expect(cardText(show({}, track({ artworkUrl })))).toContain("One More Time");
  });

  test("has nine buttons and a menu, or none", () => {
    const rows = JSON.parse(JSON.stringify(container(show({ repeatMode: "track" })).components)) as { type: number; components?: { custom_id?: string; options?: { value: string; label: string }[] }[] }[];
    const parts = rows.filter((part) => part.type === 1).map((part) => part.components ?? []);
    const ids = (row: { custom_id?: string }[]) => row.map((item) => item.custom_id);
    expect(parts.map(ids)).toEqual([
      ["player:back", "player:playpause", "player:skip", "player:stop", "player:queue"],
      ["player:rewind", "player:forward", "player:volumedown", "player:volumeup"],
      ["player:more:0"],
    ]);
    expect(parts[2]?.[0]?.options?.map(({ value, label }) => `${value}: ${label}`)).toEqual(["shuffle: Shuffle", "loop: Loop: track", "autoplay: Autoplay off", "replay: Play from the start", "clear: Clear queue"]);
    expect(JSON.stringify(buildPlayerCard(view, track(), { t, autoplay: false }, { controls: false }).components)).not.toContain("player:");
  });
});

test("the idle card shows the server's banner, or the bot's picture", () => {
  const avatarUrl = "https://cdn.example/avatar.png";
  const own = JSON.stringify(buildIdleCard(t, { bannerUrl: "https://img.example/b.png", avatarUrl }).components);
  expect([own.includes("b.png"), own.includes("avatar.png")]).toEqual([true, false]);
  const message = buildIdleCard(t, { bannerUrl: null, avatarUrl });
  expect(JSON.stringify(message.components)).toContain("avatar.png");
  expect(cardText(message)).toBe(`### Music Player\n${t("MUSIC_IDLE")}`);
});
