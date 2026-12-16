import { TeamMemberMembershipState, TeamMemberRole } from 'discord.js';

// The people who run her ("privileged" in the homelab spec): whoever owns the application
// on Discord or, if a team does, its owner and the admins who've accepted their invite, plus
// anyone in GHOST_ADMIN_IDS. Checked by user ID, never by server roles.
//
// Asked of Discord, then kept for a few hours. If Discord can't be asked, the last answer
// is used; with no last answer, the question fails and so does the caller.

const REFRESH_MS = 3 * 3600_000;
const known = new WeakMap(); // per client, so tests' fake clients never share an answer

export function overrideIds(env = process.env) {
  return String(env.GHOST_ADMIN_IDS ?? '')
    .split(',')
    .map((id) => id.trim())
    .filter((id) => /^\d{15,25}$/.test(id));
}

async function fromDiscord(client) {
  const { owner } = await client.application.fetch();
  const ids = new Set();
  const ownerId = owner?.ownerId ?? owner?.id; // a team's owner, or the one person
  if (ownerId) ids.add(ownerId);
  for (const [id, member] of owner?.members ?? []) {
    if (
      member.role === TeamMemberRole.Admin &&
      member.membershipState === TeamMemberMembershipState.Accepted
    )
      ids.add(id);
  }
  return [...ids];
}

const asking = new WeakMap(); // a question to Discord already on its way, per client

async function refresh(client, now) {
  if (!asking.has(client)) {
    asking.set(
      client,
      fromDiscord(client)
        .then((ids) => {
          known.set(client, { ids, at: now });
          return ids;
        })
        .finally(() => asking.delete(client))
    );
  }
  return asking.get(client);
}

// The background refresh on its way for a client, if any, so tests can wait for it.
export function pendingRefresh(client) {
  return asking.get(client) ?? Promise.resolve();
}

// Once she knows, an old answer is used straight away and refreshed in the background, so
// no command waits on Discord before its 3 seconds to reply run out.
export async function botAdminIds(client, { now = Date.now() } = {}) {
  const last = known.get(client);
  let ids = last?.ids;
  if (!last) {
    try {
      ids = await refresh(client, now);
    } catch (error) {
      if (!overrideIds().length) throw error;
      console.warn(
        `⚠️  Couldn't ask Discord who runs her, using GHOST_ADMIN_IDS: ${error.message}`
      );
      ids = [];
    }
  } else if (now - last.at >= REFRESH_MS) {
    refresh(client, now).catch((error) =>
      console.warn(`⚠️  Couldn't ask Discord who runs her, using what's known: ${error.message}`)
    );
  }
  return [...new Set([...ids, ...overrideIds()])];
}

export async function isBotAdmin(client, userId) {
  return (await botAdminIds(client)).includes(userId);
}
