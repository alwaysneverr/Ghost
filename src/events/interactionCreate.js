import { Events, InteractionContextType, MessageFlags } from 'discord.js';
import { handleRatingButton, isRatingButton } from '../rating.js';

// Where a command was used, for the console: names only, never what was typed (the
// message log has that, and keeps grief and crisis out of it).
function where(interaction) {
  if (interaction.guild) {
    const channel = interaction.channel?.name;
    return `${interaction.guild.name}${channel ? ` #${channel}` : ''}`;
  }
  if (interaction.guildId) return `a server she isn't in (${interaction.guildId})`;
  return interaction.context === InteractionContextType.PrivateChannel ? 'a group DM' : 'DMs';
}

export default {
  name: Events.InteractionCreate,

  async execute(interaction) {
    if (isRatingButton(interaction)) {
      try {
        await handleRatingButton(interaction);
      } catch (error) {
        console.error('❌ Could not record a rating:', error);
      }
      return;
    }

    // Suggestions while someone types an option (/reminders cancel offers their own).
    if (interaction.isAutocomplete()) {
      const command = interaction.client.commands.get(interaction.commandName);
      try {
        await command?.autocomplete?.(interaction);
      } catch (error) {
        console.error(`❌ Autocomplete failed for /${interaction.commandName}:`, error);
      }
      return;
    }

    // Slash commands, and "Reply as" on a message's Apps menu.
    if (!interaction.isChatInputCommand() && !interaction.isMessageContextMenuCommand()) return;

    const command = interaction.client.commands.get(interaction.commandName);

    if (!command) {
      console.error(`❌ No command found for: /${interaction.commandName}`);
      return;
    }

    // One line per use, so the journal shows what she's doing, not only what went wrong.
    const name = interaction.isChatInputCommand()
      ? `/${interaction.commandName}`
      : interaction.commandName;
    // Discord gives 3 seconds to answer. Arriving later than that already means a 10062
    // Unknown interaction, and the cause is upstream: the gateway, or a stuck event loop.
    const age = Date.now() - interaction.createdTimestamp;
    const late = age > 2500 ? ` ⏳ arrived ${(age / 1000).toFixed(1)}s after it was sent` : '';
    console.log(
      `⚡ ${name} by ${interaction.user?.username ?? '?'} in ${where(interaction)}${late}`
    );

    try {
      await command.execute(interaction);
    } catch (error) {
      console.error(`❌ Error executing /${interaction.commandName}:`, error);
      const errorMessage = {
        content: `❌ Tch, something went wrong running /${interaction.commandName}. Don't look at me, it's probably Captain's faulty code.`,
        flags: MessageFlags.Ephemeral,
      };
      // Telling them can fail too, e.g. when Discord's 3 seconds to answer ran out. That
      // mustn't escape: an unhandled rejection takes the whole bot down.
      try {
        if (interaction.replied || interaction.deferred) {
          await interaction.followUp(errorMessage);
        } else {
          await interaction.reply(errorMessage);
        }
      } catch (replyError) {
        console.error(
          `❌ Couldn't tell them /${interaction.commandName} failed:`,
          replyError.message
        );
      }
    }
  },
};
