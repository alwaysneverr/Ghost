import { 
  SlashCommandBuilder, 
  InteractionContextType, 
  ApplicationIntegrationType,
  EmbedBuilder,
} from 'discord.js';
 
// Add, remove, or edit your quotes here
const quotes = [
  { text: "Settle down, all of ya. You're gonna give me a headache, and I don't even get those."},
  { text: "Nice pose, Captain. Now try it without your legs shakin'."},
  { text: 'Who put you in charge? Walk behind me and keep up.'},
  { text: "Comin' through! Move it or get flattened!"},
  { text: "They can hear you, y'know. Don't stop, though. It's gettin' good."},
  { text: "Fine, I'll play nice. Don't get used to it."},
];
 
export default {
  data: new SlashCommandBuilder()
    .setName('quote')
    .setDescription('Sends a random Lena quote.')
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
    await interaction.deferReply();
 
    const { text, author } = quotes[Math.floor(Math.random() * quotes.length)];
 
    await interaction.editReply(`"${text}"`);
  },
};