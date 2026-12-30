import type { Database } from "bun:sqlite";
import { Client, GatewayIntentBits, Options, Partials } from "discord.js";
import { type ApiServer, startApi } from "./api/server.ts";
import { resetVotesOnStart } from "./commands/voteSkip.ts";
import { type Config, ConfigError, loadConfig } from "./config.ts";
import { openDatabase } from "./db.ts";
import { rejoinAfterErrorDestroy } from "./discord/alwaysOn.ts";
import { loadCoverColor } from "./discord/coverColor.ts";
import { type BotContext, createBotContext } from "./discord/context.ts";
import { MusicPanels } from "./discord/musicPanel.ts";
import { PlayerMessages } from "./discord/playerMessage.ts";
import { updatePresence } from "./discord/presence.ts";
import { translator } from "./discord/text.ts";
import { cleanUpVoiceStatus, showVoiceStatus, VoiceStatus } from "./discord/voiceStatus.ts";
import { registerEvents } from "./events/index.ts";
import { isAlone } from "./events/voiceStateUpdate.ts";
import { openHistoryStore, playedEntry } from "./history/store.ts";
import type { MessageKey } from "./i18n.ts";
import { createLavalink } from "./lavalink/manager.ts";
import { startPotRefresher } from "./lavalink/potRefresher.ts";
import { logger } from "./logger.ts";
import { autoplayFunction, registerPlayerEvents } from "./player/events.ts";
import { FailureTracker } from "./player/failures.ts";
import { holdTracks } from "./player/hold.ts";
import { PlayerLifecycle } from "./player/lifecycle.ts";
import { startProgressUpdates } from "./player/progress.ts";
import { PlayerState } from "./player/state.ts";
import { startWatchdog } from "./player/watchdog.ts";
import { errorSummary, finishWithin, isLavalinkPacket, startHeartbeat } from "./runtime.ts";
import { openGuildSettings } from "./settings/store.ts";
import { openMusicChannels } from "./settings/musicChannels.ts";
import { openVoiceStatuses } from "./settings/voiceStatuses.ts";

const SHUTDOWN_TIMEOUT_MS = 5000;
const QUEUE_END_NOTICES: ReadonlySet<MessageKey> = new Set(["QUEUE_ENDED", "QUEUE_ENDED_STAYING"]);

function readConfig(): Config {
  try {
    return loadConfig(Bun.env);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    console.error(error.message);
    process.exit(1);
  }
}

async function createContext(config: Config, db: Database): Promise<BotContext> {
  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildVoiceStates,
      GatewayIntentBits.DirectMessages,
      GatewayIntentBits.GuildMessages,
      // Privileged: must be on in the Discord Developer Portal.
      GatewayIntentBits.MessageContent,
    ],
    // DM channels are not announced before their first message, and a deleted panel may not be cached.
    partials: [Partials.Channel, Partials.Message],
    // The bot fetches its own messages again when it needs them.
    makeCache: Options.cacheWithLimits({ ...Options.DefaultMakeCacheSettings, MessageManager: 10 }),
  });
  const state = new PlayerState(config.autoplayDefault);
  const settings = openGuildSettings(db);
  const lavalink = await createLavalink(config, {
    sendToShard: (guildId, payload) => client.guilds.cache.get(guildId)?.shard.send(payload),
    keepIdlePlayer: (guildId) => settings.get(guildId).alwaysOn,
    playerOptions: {
      clientBasedPositionUpdateInterval: 1000,
      defaultSearchPlatform: config.defaultSearchPlatform,
      // No destroyAfterMs: it would apply to every guild, 24/7 ones included; player/events.ts schedules the idle destroy.
      onEmptyQueue: { autoPlayFunction: autoplayFunction(state, config) },
    },
  });
  const musicChannels = openMusicChannels(db);
  const shared = { client, manager: lavalink.manager, state, t: translator(config.defaultLanguage) };
  const panels = new MusicPanels({ ...shared, store: musicChannels });
  const playerMessages = new PlayerMessages({ ...shared, panels });
  const lifecycle = new PlayerLifecycle((guildId) => playerMessages.update(guildId));
  const history = openHistoryStore(db);
  // Local Lavalink only; a no-op for public nodes.
  const potRefresher = startPotRefresher(lavalink.manager, config);
  return createBotContext({ client, config, lavalink, state, lifecycle, failures: new FailureTracker(), playerMessages, musicChannels, panels, history, settings, potRefresher });
}

