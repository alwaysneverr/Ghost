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
import { briefText } from '../homelab/index.js';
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
    .addSubcommand((sub) => sub.setName('brief').setDescription("Preview today's daily brief")),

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
          formatBackup(loadState().backup, Date.now(), config.brief.timeZone) ?? lines.noBackup
        );
      case 'disk':
        return interaction.editReply(
          config.diskPaths.length
            ? formatDisk(await diskFree(config.diskPaths))
            : 'GHOST_DISK_PATHS is empty.'
        );
      case 'brief': {
        const text = await briefText(config);
        return interaction.editReply(text.length <= 2000 ? text : `${text.slice(0, 1990)}\n…`);
      }
    }
  },
};
