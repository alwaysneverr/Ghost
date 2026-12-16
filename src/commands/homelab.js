import {
  SlashCommandBuilder,
  InteractionContextType,
  ApplicationIntegrationType,
  MessageFlags,
} from 'discord.js';
import { isBotAdmin } from '../access.js';
import { homelabConfig } from '../homelab/config.js';
import { loadState } from '../homelab/state.js';
import { lines } from '../homelab/lines.js';
import { formatBackup } from '../homelab/brief.js';
import { briefText, setQuiet } from '../homelab/index.js';
import {
  brainAwake,
  diskFree,
  formatDisk,
  sendMagicPacket,
  waitForBrain,
} from '../homelab/system.js';

async function wake(interaction, config) {
  if (!config.workstation.mac) return interaction.editReply(lines.wakeOff);
  if (await brainAwake()) return interaction.editReply(lines.wakeAlready);
  try {
    await sendMagicPacket(config.workstation.mac, config.workstation.broadcast);
  } catch (error) {
    return interaction.editReply(`Couldn't send the wake-up packet: ${error.message}`);
  }
  console.log(`⏰ Wake-on-LAN sent by ${interaction.user.username}.`);
  await interaction.editReply(lines.wakeSent);
  const seconds = await waitForBrain();
  return interaction.editReply(seconds === null ? lines.wakeTimeout : lines.wakeUp(seconds));
}

async function quiet(interaction, config) {
  const minutes = interaction.options.getInteger('minutes');
  const result = await setQuiet(minutes);
  if (!result) return interaction.editReply(lines.quietNoChannel);
  if (!result.until) return interaction.editReply(result.ended ? lines.quietOff : lines.quietNotOn);
  console.log(`🔕 ${interaction.user.username} muted Kuma for ${minutes} min.`);
  const until = new Intl.DateTimeFormat('en-GB', {
    timeZone: config.brief.timeZone,
    hour: '2-digit',
    minute: '2-digit',
  }).format(result.until);
  return interaction.editReply(lines.quietOn(until));
}

export default {
  data: new SlashCommandBuilder()
    .setName('homelab')
    .setDescription('Homelab controls. Only for whoever runs her.')
    // Hides it from server members. Discord ignores this in DMs and for user installs, so
    // the check in execute() is what actually enforces it.
    .setDefaultMemberPermissions(0)
    .setContexts([
      InteractionContextType.Guild,
      InteractionContextType.BotDM,
      InteractionContextType.PrivateChannel,
    ])
    .setIntegrationTypes([
      ApplicationIntegrationType.GuildInstall,
      ApplicationIntegrationType.UserInstall,
    ])
    .addSubcommand((sub) =>
      sub.setName('wake').setDescription('Wake the workstation (Wake-on-LAN) and wait for Ollama')
    )
    .addSubcommand((sub) => sub.setName('backup').setDescription('The last backup result'))
    .addSubcommand((sub) => sub.setName('disk').setDescription('Free space on the server'))
    .addSubcommand((sub) => sub.setName('brief').setDescription("Preview today's daily brief"))
    .addSubcommand((sub) =>
      sub
        .setName('quiet')
        .setDescription('Mute Kuma down/up posts for planned maintenance (0 unmutes)')
        .addIntegerOption((option) =>
          option
            .setName('minutes')
            .setDescription('How long, up to 240. Anything still down afterwards gets posted.')
            .setMinValue(0)
            .setMaxValue(240)
            .setRequired(true)
        )
    ),

  async execute(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const { client, user } = interaction;
    if (!(await isBotAdmin(client, user.id))) {
      console.warn(`🚫 ${user.username} (${user.id}) tried to use /homelab.`);
      return interaction.editReply(lines.notForYou);
    }

    const config = homelabConfig();
    switch (interaction.options.getSubcommand()) {
      case 'wake':
        return wake(interaction, config);
      case 'backup':
        return interaction.editReply(
          formatBackup(
            loadState().backup,
            Date.now(),
            config.brief.timeZone,
            config.backupMaxAgeMs
          ) ?? lines.noBackup
        );
      case 'disk':
        return interaction.editReply(
          config.diskPaths.length
            ? formatDisk(await diskFree(config.diskPaths), config.diskMinFreePct)
            : 'GHOST_DISK_PATHS is empty.'
        );
      case 'brief': {
        const text = await briefText(config);
        return interaction.editReply(text.length <= 2000 ? text : `${text.slice(0, 1990)}\n…`);
      }
      case 'quiet':
        return quiet(interaction, config);
    }
  },
};
