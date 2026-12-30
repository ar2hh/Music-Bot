// Minimal interaction stubs for the router's narrow interfaces (Discord is a test boundary).
import { PermissionFlagsBits } from "discord.js";
import type { PrivateCard } from "../discord/theme.ts";
import type { CommandView, ComponentView } from "../discord/router.ts";
import { readNotice } from "./cards.ts";

export interface SentReply {
  method: "reply" | "followUp";
  content: string;
  flags: number;
}

export interface StubOptions {
  commandName?: string;
  customId?: string;
  roles?: string[];
  admin?: boolean;
  deferred?: boolean;
  // Thrown by every reply/followUp, e.g. an expired interaction.
  replyError?: Error;
}

export interface InteractionStub extends CommandView, ComponentView {
  sent: SentReply[];
}

export function interactionStub(options: StubOptions = {}): InteractionStub {
  const sent: SentReply[] = [];
  const respond = (method: SentReply["method"]) => (reply: PrivateCard) => {
    if (options.replyError !== undefined) return Promise.reject(options.replyError);
    const { content = "", flags = 0 } = readNotice(reply) ?? {};
    sent.push({ method, content, flags });
    stub.replied = true;
    return Promise.resolve();
  };
  const commandName = options.commandName ?? "play";
  const stub: InteractionStub = {
    sent,
    commandName,
    customId: options.customId ?? "player:skip",
    deferred: options.deferred ?? false,
    replied: false,
    user: { tag: "tester" },
    channel: { name: "music" },
    guild: { name: "Test Guild" },
    member: { roles: options.roles ?? [] },
    memberPermissions: { has: (permission) => options.admin === true && permission === PermissionFlagsBits.Administrator },
    reply: respond("reply"),
    followUp: respond("followUp"),
    toString: () => `/${commandName}`,
  };
  return stub;
}

// A Discord API error as discord.js throws it: only the code matters to the router.
export function discordError(code: number): Error & { code: number } {
  return Object.assign(new Error(`Discord API error ${code}`), { code });
}
