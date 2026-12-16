import { Events } from 'discord.js';
import { reconnectingSince } from './shardReconnecting.js';

// Back on the gateway, with what was missed meanwhile replayed.
export default {
  name: Events.ShardResume,
  execute(shardId, replayedEvents) {
    const since = reconnectingSince.get(shardId);
    reconnectingSince.delete(shardId);
    const after = since ? ` after ${((Date.now() - since) / 1000).toFixed(1)}s` : '';
    console.log(
      `🔌 Gateway shard ${shardId} resumed${after}, ${replayedEvents ?? 0} missed event(s) replayed.`
    );
  },
};
