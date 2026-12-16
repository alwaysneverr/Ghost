import { Events } from 'discord.js';

// The gateway connection dropped, or stopped answering heartbeats, and discord.js is
// reconnecting. Commands used meanwhile arrive late, and may be past Discord's 3 seconds.
export default {
  name: Events.ShardReconnecting,
  execute(shardId) {
    console.warn(`🔌 Gateway shard ${shardId} reconnecting.`);
  },
};
