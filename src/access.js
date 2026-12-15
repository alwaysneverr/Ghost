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

export async function botAdminIds(client, { now = Date.now() } = {}) {
  const last = known.get(client);
  let ids = last?.ids;
  if (!last || now - last.at >= REFRESH_MS) {
    try {
      ids = await fromDiscord(client);
      known.set(client, { ids, at: now });
    } catch (error) {
      if (!last && !overrideIds().length) throw error;
      console.warn(`⚠️  Couldn't ask Discord who runs her, using what's known: ${error.message}`);
      ids ??= [];
    }
  }
  return [...new Set([...ids, ...overrideIds()])];
}

export async function isBotAdmin(client, userId) {
  return (await botAdminIds(client)).includes(userId);
}
