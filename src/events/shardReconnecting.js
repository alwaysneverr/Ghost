import { Events } from 'discord.js';

// The gateway connection dropped, or stopped answering heartbeats, and discord.js is
// reconnecting. Commands used meanwhile arrive late, and may be past Discord's 3 seconds.
// When each shard started reconnecting, so the resume can say how long it took.
export const reconnectingSince = new Map();

export default {
  name: Events.ShardReconnecting,
  execute(shardId) {
    if (!reconnectingSince.has(shardId)) reconnectingSince.set(shardId, Date.now());
    console.warn(`🔌 Gateway shard ${shardId} reconnecting.`);
  },
};
