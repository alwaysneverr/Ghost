/**
 * Every setting she reads from .env, in one place, with its default. `.env.example` lists
 * them for people; this file is what the code goes by.
 *
 * Each section is a function that reads the environment when it's called, so a module that
 * reads a setting once at startup calls it at the top, and one that reads it every time
 * (the rate limit, the Ollama alerts, GHOST_ADMIN_IDS) calls it then. Every function takes
 * the environment as an argument, which is how tests try other values.
 *
 * Nothing here throws: a missing or odd value falls back to the default, or turns its
 * feature off.
 */

import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

// The repository's folder, and the git-ignored data/ in it.
export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const DATA_DIR = join(ROOT, 'data');

const list = (value) =>
  String(value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

const trimUrl = (url) => String(url).replace(/\/+$/, '');

// A positive number from .env, or the default when it's missing or makes no sense.
const positive = (value, fallback, max = Infinity) => {
  const n = Number(value);
  return value !== undefined && value !== '' && n > 0 && n < max ? n : fallback;
};

// The time zone of the machine she runs on.
export const systemTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

function isTimeZone(name) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

// Where the weather is for: { lat, lon }, or null unless both are there and make sense.
function coordinates(lat, lon) {
  const read = (value, max) => {
    const n = String(value ?? '').trim() === '' ? NaN : Number(value);
    return Math.abs(n) <= max ? n : null;
  };
  const place = { lat: read(lat, 90), lon: read(lon, 180) };
  return place.lat === null || place.lon === null ? null : place;
}

// DISCORD_TOKEN, CLIENT_ID, GUILD_ID.
export function discordConfig(env = process.env) {
  return { token: env.DISCORD_TOKEN, clientId: env.CLIENT_ID, guildId: env.GUILD_ID };
}

// Who runs her, besides whoever owns the application: GHOST_ADMIN_IDS, Discord user IDs.
export function accessConfig(env = process.env) {
  return {
    adminIds: String(env.GHOST_ADMIN_IDS ?? '')
      .split(',')
      .map((id) => id.trim())
      .filter((id) => /^\d{15,25}$/.test(id)),
  };
}

// Ollama: where it is, which models, and how replies are sampled.
export function ollamaConfig(env = process.env) {
  return {
    url: env.OLLAMA_URL || 'http://localhost:11434',
    embedModel: env.OLLAMA_EMBED_MODEL || 'bge-m3',
    keepAlive: env.OLLAMA_KEEP_ALIVE || '1h',
    timeoutMs: Number(env.OLLAMA_TIMEOUT_MS || 60_000),
    model: env.OLLAMA_MODEL || 'qwen3:8b',
    think: env.OLLAMA_THINK === 'true',
    numCtx: Number(env.OLLAMA_NUM_CTX || 16384),
    maxReplyTokens: Number(env.OLLAMA_MAX_REPLY_TOKENS || 90),
    sampling: {
      temperature: Number(env.OLLAMA_TEMPERATURE || 0.85),
      top_k: Number(env.OLLAMA_TOP_K || 40),
      top_p: Number(env.OLLAMA_TOP_P || 0.95),
      repeat_penalty: Number(env.OLLAMA_REPEAT_PENALTY || 1.15),
      repeat_last_n: Number(env.OLLAMA_REPEAT_LAST_N || 256),
    },
    // DMs to the people who run her when Ollama stops answering. Only "false" turns them off.
    alerts: env.OLLAMA_ALERTS !== 'false',
  };
}

// How she chats: the checks on her replies, memory, streaming and the rate limit.
export function chatConfig(env = process.env) {
  return {
    replyCheck: env.REPLY_CHECK !== 'false',
    memoryFacts: env.MEMORY_FACTS !== 'false',
    streamReplies: env.STREAM_REPLIES === 'true',
    habitSimilarity: Number(env.HABIT_SIMILARITY || 0.85),
    ratePerMinute: Number(env.RATE_LIMIT_PER_MINUTE ?? 8),
  };
}

// Retrieval from the script index.
export function ragConfig(env = process.env) {
  return {
    topK: Number(env.RAG_TOP_K || 4),
    hybrid: env.RAG_HYBRID === 'true',
    rerank: env.RAG_RERANK === 'true',
    indexPath: env.RAG_INDEX_PATH || join(DATA_DIR, 'index.db'),
  };
}

// Where her files are, and how long things are kept.
export function storageConfig(env = process.env) {
  return {
    dbPath: env.GHOST_DB_PATH || join(DATA_DIR, 'ghost.db'),
    historyMaxAgeHours: Number(env.HISTORY_MAX_AGE_HOURS || 24),
    // GHOST_LOG_DIR moves the logs, which the tests use to stay out of the real ones.
    logDir: env.GHOST_LOG_DIR || join(DATA_DIR, 'logs'),
    messageLogDays: Number(env.MESSAGE_LOG_DAYS ?? 90),
    homelabStatePath: env.GHOST_HOMELAB_STATE_PATH || join(DATA_DIR, 'homelab-state.json'),
  };
}

// The homelab (HOSTING.md step 11). Each part is off unless its settings are there, and a
// setting that doesn't make sense turns its part off with a warning instead of stopping her.
export function homelabConfig(env = process.env) {
  const days = list(env.GHOST_WALLOS_DAYS ?? '7,1')
    .map(Number)
    .filter((n) => Number.isInteger(n) && n >= 0)
    .sort((a, b) => b - a);
  const zone = String(env.GHOST_BRIEF_TZ ?? '').trim();
  const zoneOk = zone !== '' && isTimeZone(zone);
  const navidrome =
    env.GHOST_NAVIDROME_URL &&
    env.GHOST_NAVIDROME_USER &&
    env.GHOST_NAVIDROME_TOKEN &&
    env.GHOST_NAVIDROME_SALT
      ? {
          url: trimUrl(env.GHOST_NAVIDROME_URL),
          user: env.GHOST_NAVIDROME_USER,
          token: env.GHOST_NAVIDROME_TOKEN,
          salt: env.GHOST_NAVIDROME_SALT,
        }
      : null;
  const jellyfin =
    env.GHOST_JELLYFIN_URL && env.GHOST_JELLYFIN_KEY
      ? { url: trimUrl(env.GHOST_JELLYFIN_URL), key: env.GHOST_JELLYFIN_KEY }
      : null;

  return {
    channelId: env.GHOST_UPDATES_CHANNEL_ID || null,
    urgentRoleId: env.GHOST_UPDATES_URGENT_ROLE_ID || null,
    batchMs: Number(env.GHOST_UPDATES_BATCH_MS ?? 60_000),
    webhook: env.GHOST_WEBHOOK_PORT
      ? {
          port: Number(env.GHOST_WEBHOOK_PORT),
          host: env.GHOST_WEBHOOK_HOST || '0.0.0.0',
          token: env.GHOST_WEBHOOK_TOKEN || '',
        }
      : null,
    ntfy: env.GHOST_NTFY_URL
      ? {
          url: trimUrl(env.GHOST_NTFY_URL),
          topic: env.GHOST_NTFY_TOPIC || '',
          minPriority: Number(env.GHOST_NTFY_MIN_PRIORITY ?? 1) || 1,
        }
      : null,
    kuma:
      env.GHOST_KUMA_URL && env.GHOST_KUMA_SLUG
        ? {
            url: trimUrl(env.GHOST_KUMA_URL),
            slug: env.GHOST_KUMA_SLUG,
            // Monitors of machines that sleep on purpose: asleep, not down, in the summary.
            sleepers: list(env.GHOST_KUMA_SLEEPERS).map((name) => name.toLowerCase()),
          }
        : null,
    diskPaths: list(env.GHOST_DISK_PATHS ?? '/'),
    diskMinFreePct: positive(env.GHOST_DISK_MIN_FREE_PCT, 10, 100),
    backupMaxAgeMs: positive(env.GHOST_BACKUP_MAX_AGE_DAYS, 8) * 86_400_000,
    docker: env.GHOST_DOCKER_URL || null,
    releaseNotes: env.GHOST_RELEASE_NOTES === 'true',
    workstation: {
      mac: env.GHOST_WS_MAC || null,
      broadcast: env.GHOST_WS_BROADCAST || '255.255.255.255',
    },
    wallos:
      env.GHOST_WALLOS_URL && env.GHOST_WALLOS_API_KEY
        ? { url: trimUrl(env.GHOST_WALLOS_URL), apiKey: env.GHOST_WALLOS_API_KEY, days }
        : null,
    brief: {
      time: env.GHOST_BRIEF_TIME ?? '07:00', // "off" turns the brief off
      timeZone: zoneOk ? zone : systemTimeZone(),
      badTimeZone: zone && !zoneOk ? zone : null, // a name that isn't one, to warn about
      place: coordinates(env.GHOST_BRIEF_LAT, env.GHOST_BRIEF_LON), // null = no weather
    },
    np: {
      // Only these accounts' sessions are ever shown. Empty shows nobody.
      users: list(env.GHOST_NP_USERS).map((name) => name.toLowerCase()),
      navidrome,
      jellyfin,
    },
  };
}
