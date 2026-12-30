// A text channel that records what the bot sends, edits and deletes in it (Discord is a test boundary).
import { type Client, Collection } from "discord.js";
import { discordError } from "./discordStubs.ts";

export class FakeChannel {
  readonly log: string[] = [];
  // Messages that exist, by id.
  readonly posted = new Map<string, unknown>();
  // Awaited before a message is posted.
  beforeSend: () => Promise<void> = () => Promise.resolve();
  #next = 1;

  constructor(readonly id: string) {}

  isSendable = (): boolean => true;
  isTextBased = (): boolean => true;
  isDMBased = (): boolean => false;

  // A message by someone else.
  add(id: string, extra: { pinned?: boolean; system?: boolean } = {}): void {
    this.posted.set(id, { pinned: false, system: false, ...extra });
  }

  bulkDelete = (messages: Collection<string, unknown>): Promise<Collection<string, unknown>> => {
    for (const id of messages.keys()) this.posted.delete(id);
    this.log.push(`bulk ${messages.size}`);
    return Promise.resolve(messages);
  };

  send = async (options: unknown): Promise<{ id: string; delete(): Promise<void> }> => {
    await this.beforeSend();
    const id = `${this.id}-m${this.#next++}`;
    this.posted.set(id, options);
    this.log.push(`send ${id}`);
    return { id, delete: () => this.messages.delete(id) };
  };

  messages = {
    cache: new Map<string, never>(),
    // Like Discord: the ones right after `after`, newest first.
    fetch: ({ after, limit }: { after: string; limit: number }): Promise<Collection<string, unknown>> => {
      const newer = [...this.posted].filter(([id]) => BigInt(id) > BigInt(after)).sort(([a], [b]) => (BigInt(a) < BigInt(b) ? -1 : 1));
      return Promise.resolve(new Collection(newer.slice(0, limit).reverse()));
    },
    edit: (id: string, options: unknown): Promise<void> => {
      if (!this.posted.has(id)) return Promise.reject(discordError(10008));
      this.posted.set(id, options);
      this.log.push(`edit ${id}`);
      return Promise.resolve();
    },
    delete: (id: string): Promise<void> => {
      this.posted.delete(id);
      this.log.push(`delete ${id}`);
      return Promise.resolve();
    },
  };
}

export const AVATAR = "https://cdn.discordapp.com/avatars/1/a.png";

export function fakeClient(...channels: FakeChannel[]): Pick<Client, "channels" | "user"> {
  const client = { channels: { cache: new Map(channels.map((channel) => [channel.id, channel])) }, user: { displayAvatarURL: () => AVATAR } };
  return client as unknown as Pick<Client, "channels" | "user">;
}
