import {
  SlashCommandBuilder,
  InteractionContextType,
  ApplicationIntegrationType,
  MessageFlags,
} from 'discord.js';
import { homelabConfig } from '../homelab/config.js';
import { lines } from '../homelab/lines.js';
import { nowPlaying, formatNowPlaying } from '../homelab/np.js';

export default {
  data: new SlashCommandBuilder()
    .setName('np')
    .setDescription("What's playing on the homelab right now")
    .setContexts([
      InteractionContextType.Guild,
      InteractionContextType.BotDM,
      InteractionContextType.PrivateChannel,
    ])
    .setIntegrationTypes([
      ApplicationIntegrationType.GuildInstall,
      ApplicationIntegrationType.UserInstall,
    ]),

  async execute(interaction) {
    const { np } = homelabConfig();
    if (!np.navidrome && !np.jellyfin) {
      return interaction.reply({ content: lines.npOff, flags: MessageFlags.Ephemeral });
    }
    await interaction.deferReply();
    const { items, failed } = await nowPlaying(np);
    return interaction.editReply({
      content: failed ? lines.npDown : formatNowPlaying(items),
      allowedMentions: { parse: [] },
    });
  },
};
