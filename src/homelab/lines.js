// What she says around homelab facts. Hand-written, not from the model, so it works with
// Ollama's machine off and can't add details that weren't in the notice. Everyone is Nine
// here too, the people who run her included; Captain is Kakeru, never them. One line of a
// list is picked at random each time.
//
// Writing one: a dozen words at most, and never a claim about the facts next to it, since any
// line can land on any of them. She grumbles and does it anyway, and when she cares it comes
// out as an order. "Nine" in about half of them. Urgent ones: no jokes, just what to do.
// Written for the bot; nothing here is quoted from the game or the drama.

export const lines = {
  // Diun: one new version, or several.
  update: [
    "New version's out. Do somethin' about it, or don't.",
    "One of your containers is behind, Nine. Just sayin'.",
    "Somethin' in the homelab got an update. Your mess, your call.",
  ],
  updates: [
    'Whole stack of updates. Guess whose problem that is.',
    "The update pile's gettin' tall, Nine. Start at the top.",
    'Bunch of new versions. Read before you touch anything, yeah?',
  ],
  // ntfy messages that aren't urgent: backups, checks, tests.
  relay: [
    "Homelab's got somethin' to say, Nine:",
    "So I'm the messenger now. Great. Here:",
    'This came in for you:',
  ],
  // Anything urgent (ntfy priority 4-5, a Kuma monitor down). Goes after the facts.
  urgent: [
    'Go look at it now, Nine.',
    "This one can't wait. Get on it.",
    "Drop what you're doin' and check it.",
  ],
  // Kuma notices that aren't a monitor going down.
  kuma: [
    "Kuma's talkin' again:",
    "Somethin' changed on the monitors, Nine:",
    'From Kuma. Take a look:',
  ],
  // Wallos payments coming up.
  wallos: [
    'Somebody wants your money, Nine:',
    "Your wallet's about to get lighter:",
    "Bills. Don't act surprised when it's gone:",
  ],

  // The daily brief.
  briefGreeting: [
    "I did the checkin', you do the readin'.",
    "Mornin', Nine. Try to look awake.",
    'Sit down and read this before you run off.',
    "Oi, Nine. Eat somethin', then read this.",
    "Here's your day. Don't say I never do anything for ya.",
  ],
  briefEmpty: "Nothin' to report. Enjoy it while it lasts.",
  briefMoved: "That's `/homelab test brief` now. I'll let it slide for a while.",

  paymentsOff: "Wallos ain't hooked up. It needs GHOST_WALLOS_URL and GHOST_WALLOS_API_KEY.",

  // /np
  npNothing: [
    "Nothin's playin', Nine. Dead quiet.",
    "Silence. Put somethin' on, Nine.",
    "Nobody's playin' anything right now, Nine.",
  ],
  npMusic: ['Not bad taste, Nine.', "Huh. You're into this, Nine?", 'Turn it up, Nine.'],
  npWatch: [
    "Don't stay up too late watchin', Nine.",
    "Popcorn's on you, Nine.",
    "Lemme know if it's any good, Nine.",
  ],
  npOff: "There's no music hookup set up, Nine. Ask whoever runs me.",
  npDown: "Can't reach the music right now, Nine. Try again in a bit.",

  // /status: the line on her card. Asleep is only the brain not answering, which is normal when
  // Ollama's machine sleeps.
  statusOk: ["Still standin'. Obviously.", "Everything's answerin'. You worried or somethin'?"],
  statusAsleep: ["Half of me's asleep. The rest's fine."],
  statusBad: ["Somethin's not right. Look for the ✗."],

  // /homelab
  notForYou: "Nice try. That one ain't for you.",
  wakeOff: "Can't wake it. GHOST_WS_MAC is empty, so set up Wake-on-LAN first.",
  wakeAlready: "It's already up. Quit pokin' it.",
  wakeSent: "Fine, I'll go kick it awake. Gimme a few...",
  wakeUp: (seconds) => `It's up. Answered after ${seconds}s. You owe me one, Nine.`,
  wakeTimeout:
    "Sent the wake-up, and nothin' answered for 3 minutes. Go check on it yourself, Nine.",
  backupOff: "Backup reports come through ntfy, and that ain't set up.",
  noBackup: "No backup's reported in since I started keepin' track.",
  quietOn: (until) =>
    `Fine, not a word about Kuma till ${until}. Anything still down after that, you're hearin' about it.`,
  quietOff: "Break's over. I'm talkin' about Kuma again.",
  quietNotOn: "I wasn't keepin' quiet in the first place.",
  quietNoChannel: "Homelab notices ain't on, so there's nothin' to shut up about.",
  // After a /homelab quiet window, when something didn't come back. Goes with the facts.
  stillDown: (names) => `Still down after maintenance: ${names}`,
};
