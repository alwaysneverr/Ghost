import { Events, InteractionContextType, MessageFlags } from 'discord.js';
import { handleRatingButton, isRatingButton } from '../discord/rating.js';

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

const LATE_MS = 2500;
const UNKNOWN_INTERACTION = 10062;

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
    const who = `${name} by ${interaction.user?.username ?? '?'} in ${where(interaction)}`;
    // Discord gives 3 seconds to answer. Arriving this late, the answer would fail with
    // 10062 Unknown interaction, and the cause is upstream: the gateway, or a stuck event
    // loop. One line instead of a doomed reply and its stack trace.
    const age = Date.now() - interaction.createdTimestamp;
    if (age > LATE_MS) {
      console.warn(`⏳ ${who} arrived late by ${(age / 1000).toFixed(1)}s, skipped.`);
      return;
    }
    console.log(`⚡ ${who}`);

    try {
      await command.execute(interaction);
    } catch (error) {
      if (error?.code === UNKNOWN_INTERACTION) {
        console.warn(`⏳ ${who}: Discord's 3 seconds ran out (10062 Unknown interaction).`);
        return;
      }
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
