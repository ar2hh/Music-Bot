import { describe, expect, test } from "bun:test";
import { translator } from "../discord/text.ts";
import { readCard } from "../testing/cards.ts";
import { type AboutStats, buildAboutCard, formatUptime } from "./about.ts";

const t = translator("en");

describe("formatUptime", () => {
  test("shows only the units that are not zero, seconds always", () => {
    expect(formatUptime(0)).toBe("0s");
    expect(formatUptime(59_999)).toBe("59s");
    expect(formatUptime(3_600_000)).toBe("1h 0s");
    expect(formatUptime(90_061_000)).toBe("1d 1h 1m 1s");
  });
});

describe("buildAboutCard", () => {
  const stats: AboutStats = {
    botName: "Groovy Cat",
    version: "3.0.0",
    servers: 4,
    activePlayers: 2,
    pingMs: 42.6,
    uptimeMs: 61_000,
    runtime: "1.4.4",
    platform: "linux",
    avatarUrl: "https://cdn.discordapp.com/avatars/1/a.png",
  };

  test("lists version, servers, players, latency and system info", () => {
    const shown = readCard(buildAboutCard(stats, t));
    expect(shown.title).toBe("About Groovy Cat");
    expect(shown.pictureUrl).toBe(stats.avatarUrl);
    expect(shown.body.split("\n").slice(2)).toEqual([
      "**Version:** `v3.0.0`",
      "**Servers:** `4`",
      "**Active Players:** `2`",
      "**API:** `43ms`",
      "**Uptime:** `1m 1s`",
      "**Bun:** `v1.4.4`",
      "**Platform:** `linux`",
    ]);
  });

  test("a ping of -1 means the first heartbeat has not been acknowledged yet", () => {
    expect(readCard(buildAboutCard({ ...stats, pingMs: -1 }, t)).body).toContain("**API:** `Pinging...`");
  });
});
