// Every homelab setting, read from .env in one place. Each feature is off unless its
// settings are there, and a setting that doesn't make sense turns its feature off with a
// warning instead of stopping her.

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

export function homelabConfig(env = process.env) {
  const days = list(env.GHOST_WALLOS_DAYS ?? '7,1')
    .map(Number)
    .filter((n) => Number.isInteger(n) && n >= 0)
    .sort((a, b) => b - a);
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
        ? { url: trimUrl(env.GHOST_KUMA_URL), slug: env.GHOST_KUMA_SLUG }
        : null,
    diskPaths: list(env.GHOST_DISK_PATHS ?? '/,/mnt/media'),
    diskMinFreePct: positive(env.GHOST_DISK_MIN_FREE_PCT, 10, 100),
    backupMaxAgeMs: positive(env.GHOST_BACKUP_MAX_AGE_DAYS, 8) * 86_400_000,
    docker: env.GHOST_DOCKER_URL || null,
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
      timeZone: env.GHOST_BRIEF_TZ || 'Asia/Jakarta',
      lat: Number(env.GHOST_BRIEF_LAT ?? -6.2),
      lon: Number(env.GHOST_BRIEF_LON ?? 106.8),
    },
    np: {
      // Only these accounts' sessions are ever shown. Empty shows nobody.
      users: list(env.GHOST_NP_USERS).map((name) => name.toLowerCase()),
      navidrome,
      jellyfin,
    },
  };
}