function wirePlayback(ctx: BotContext, db: Database): void {
  const { client, lavalink, playerMessages } = ctx;
  registerPlayerEvents(lavalink.manager, {
    state: ctx.state,
    lifecycle: ctx.lifecycle,
    failures: ctx.failures,
    notify: (guildId, key, args = []) => playerMessages.sendToPlayerChannel(guildId, ctx.t(key, ...args), { quiet: QUEUE_END_NOTICES.has(key) }),
    updatePresence: (activeCount) => updatePresence(client.user, ctx.t, activeCount),
    cleanupGuild: (guildId) => void playerMessages.delete(guildId),
    recordPlayed: (guildId, track) => ctx.history.record(playedEntry(guildId, track)),
    isAlwaysOn: (guildId) => ctx.settings.get(guildId).alwaysOn,
    idleDestroyMs: ctx.config.queueEmptyDestroyMs,
  });
  const voiceStatus = new VoiceStatus(client.rest, openVoiceStatuses(db));
  cleanUpVoiceStatus(client, voiceStatus);
  if (ctx.config.voiceChannelStatus) showVoiceStatus(lavalink.manager, voiceStatus);
  resetVotesOnStart(lavalink.manager);
  // /stop and an empty channel end the player without a queue end.
  lavalink.manager.on("playerDestroy", (player) => ctx.panels.schedule(player.guildId));
  // The card shows at once, and takes the colour of the cover as soon as it is known.
  lavalink.manager.on("trackStart", (player, track) => {
    void loadCoverColor(track?.info.artworkUrl).then((found) => found && ctx.lifecycle.schedulePlayerUpdate(player.guildId, 0));
  });
  rejoinAfterErrorDestroy(ctx);
  // lavalink-client needs the raw voice packets to connect audio.
  client.on("raw", (packet: unknown) => {
    if (isLavalinkPacket(packet)) void lavalink.manager.sendRawData(packet);
  });
}

// Filled in once login succeeds; the shutdown handlers are in place before that.
interface Running {
  timer?: ReturnType<typeof setInterval>;
  api?: ApiServer | null;
}

function handleShutdown(ctx: BotContext, db: Database, running: Running, stopTimers: () => void): void {
  const shutdown = async (signal: string): Promise<void> => {
    logger.info(`Received ${signal}, shutting down gracefully...`);
    clearInterval(running.timer);
    ctx.potRefresher.stop();
    stopTimers();
    ctx.panels.stop();
    ctx.lifecycle.clearAll();
    const work = (async () => {
      await running.api?.stop();
      await ctx.lavalink.stop();
      await ctx.client.destroy();
    })();
    if ((await finishWithin(work, SHUTDOWN_TIMEOUT_MS)) === "timeout") {
      logger.warn(`Graceful shutdown exceeded ${SHUTDOWN_TIMEOUT_MS}ms deadline; exiting`);
    }
    db.close();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

// Discord only says "Used disallowed intents", which does not tell the operator what to do.
async function login(client: Client, token: string): Promise<void> {
  try {
    await client.login(token);
  } catch (error) {
    if (!(error instanceof Error) || !/disallowed intents/i.test(error.message)) throw error;
    throw new Error("Turn on Message Content Intent at https://discord.com/developers/applications > your bot > Bot, then start again.", { cause: error });
  }
}

async function bootstrap(): Promise<void> {
  const config = readConfig();
  const db = openDatabase(config.databasePath);
  const ctx = await createContext(config, db);
  wirePlayback(ctx, db);
  holdTracks(ctx.lavalink.manager);
  const aloneIn = (guildId: string): boolean => isAlone(ctx.client.guilds.cache.get(guildId)?.members.me?.voice.channel, ctx.client.user?.id);
  const stopWatchdog = startWatchdog(ctx.lavalink.manager, {
    notify: (guildId, key) => ctx.playerMessages.sendToPlayerChannel(guildId, ctx.t(key)),
    isAlone: aloneIn,
  });
  const stopProgress = startProgressUpdates(ctx.lavalink.manager, { isAlone: aloneIn, update: (guildId) => ctx.playerMessages.update(guildId) });
  registerEvents(ctx.client, ctx);
  const running: Running = {};
  handleShutdown(ctx, db, running, () => {
    stopWatchdog();
    stopProgress();
  });
  await login(ctx.client, config.token);
  running.api = config.api ? startApi(ctx, config.api) : null;
  running.timer = startHeartbeat(config.healthcheckHeartbeatPath);
}

process.on("unhandledRejection", (error) => {
  logger.error("Unhandled promise rejection:", error);
});

bootstrap().catch((error: unknown) => {
  logger.error(`Failed to start bot: ${errorSummary(error)}`);
  logger.debug("Startup error:", error);
  process.exit(1);
});
