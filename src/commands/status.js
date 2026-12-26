import {
  SlashCommandBuilder,
  InteractionContextType,
  ApplicationIntegrationType,
  MessageFlags,
  EmbedBuilder,
} from 'discord.js';
import { isBotAdmin } from '../discord/access.js';
import { warmUp } from '../brain/llm.js';
import { warmUpRetrieval, sceneCounts } from '../rag/rag.js';
import { gatherStatus, VERSION } from '../discord/status.js';
import { homelabReport } from '../homelab/report.js';
import { brainAwake } from '../homelab/system.js';
import { fitLines } from '../homelab/notify.js';
import { lines } from '../homelab/lines.js';
import { buildCard, gatherHealth, loadBuild } from '../discord/card.js';
import { homelabConfig } from '../config.js';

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

// Discord measures the ping with its first heartbeat, about 40 s after login; until then it's -1.
export const pingText = (ms) => (ms >= 0 ? `${ms} ms` : 'measuring…');

const GREEN = 0x3ba55d;
const AMBER = 0xf0b232;
const cap = (text) => fitLines(text, 1024); // an embed field's limit

// The private details under the card, one field per part, short ones side by side. Addresses
// (the Ollama URL) appear only here.
export function detailsFields(status, now = Date.now()) {
  const { ollama, discord, scenes, stored, logs, process } = status;
  const kept = status.messageLogDays
    ? `kept for ${status.messageLogDays} day(s)`
    : 'kept until you delete it';
  return [
    {
      name: '🧠 Brain',
      value: ollama.reachable
        ? [
            `🟢 Ollama ${ollama.version} at ${status.url}`,
            ...ollama.models.map((model) => modelLine(model, now)),
          ].join('\n')
        : `🔴 Can't reach Ollama at ${status.url} (${ollama.error}). She can't reply until it's running.`,
    },
    {
      name: '🌐 Discord',
      value: `${discord.servers} server(s)\n${pingText(discord.pingMs)} ping\nup ${duration(discord.uptimeMs ?? 0)}`,
      inline: true,
    },
    {
      name: '📚 Script',
      value: scenes.error
        ? `🔴 ${scenes.error}`
        : scenes.total === 0
          ? '⚪ No scenes, so she replies without the script. Run `npm run index`.'
          : `${scenes.usable} of ${scenes.total} scenes searchable (the rest give away late reveals)`,
      inline: true,
    },
    {
      name: '💾 Memory',
      value: stored.error
        ? `🔴 ghost.db: ${stored.error}`
        : `${stored.conversations} conversation(s)\n${stored.facts} remembered fact(s)\n${stored.reminders} reminder(s) waiting`,
      inline: true,
    },
    {
      name: '🛡️ Safety',
      value: status.replyCheck
        ? 'Self-harm check: keywords and the chat model'
        : '⚠️ Self-harm check: keywords only (REPLY_CHECK=false)',
      inline: true,
    },
    {
      name: '📝 Logs',
      value: `${logs.map((log) => `${log.name} ${size(log.bytes)}`).join(', ')}. The message log is ${kept}.`,
      inline: true,
    },
    {
      name: '⚙️ Runtime',
      value: `Ghost ${process.version}, Node ${process.node}\n${size(process.memoryBytes)} in use, models kept loaded for ${status.keepAlive}`,
      inline: true,
    },
  ].map((field) => ({ ...field, value: cap(field.value) }));
}

// The homelab report as one field: Kuma, each disk, the last backup, Ollama's machine.
export function homelabField(report) {
  const value = [report.kuma, report.disks, report.backup, report.workstation]
    .filter(Boolean)
    .join('\n');
  return { name: '🏠 Homelab', value: cap(value) };
}

// Green when every check on the card is ✓, amber otherwise.
export function detailsEmbed(status, { homelab = null, healthy, note = '', now } = {}) {
  const details = new EmbedBuilder()
    .setColor(healthy ? GREEN : AMBER)
    .setTitle('Details')
    .addFields([...detailsFields(status, now), ...(homelab ? [homelabField(homelab)] : [])]);
  if (note) details.setDescription(note);
  return details;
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
  return `Up ${duration(status.uptimeMs)} · ${pingText(status.pingMs)} to Discord · ${scenes}`;
}

// Her line on the card: how she is, before anyone reads the row of ✓ and ✗.
function mood(health) {
  const failing = Object.keys(health).filter((key) => !health[key]);
  const list = !failing.length
    ? lines.statusOk
    : failing.every((key) => key === 'brain')
      ? lines.statusAsleep
      : lines.statusBad;
  return list[Math.floor(Math.random() * list.length)];
}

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
        embeds: [
          buildCard(client, {
            info,
            health,
            footer: statusFooter(publicStatus),
            description: mood(health),
          }),
        ],
        allowedMentions: { parse: [] },
      });
      return;
    }

    let loading = '';
    if (interaction.options.getBoolean('load_models')) {
      const started = Date.now();
      try {
        await Promise.all([warmUp(), warmUpRetrieval()]);
        loading = `Loaded the models in ${((Date.now() - started) / 1000).toFixed(1)}s.`;
      } catch (error) {
        loading = `Couldn't load the models: ${error.message}`;
      }
    }
    const status = await gatherStatus(client);
    const homelab = await homelabReport(homelabConfig(), {
      brainAwake: status.ollama.reachable,
    }).catch((error) => ({
      backup: `🔴 Couldn't check the homelab (${error.message})`,
      ok: false,
    }));
    const [health, info] = await Promise.all([
      gatherHealth(client, { homelab: homelab.ok }),
      loadBuild(),
    ]);
    const footer = statusFooter({
      uptimeMs: client.uptime ?? 0,
      pingMs: Math.round(client.ws.ping),
      scenes: status.scenes.total ?? null,
    });
    const healthy = Object.values(health).every(Boolean);
    await interaction.editReply({
      embeds: [
        buildCard(client, { info, health, footer, description: mood(health) }),
        detailsEmbed(status, { homelab, healthy, note: loading }),
      ],
      allowedMentions: { parse: [] },
    });
  },
};
