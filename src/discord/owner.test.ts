import { describe, expect, test } from "bun:test";
import type { InteractionUpdateOptions, MessageReplyOptions } from "discord.js";
import { commands } from "../commands/index.ts";
import { alertOwner, handleOwnerComponent, handleOwnerMessage, isOwnerComponent, type OwnedGuild } from "./owner.ts";

const OWNER_ID = "555555555555555555";
const STRANGER = "444444444444444444";

function servers(count: number, leave: (id: string) => Promise<unknown> = () => Promise.resolve()): Map<string, OwnedGuild> {
  const ids = Array.from({ length: count }, (_, index) => String(100 + index));
  return new Map(ids.map((id) => [id, { id, name: `Server ${id}`, memberCount: 5, available: true, leave: () => leave(id) }]));
}

type Sent = MessageReplyOptions | InteractionUpdateOptions;

async function dm(guilds: Map<string, OwnedGuild>, message: { author?: string; guildId?: string; content?: string } = {}): Promise<string[]> {
  const sent: string[] = [];
  const reply = (options: Sent) => Promise.resolve(sent.push(JSON.stringify(options)));
  await handleOwnerMessage({ author: { id: message.author ?? OWNER_ID }, guildId: message.guildId ?? null, content: message.content ?? "servers", reply }, guilds, OWNER_ID);
  return sent;
}

async function press(guilds: Map<string, OwnedGuild>, customId: string, { user = OWNER_ID, values }: { user?: string; values?: string[] } = {}): Promise<string[]> {
  const sent: string[] = [];
  const update = (options: Sent) => Promise.resolve(sent.push(JSON.stringify(options)));
  await handleOwnerComponent({ customId, user: { id: user }, values, update }, guilds, OWNER_ID);
  return sent;
}

describe("the servers message", () => {
  test("lists the servers to the owner, however it is typed", async () => {
    const [reply] = await dm(servers(2), { content: " Servers " });
    expect(reply).toContain("Servers (2)");
    expect(reply).toContain("**Server 100** • 5 members • `100`");
    expect(reply).toContain("owner:pick:1");
  });

  test("says nothing to anyone else, in a server or for other text", async () => {
    expect(await dm(servers(2), { author: STRANGER })).toEqual([]);
    expect(await dm(servers(2), { guildId: "100" })).toEqual([]);
    expect(await dm(servers(2), { content: "hello" })).toEqual([]);
  });

  test("works without servers and with more than one page of long names", async () => {
    expect((await dm(servers(0)))[0]).toContain("The bot is not in any server.");
    const many = servers(30);
    for (const guild of many.values()) guild.name = "*".repeat(100);
    const [reply] = await dm(many);
    expect(reply).toContain("Page 1/2");
    expect(reply).toContain("owner:page:2");
    expect((await press(many, "owner:page:2"))[0]).toContain("Page 2/2");
  });

  test("is not a slash command", () => {
    expect(JSON.stringify(commands.map((command) => command.data.toJSON()))).not.toMatch(/owner|servers/i);
  });
});

describe("leaving a server", () => {
  test("asks first, then leaves only that server and lists the rest", async () => {
    const left: string[] = [];
    const guilds = servers(3, (id) => Promise.resolve(left.push(id)));
    const [question] = await press(guilds, "owner:pick:1", { values: ["101"] });
    expect(question).toContain("Leave this server?");
    expect(question).toContain("owner:leave:1:101");
    expect(left).toEqual([]);

    const [list] = await press(guilds, "owner:leave:1:101");
    expect(left).toEqual(["101"]);
    expect(list).toContain("✅ Left **Server 101**.");
    expect(list).toContain("Servers (2)");
  });

  test("a stranger's press does nothing", async () => {
    const left: string[] = [];
    const guilds = servers(1, (id) => Promise.resolve(left.push(id)));
    expect(await press(guilds, "owner:leave:1:100", { user: STRANGER })).toEqual([]);
    expect(left).toEqual([]);
  });

  test("reports a failure and a server that is already gone", async () => {
    const guilds = servers(1, () => Promise.reject(new Error("Missing Access")));
    const [failed] = await press(guilds, "owner:leave:1:100");
    expect(failed).toContain("❌ Could not leave **Server 100**");
    expect(failed).toContain("Servers (1)");
    expect((await press(guilds, "owner:leave:1:999"))[0]).toContain("no longer in that server");
  });
});

test("only its own buttons are taken from the router", () => {
  expect(isOwnerComponent("owner:page:1")).toBe(true);
  expect(isOwnerComponent("player:skip")).toBe(false);
});

describe("server alerts", () => {
  const guild = { id: "100", name: "*Cool* server", memberCount: 42 };

  test("go to the owner, with the server and the new total", async () => {
    const sent: [string, string][] = [];
    const users = { fetch: (id: string) => Promise.resolve({ send: ({ content }: { content: string }) => Promise.resolve(sent.push([id, content])) }) };
    await alertOwner({ ownerId: OWNER_ID, users }, "added", guild, 7);
    await alertOwner({ ownerId: OWNER_ID, users }, "removed", guild, 6);
    expect(sent).toEqual([
      [OWNER_ID, "📥 Added to **\\*Cool\\* server** • 42 members • `100`\nServers now: 7"],
      [OWNER_ID, "📤 Removed from **\\*Cool\\* server** • 42 members • `100`\nServers now: 6"],
    ]);
  });

  test("closed DMs are not an error for the bot", async () => {
    await expect(alertOwner({ ownerId: OWNER_ID, users: { fetch: () => Promise.reject(new Error("Cannot send messages to this user")) } }, "added", guild, 1)).resolves.toBeUndefined();
  });
});

test("without OWNER_ID nobody is the owner and nothing is sent", async () => {
  const sent: unknown[] = [];
  const record = (value: unknown) => Promise.resolve(sent.push(value));
  await handleOwnerMessage({ author: { id: OWNER_ID }, guildId: null, content: "servers", reply: record }, servers(1), undefined);
  await handleOwnerComponent({ customId: "owner:leave:1:100", user: { id: OWNER_ID }, update: record }, servers(1, record), undefined);
  await alertOwner({ ownerId: undefined, users: { fetch: () => Promise.resolve({ send: record }) } }, "added", { id: "1", name: "x", memberCount: 1 }, 1);
  expect(sent).toEqual([]);
});
