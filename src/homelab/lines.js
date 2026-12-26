// What she says around homelab facts. Hand-written, not from the model, so it works with
// Ollama's machine off and can't add details that weren't in the notice. Everyone is Nine
// here too, the people who run her included; Captain is Kakeru, never them. One line of a
// list is picked at random each time.

export const lines = {
  // Diun: one new version, or several.
  update: [
    "Heads up, Nine. Somethin' in the homelab's got a new version.",
    "New version's out. Figured you'd wanna know, Nine.",
    'One of your containers is out of date, Nine. Your call.',
  ],
  updates: [
    'A whole pile of new versions came in, Nine. Have fun.',
    "Your containers are fallin' behind, Nine. Here's the list.",
    "Update day, Nine. Don't break anything.",
  ],
  // ntfy messages that aren't urgent: backups, checks, tests.
  relay: [
    "The homelab's sayin' somethin', Nine:",
    'Word from the homelab, Nine:',
    "Passin' this on, Nine:",
  ],
  // Anything urgent (ntfy priority 4-5, a Kuma monitor down). Goes after the facts.
  urgent: [
    "That one's serious, Nine. Go look at it now.",
    'No jokes on this one, Nine. Check it.',
    'Deal with that first, Nine. Everything else can wait.',
  ],
  // Kuma notices that aren't a monitor going down.
  kuma: ["Kuma's got news, Nine:", 'Monitor check-in, Nine:', "Somethin' changed in Kuma, Nine:"],
  // Wallos payments coming up.
  wallos: [
    "Money's goin' out soon, Nine:",
    "Bills incoming, Nine. Don't say I didn't warn ya:",
    "Subscriptions comin' due, Nine:",
  ],

  // The daily brief.
  briefGreeting: [
    "Mornin', Nine. Here's the rundown.",
    "Up already, Nine? Here's today.",
    "Rise and shine, Nine. Rundown's here.",
  ],
  briefEmpty: "Nothin' to report today, Nine. Enjoy the quiet.",
  briefMoved: "It's `/homelab test brief` now, Nine. This one still works for a while.",

  paymentsOff: "Wallos ain't set up. GHOST_WALLOS_URL and GHOST_WALLOS_API_KEY, Nine.",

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

  // /status, /homelab
  notForYou: "Nice try, Nine. That one's not for you.",
  wakeOff: "Wake-on-LAN isn't set up, Nine. GHOST_WS_MAC is empty.",
  wakeAlready: "It's already awake, Nine. The brain's answering.",
  wakeSent: "Kickin' the Ollama machine awake, Nine. Gimme a few...",
  wakeUp: (seconds) => `It's up, Nine. The brain answered after ${seconds}s.`,
  wakeTimeout:
    "Sent the wake-up, but nothin' answered in 3 minutes, Nine. Go check on it yourself.",
  backupOff: "Backup reports come through ntfy, Nine, and that's not set up.",
  noBackup: "No backup's reported in since I started keepin' track, Nine.",
  quietOn: (until) =>
    `Fine, I'll keep quiet about Kuma till ${until}, Nine. Anything still down after that, you'll hear about.`,
  quietOff: "Kuma's back on, Nine. I'll speak up again.",
  quietNotOn: "Wasn't keepin' quiet anyway, Nine.",
  quietNoChannel: "Homelab notices aren't on, Nine, so there's nothin' to mute.",
  // After a /homelab quiet window, when something didn't come back. Goes with the facts.
  stillDown: (names) => `Still down after maintenance: ${names}`,
};
