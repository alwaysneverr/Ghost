import {
  SlashCommandBuilder,
  InteractionContextType,
  ApplicationIntegrationType,
  MessageFlags,
} from 'discord.js';
import { isBotAdmin } from '../access.js';
import { warmUp } from '../llm.js';
import { warmUpRetrieval, sceneCounts } from '../rag.js';
import { gatherStatus, VERSION } from '../status.js';
import { homelabConfig } from '../homelab/config.js';
import { homelabReport } from '../homelab/report.js';
import { brainAwake } from '../homelab/system.js';
import { buildCard, gatherHealth, loadBuild } from '../card.js';

const size = (bytes) =>
  bytes >= 1e9
    ? `${(bytes / 1e9).toFixed(1)} GB`
    : bytes >= 1e6
      ? `${(bytes / 1e6).toFixed(1)} MB`
      : `${(bytes / 1e3).toFixed(1)} KB`;

function duration(ms) {
  const minutes = Math.round(ms / 60000);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h ${minutes % 60}m` : `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

function modelLine(model, now) {
  if (!model.installed)
    return `🔴 ${model.name} isn't installed. Run \`ollama pull ${model.name}\`.`;
  if (!model.loaded)
    return `⚪ ${model.name} isn't loaded, so the next reply waits for it (about 7 seconds).`;
  const context = model.context ? `, ${model.context} context` : '';
  const unloads = model.unloadsAt ? `, unloads in ${duration(model.unloadsAt - now)}` : '';
  return `🟢 ${model.name} loaded (${size(model.gpuBytes)} on the GPU${context}${unloads})`;
}

// Plain text, so it reads the same on a phone.
export function formatStatus(status, now = Date.now()) {
  const { ollama, discord, scenes, stored, logs, process } = status;
  const lines = [];
  if (ollama.reachable) {
    lines.push(`🟢 Ollama ${ollama.version} at ${status.url}`);
    for (const model of ollama.models) lines.push(`   ${modelLine(model, now)}`);
  } else {
    lines.push(
      `🔴 Can't reach Ollama at ${status.url} (${ollama.error}). She can't reply until it's running.`
    );
  }
  lines.push(
    `🟢 Discord: ${discord.servers} server(s), ${discord.pingMs} ms ping, up ${duration(discord.uptimeMs ?? 0)}`
  );
  lines.push(
    scenes.error
      ? `🔴 Scenes: ${scenes.error}`
      : scenes.total === 0
        ? '⚪ Scenes: none, so she replies without the script. Run `npm run index`.'
        : `📚 Scenes: ${scenes.usable} of ${scenes.total} searchable (the rest give away late reveals)`
  );
  lines.push(
    stored.error
      ? `🔴 ghost.db: ${stored.error}`
      : `💾 ghost.db: ${stored.conversations} conversation(s), ${stored.facts} remembered fact(s), ${stored.reminders} reminder(s) waiting`
  );
  lines.push(
    status.replyCheck
      ? '🛡️ Replies are checked for self-harm by keywords and by the chat model'
      : '⚠️ Replies are checked for self-harm by keywords only (REPLY_CHECK=false)'
  );
  const kept = status.messageLogDays
    ? `kept for ${status.messageLogDays} day(s)`
    : 'kept until you delete it';
  lines.push(
    `📝 Logs: ${logs.map((log) => `${log.name} ${size(log.bytes)}`).join(', ')}. The message log is ${kept}.`
  );
  lines.push(
    `⚙️ Ghost ${process.version}, Node ${process.node}, ${size(process.memoryBytes)} in use, models kept loaded for ${status.keepAlive}`
  );
  return lines.join('\n');
}

// What anyone can see: nothing about the homelab, and nothing private.
export async function gatherPublicStatus(client) {
  let scenes = null;
  try {
    scenes = sceneCounts().total;
  } catch {
    // no index: reported as not loaded
  }
  return {
    version: VERSION,
    uptimeMs: client.uptime ?? 0,
    pingMs: Math.round(client.ws.ping),
    awake: await brainAwake(),
    scenes,
  };
}

// The line under the card: how long she's been up, and how fast Discord answers.
export function statusFooter(status) {
  const scenes = status.scenes ? `${status.scenes} scenes loaded` : 'no scenes loaded';
  return `Up ${duration(status.uptimeMs)} · ${status.pingMs} ms to Discord · ${scenes}`;
}

const fit = (text) => (text.length <= 2000 ? text : `${text.slice(0, 1990)}\n…`);

export default {
  data: new SlashCommandBuilder()
    .setName('status')
    .setDescription('How she is doing. The people who run her see more, privately.')
    .setContexts([
      InteractionContextType.Guild,
      InteractionContextType.BotDM,
      InteractionContextType.PrivateChannel,
    ])
    .setIntegrationTypes([
      ApplicationIntegrationType.GuildInstall,
      ApplicationIntegrationType.UserInstall,
    ])
    .addBooleanOption((option) =>
      option
        .setName('load_models')
        .setDescription('Load the models now, so nobody waits (only for whoever runs her)')
        .setRequired(false)
    ),

  // Everyone gets the public part, posted normally. The people who run her get everything,
  // homelab included, privately. Who's asking decides; there's no option for it.
  async execute(interaction) {
    const { client, user } = interaction;
    // Nothing slow before deferReply: Discord gives 3 seconds. The check is normally
    // instant (cached); if it isn't, she answers with the public part.
    let privileged = false;
    try {
      privileged = await Promise.race([
        isBotAdmin(client, user.id),
        new Promise((resolve) => setTimeout(resolve, 1500, false).unref?.()),
      ]);
    } catch (error) {
      console.warn(`⚠️  /status: couldn't check who runs her: ${error.message}`);
    }
    await interaction.deferReply(privileged ? { flags: MessageFlags.Ephemeral } : {});

    // Built after deferReply: the health checks can take a few seconds (Ollama asleep).
    if (!privileged) {
      const [publicStatus, health, info] = await Promise.all([
        gatherPublicStatus(client),
        gatherHealth(client),
        loadBuild(),
      ]);
      await interaction.editReply({
        embeds: [buildCard(client, { info, health, footer: statusFooter(publicStatus) })],
        allowedMentions: { parse: [] },
      });
      return;
    }

    let loading = '';
    if (interaction.options.getBoolean('load_models')) {
      const started = Date.now();
      try {
        await Promise.all([warmUp(), warmUpRetrieval()]);
        loading = `Loaded the models in ${((Date.now() - started) / 1000).toFixed(1)}s.\n`;
      } catch (error) {
        loading = `Couldn't load the models: ${error.message}\n`;
      }
    }
    const status = await gatherStatus(client);
    const homelab = await homelabReport(homelabConfig(), {
      brainAwake: status.ollama.reachable,
    }).catch((error) => ({ text: `🏠 Homelab: couldn't check (${error.message})`, ok: false }));
    const [health, info] = await Promise.all([
      gatherHealth(client, { homelab: homelab.ok }),
      loadBuild(),
    ]);
    const footer = statusFooter({
      uptimeMs: client.uptime ?? 0,
      pingMs: Math.round(client.ws.ping),
      scenes: status.scenes.total ?? null,
    });
    await interaction.editReply({
      content: fit(`${loading}${formatStatus(status)}\n\n${homelab.text}`),
      embeds: [buildCard(client, { info, health, footer })],
      allowedMentions: { parse: [] },
    });
  },
};
