import { afterEach, describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { openDatabase } from "../db.ts";
import { translator } from "../discord/text.ts";
import { type MusicChannel, openMusicChannels } from "../settings/musicChannels.ts";
import { setup, setupCommand, type SetupRequest, type SetupServer } from "./setup.ts";

const GUILD = "111111111111111111";
const t = translator("en");
let db: Database | undefined;

afterEach(() => {
  db?.close();
  db = undefined;
});

function start(server: Partial<SetupServer> = {}) {
  db = openDatabase(":memory:");
  const musicChannels = openMusicChannels(db);
  const log: string[] = [];
  // Whether Discord takes the panel.
  const posts = { work: true };
  const panels = {
    forget: (guildId: string) => {
      log.push("forget");
      musicChannels.remove(guildId);
    },
    deleteMessage: ({ messageId }: MusicChannel) => Promise.resolve(void log.push(`delete ${messageId}`)),
    refresh: () => {
      log.push("refresh");
      const entry = musicChannels.get(GUILD);
      if (posts.work && entry) musicChannels.setMessage(GUILD, entry.channelId, entry.messageId ?? "posted");
      return Promise.resolve(posts.work);
    },
  };
  const full: SetupServer = {
    hasChannel: () => true,
    missingIn: () => [],
    missingToCreate: () => [],
    createChannel: (name) => {
      log.push(`create ${name}`);
      return Promise.resolve("new");
    },
    ...server,
  };
  const run = (request: Partial<SetupRequest> = {}) => setup({ guildId: GUILD, off: false, ...request }, full, { t, musicChannels, panels });
  return { run, log, posts, get: () => musicChannels.get(GUILD), post: (id: string, channel: string) => musicChannels.setMessage(GUILD, channel, id) };
}

describe("/setup", () => {
  test("creates a channel, or uses the one that was picked", async () => {
    const created = start();
    expect(await created.run()).toBe(`${t("SETUP_DONE")} <#new>`);
    expect(created.log).toEqual(["create song-requests", "refresh"]);
    db?.close();
    const picked = start();
    expect(await picked.run({ channelId: "5" })).toBe(`${t("SETUP_DONE")} <#5>`);
    expect(picked.log).toEqual(["refresh"]);
    expect(picked.get()).toEqual({ guildId: GUILD, channelId: "5", messageId: "posted", bannerUrl: null });
  });

  test("again without options keeps the channel, unless it is gone", async () => {
    let exists = true;
    const { run, get, post, log } = start({ hasChannel: () => exists });
    await run({ channelId: "5" });
    post("m1", "5");
    await run();
    expect(get()).toMatchObject({ channelId: "5", messageId: "m1" });
    exists = false;
    await run();
    expect(get()).toMatchObject({ channelId: "new", messageId: "posted" });
    expect(log.filter((entry) => entry.startsWith("create"))).toHaveLength(1);
  });

  test("moving it deletes the old panel and keeps the picture", async () => {
    const { run, get, post, log } = start();
    await run({ channelId: "5", banner: "https://img.example/a.png" });
    post("m1", "5");
    await run({ channelId: "6" });
    expect(log).toContain("delete m1");
    expect(get()).toEqual({ guildId: GUILD, channelId: "6", messageId: "posted", bannerUrl: "https://img.example/a.png" });
  });

  test("the picture can be changed, removed and must be a link", async () => {
    const { run, get } = start();
    expect(await run({ banner: "cat.png" })).toBe(t("SETUP_BANNER_INVALID"));
    expect(get()).toBeUndefined();
    await run({ banner: " https://img.example/a.png " });
    expect(get()?.bannerUrl).toBe("https://img.example/a.png");
    await run({ banner: "None" });
    expect(get()?.bannerUrl).toBeNull();
  });

  test("missing permissions are named and nothing changes", async () => {
    const { run, get, log } = start({ missingIn: () => ["ManageMessages", "EmbedLinks"], missingToCreate: () => ["ManageChannels"] });
    expect(await run({ channelId: "5" })).toBe(`${t("SETUP_MISSING_PERMISSIONS")} Manage Messages, Embed Links`);
    expect(await run()).toBe(`${t("SETUP_MISSING_PERMISSIONS")} Manage Channels`);
    expect([get(), log]).toEqual([undefined, []]);
  });

  test("off forgets the channel before deleting the panel, so it is not posted again", async () => {
    const { run, get, post, log } = start();
    expect(await run({ off: true })).toBe(t("SETUP_NOT_SET"));
    await run({ channelId: "5" });
    post("m1", "5");
    expect(await run({ off: true })).toBe(t("SETUP_OFF"));
    expect(log.slice(-2)).toEqual(["forget", "delete m1"]);
    expect(get()).toBeUndefined();
  });
});

describe("/setup that fails or ends", () => {
  test("a panel Discord refuses changes nothing", async () => {
    const { run, get, posts } = start();
    posts.work = false;
    expect(await run({ channelId: "5" })).toBe(t("SETUP_FAILED"));
    expect(get()).toBeUndefined();
    posts.work = true;
    await run({ channelId: "5" });
    posts.work = false;
    expect(await run({ banner: "https://img.example/refused.png" })).toBe(t("SETUP_FAILED"));
    expect(get()).toEqual({ guildId: GUILD, channelId: "5", messageId: "posted", bannerUrl: null });
  });

  test("is for administrators", () => {
    expect(setupCommand.data.toJSON()).toMatchObject({ name: "setup", default_member_permissions: "8", contexts: [0] });
  });
});
