import { Events } from 'discord.js';

// Back on the gateway, with what was missed meanwhile replayed.
export default {
  name: Events.ShardResume,
  execute(shardId, replayedEvents) {
    console.log(
      `🔌 Gateway shard ${shardId} resumed, ${replayedEvents ?? 0} missed event(s) replayed.`
    );
  },
};
