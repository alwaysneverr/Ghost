import { Events } from 'discord.js';

// The gateway connection closed for good (a bad token, a missing intent): she won't come
// back by herself. Close codes: https://discord.com/developers/docs/topics/opcodes-and-status-codes
export default {
  name: Events.ShardDisconnect,
  execute(event, shardId) {
    const reason = event?.reason ? `, ${event.reason}` : '';
    console.error(
      `🔌 Gateway shard ${shardId} disconnected (code ${event?.code ?? '?'}${reason}).`
    );
  },
};
