import './helpers/setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'path';
import {
  DATA_DIR,
  ROOT,
  accessConfig,
  chatConfig,
  discordConfig,
  ollamaConfig,
  ragConfig,
  storageConfig,
} from '../src/config.js';

// The defaults every setting had before they were gathered into src/config.js.
test('config: the defaults with nothing set', () => {
  assert.equal(DATA_DIR, join(ROOT, 'data'));
  assert.deepEqual(discordConfig({}), {
    token: undefined,
    clientId: undefined,
    guildId: undefined,
  });
  assert.deepEqual(accessConfig({}), { adminIds: [] });
  assert.deepEqual(ollamaConfig({}), {
    url: 'http://localhost:11434',
    embedModel: 'bge-m3',
    keepAlive: '1h',
    timeoutMs: 60_000,
    model: 'qwen3:8b',
    think: false,
    numCtx: 16384,
    maxReplyTokens: 90,
    sampling: {
      temperature: 0.85,
      top_k: 40,
      top_p: 0.95,
      repeat_penalty: 1.15,
      repeat_last_n: 256,
    },
    alerts: true,
  });
  assert.deepEqual(chatConfig({}), {
    replyCheck: true,
    memoryFacts: true,
    streamReplies: false,
    habitSimilarity: 0.85,
    ratePerMinute: 8,
  });
  assert.deepEqual(ragConfig({}), {
    topK: 4,
    hybrid: false,
    rerank: false,
    indexPath: join(ROOT, 'data', 'index.db'),
  });
  assert.deepEqual(storageConfig({}), {
    dbPath: join(ROOT, 'data', 'ghost.db'),
    historyMaxAgeHours: 24,
    logDir: join(ROOT, 'data', 'logs'),
    messageLogDays: 90,
    homelabStatePath: join(ROOT, 'data', 'homelab-state.json'),
  });
});

// `||` settings fall back on an empty value; `??` ones keep it, as before.
test('config: empty and odd values behave as they did', () => {
  assert.equal(ollamaConfig({ OLLAMA_MODEL: '' }).model, 'qwen3:8b');
  assert.equal(ollamaConfig({ OLLAMA_ALERTS: 'no' }).alerts, true); // only "false" turns them off
  assert.equal(ollamaConfig({ OLLAMA_ALERTS: 'false' }).alerts, false);
  assert.equal(chatConfig({ RATE_LIMIT_PER_MINUTE: '0' }).ratePerMinute, 0);
  assert.equal(chatConfig({ RATE_LIMIT_PER_MINUTE: '' }).ratePerMinute, 0);
  assert.equal(chatConfig({ REPLY_CHECK: 'FALSE' }).replyCheck, true);
  assert.equal(storageConfig({ MESSAGE_LOG_DAYS: '0' }).messageLogDays, 0);
  assert.equal(ragConfig({ RAG_TOP_K: '' }).topK, 4);
  assert.deepEqual(accessConfig({ GHOST_ADMIN_IDS: ' 200000000000000009 , x' }).adminIds, [
    '200000000000000009',
  ]);
});

// Read when called, so settings read per message still follow .env changes made by tests.
test('config: reads the environment each time it is called', () => {
  const before = process.env.OLLAMA_MODEL;
  process.env.OLLAMA_MODEL = 'other:1b';
  try {
    assert.equal(ollamaConfig().model, 'other:1b');
  } finally {
    if (before === undefined) delete process.env.OLLAMA_MODEL;
    else process.env.OLLAMA_MODEL = before;
  }
});
