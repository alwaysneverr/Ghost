import {
  SlashCommandBuilder,
  InteractionContextType,
  ApplicationIntegrationType,
  MessageFlags,
} from 'discord.js';
import { character } from '../brain/character.js';
import { MESSAGE_LOG_DAYS } from '../storage/logger.js';
import { MEMORY_ENABLED } from '../brain/memory.js';
import { HISTORY_MAX_AGE_HOURS } from '../storage/store.js';
import { buildCard, gatherHealth, loadBuild } from '../discord/card.js';

// What happens to what people send her, in plain words, from the settings actually in
// use, so it can't drift from what the bot does. People should be able to find this out
// without asking whoever runs her.
export function aboutText() {
  const kept = MESSAGE_LOG_DAYS
    ? `kept for ${MESSAGE_LOG_DAYS} days`
    : 'kept until whoever runs me deletes them';
  return [
    `Name's ${character.name}. I'm a bot playing Ghost from *9-nine-*, run by a fan on their own computer, with a model that runs there too. Nothing you say goes to some AI company. Here's what happens to it, since you asked:`,
    '',
    `- **What you send me is logged.** DMs, @mentions, \`/ask\` and "Reply as" are saved on that computer with my replies, ${kept}. Messages in a server that don't involve me aren't.`,
    '- **"Reply as" reads the room.** I read the few messages around the one I answer, to follow along. Those are read, not saved.',
    "- **My replies are kept as possible training data,** with what they answered, and that isn't deleted on a timer. Only the ones someone rates 👍 or 👎 actually get used to train me.",
    MEMORY_ENABLED
      ? '- **I remember a few things you tell me about yourself,** to bring up later. `/memory show` lists them and `/memory forget` wipes them.'
      : "- **I don't keep anything about you between conversations.**",
    `- **Conversations fade.** I forget a conversation ${HISTORY_MAX_AGE_HOURS} hours after it goes quiet.`,
    "- **Rough days stay private.** If you're grieving or in crisis, your words aren't written to the log, and none of it is used for training.",
    '',
    'Got a problem with any of that, take it up with whoever runs me. Not my department.',
  ].join('\n');
}

export default {
  data: new SlashCommandBuilder()
    .setName('about')
    .setDescription('Who she is, and what happens to what you send her.')
    .setContexts([
      InteractionContextType.Guild,
      InteractionContextType.BotDM,
      InteractionContextType.PrivateChannel,
    ])
    .setIntegrationTypes([
      ApplicationIntegrationType.GuildInstall,
      ApplicationIntegrationType.UserInstall,
    ]),

  // Deferred first: the card's health checks can take a few seconds (Ollama asleep).
  async execute(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const [health, info] = await Promise.all([gatherHealth(interaction.client), loadBuild()]);
    await interaction.editReply({
      content: aboutText(),
      embeds: [buildCard(interaction.client, { info, health })],
      allowedMentions: { parse: [] },
    });
  },
};
