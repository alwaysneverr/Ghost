import { Events, ActivityType } from 'discord.js';
import { character } from '../brain/character.js';
import { restoreReminders } from '../storage/reminders.js';
import { startLogPruning } from '../storage/logger.js';
import { warmUp } from '../brain/llm.js';
import { warmUpRetrieval } from '../rag/rag.js';
import { startHomelab } from '../homelab/index.js';
import { botAdminIds } from '../discord/access.js';
import { prepareCard } from '../discord/card.js';

// Loads the models while nobody's waiting. Also the first sign that Ollama isn't
// running, before anyone finds out by messaging her.
async function loadModels() {
  const started = Date.now();
  try {
    await Promise.all([warmUp(), warmUpRetrieval()]);
    console.log(`🔥 Models loaded in ${((Date.now() - started) / 1000).toFixed(1)}s.`);
  } catch (error) {
    console.warn(
      `⚠️  Couldn't load the models (${error.message}). Is Ollama running? She'll try again on the first message.`
    );
  }
}

export default {
  name: Events.ClientReady,
  once: true,

  execute(client) {
    console.log(
      `\nAlright, I'm here. Oi, whaddaya mean who am I? It's ${client.user.username}! Quit joking around. Whaddaya need, Nine?`
    );
    console.log(
      `📡 Yeah, yeah, I'm serving only ${client.guilds.cache.size} person in this world. You, Nine.\n`
    );
    const { text, emoji } = character.status;
    client.user.setActivity({ name: 'status', type: ActivityType.Custom, state: text, emoji });
    restoreReminders(client);
    startLogPruning();
    startHomelab(client);
    // Who runs her, asked once now so the first admin-only command doesn't wait for it.
    botAdminIds(client).catch((error) =>
      console.warn(`⚠️  Couldn't look up who runs her: ${error.message}`)
    );
    prepareCard(client); // the commit and her banner, for /about and /status
    loadModels();
  },
};
