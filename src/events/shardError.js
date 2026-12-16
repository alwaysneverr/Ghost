import { Events } from 'discord.js';

// A gateway connection error. discord.js reconnects by itself; this says why it had to.
export default {
  name: Events.ShardError,
  execute(error, shardId) {
    console.error(`🔌 Gateway shard ${shardId} error: ${error?.message ?? error}`);
  },
};
