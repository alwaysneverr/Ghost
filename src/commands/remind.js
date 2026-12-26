import {
  SlashCommandBuilder,
  InteractionContextType,
  ApplicationIntegrationType,
  MessageFlags,
} from 'discord.js';
import { createReminder, describeMinutes, MAX_REMINDER_MINUTES } from '../storage/reminders.js';

const MINUTES_PER = { minutes: 1, hours: 60, days: 24 * 60 };

export default {
  data: new SlashCommandBuilder()
    .setName('remind')
    .setDescription('Set a reminder (and get scolded when it rings).')
    .setContexts([
      InteractionContextType.Guild,
      InteractionContextType.BotDM,
      InteractionContextType.PrivateChannel,
    ])
    .setIntegrationTypes([
      ApplicationIntegrationType.GuildInstall,
      ApplicationIntegrationType.UserInstall,
    ])
    .addIntegerOption((option) =>
      option
        .setName('duration')
        .setDescription('How long from now, in minutes unless you pick a unit')
        .setRequired(true)
        .setMinValue(1)
        .setMaxValue(MAX_REMINDER_MINUTES)
    )
    .addStringOption((option) =>
      option
        .setName('reason')
        .setDescription('What do you want to be reminded of?')
        .setRequired(true)
        .setMaxLength(1000)
    )
    .addStringOption((option) =>
      option
        .setName('unit')
        .setDescription('Minutes, hours or days (minutes if you leave it out)')
        .setRequired(false)
        .addChoices(
          { name: 'minutes', value: 'minutes' },
          { name: 'hours', value: 'hours' },
          { name: 'days', value: 'days' }
        )
    ),

  async execute(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const unit = interaction.options.getString('unit') ?? 'minutes';
    const minutes = interaction.options.getInteger('duration') * MINUTES_PER[unit];
    const reason = interaction.options.getString('reason');

    if (minutes > MAX_REMINDER_MINUTES) {
      await interaction.editReply(
        `A month, tops. I ain't keepin' track of your life longer than that.`
      );
      return;
    }

    const created = createReminder(interaction.client, {
      userId: interaction.user.id,
      channelId: interaction.channelId,
      reason,
      minutes,
    });
    if (!created) {
      await interaction.editReply(
        `That's already a pile, Nine. Do some of 'em before you take on more.`
      );
      return;
    }

    const duration = describeMinutes(minutes);
    const registerMumbles = [
      `"${reason}" in ${duration}. Fine, I'll keep track.`,
      `"${reason}" in ${duration}. So I'm your alarm clock now. Great.`,
      `"${reason}" in ${duration}. Forget it after that and it's on you, Nine.`,
    ];

    const chosenRegister = registerMumbles[Math.floor(Math.random() * registerMumbles.length)];
    await interaction.editReply(chosenRegister);
  },
};
