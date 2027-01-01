# Changelog

What changed in each release, newest first. Versions follow [Semantic Versioning](https://semver.org/):
from 1.0.0 on, anything that makes you change something on your side (a command, a setting, a
file's format) waits for a major release. Before 1.0.0, a minor or patch release could still
change behaviour, and those changes are marked **Changed**. Updating a running bot is in
HOSTING.md, step 8.

## 1.2.0 (unreleased)

Pre-releases: 1.2.0-beta.1 (2026-12-25), 1.2.0-beta.2 (2026-12-26),
1.2.0-beta.3 (2026-12-27), 1.2.0-rc.1 (2027-01-01).

If you use the homelab part, check the three defaults under **Changed** before updating. Run
`npm run deploy` once after updating: `/homelab test` is new, and the description of `/homelab wake`
changed. She works without it, but `/homelab test` won't show up.

### Added

- **A release-notes check for Diun updates,** off unless `GHOST_RELEASE_NOTES=true` (it needs
  `GHOST_DOCKER_URL`; HOSTING.md, step 11). She reads the GitHub release notes of every version
  after the running one and flags security 🔴, and breaking changes, migrations and backups 🟡,
  quoting the line that set it off. Images with something urgent come first. It's word matching,
  so "nothing flagged" doesn't mean safe. If the notes can't be read, the notice still goes out
  and says so. She never updates anything herself.
- **Machines that sleep on purpose:** list their Kuma monitors in `GHOST_KUMA_SLEEPERS`, and the
  brief and `/status` say "Asleep" instead of "Down". Empty by default.
- **`scripts/ghost-update.sh`** updates her on a server in one command, with a safety copy and a way
  back (HOSTING.md, step 8).
- **`/homelab test payments`** says whether Wallos answers, and which reminders come next.
- **The likeliest hour of rain** in the brief, when the chance is 30% or more.

### Changed

- **`/homelab brief` is now `/homelab test brief`.** The old name still works, and goes in 2.0.0.
- **The daily brief** leaves out new versions you've already installed (with `GHOST_DOCKER_URL`), and a
  payment it lists no longer gets a separate reminder right after it.
- **Her everyday lines** are rewritten: the brief, homelab notices, `/homelab`, reminders and the line on
  the `/status` card, which now follows her health checks. The facts in them are the same.
- **Homelab defaults that suit any homelab.** Some came from one particular setup. If you relied on
  them, set your own values in `.env` before updating:
  - `GHOST_DISK_PATHS` is only `/`, so list any other disk you want watched;
  - `GHOST_BRIEF_TZ` is the time zone of the machine she runs on;
  - `GHOST_BRIEF_LAT` and `GHOST_BRIEF_LON` have none, and without both there's no weather.
- **Backups** are only expected, and reported as missing, when the ntfy relay is set up.
- **The machine Ollama runs on** is called that in `/homelab` and `/status`, not "the workstation".
- **The example lines in her chat prompt, and the lines `/quote` picks from,** are newly written.
- **Internals, with no change in behaviour:** one module reads every setting (`src/config.js`), the
  homelab runs as an instance with its own state, and `src/` is grouped into `brain/`, `rag/`,
  `storage/` and `discord/`. Local changes to a moved file have to be made again at its new path.

### Fixed

- **Overdue payments** show in the brief as "overdue by 1 day". Once their date passed they were
  left out until Wallos renewed them.
- **The ntfy topic** is no longer printed in her console and journal when the relay connects.
- **A mistyped `GHOST_BRIEF_TZ`** logs a warning and uses the default, instead of throwing at
  startup.
- **Security fixes** in `ws`, the library behind her Discord connection: 8.23.2 to 8.23.4.

## 1.1.0 (2026-12-19)

Pre-release: 1.1.0-beta.1 (2026-12-17), on the server until this release. 1.1.0 is that build
with only the version and docs changed.

Run `npm run deploy` once after updating: `/homelab` and `/np` are new, and `/status` changed.

### Added

- **Homelab notices** in one Discord channel, both off unless set up (HOSTING.md, step 11):
  - a webhook for **Diun**, so new Docker image versions are announced: only the newest tag of
    each image, nothing older than the running tag (with `GHOST_DOCKER_URL`) or than what she
    already announced, linked to the image's own source;
  - a relay for an **ntfy** topic, so backups, SMART alerts and the power watchdog post there
    too.

  Notices are hand-written, not from the model, so they work with Ollama off. Routine ones within
  a minute share a post. Urgent ones (ntfy priority 4-5) go at once, facts first, and can ping a
  role. New settings: `GHOST_UPDATES_CHANNEL_ID`, `GHOST_UPDATES_URGENT_ROLE_ID`,
  `GHOST_UPDATES_BATCH_MS`, `GHOST_WEBHOOK_PORT`, `GHOST_WEBHOOK_HOST`, `GHOST_WEBHOOK_TOKEN`,
  `GHOST_NTFY_URL`, `GHOST_NTFY_TOPIC`, `GHOST_NTFY_MIN_PRIORITY`.

- **Uptime Kuma** alerts by webhook (`POST /kuma`): down is urgent, recovery says for how long.
- **Wallos** payment reminders 7 days and 1 day before (`GHOST_WALLOS_DAYS`), from its API, never
  twice.
- **A daily brief** at 07:00 Asia/Jakarta: weather and US AQI from Open-Meteo, the last backup,
  anything down in Kuma, disk space, new image versions, payments this week.
- **`/homelab`** for whoever runs her: `wake` (Wake-on-LAN, then waits for Ollama), `backup`,
  `disk`, `brief`, and `quiet <minutes>`, which mutes Kuma during maintenance and then says what's
  still down.
- **A low-disk alert**: once when a disk in `GHOST_DISK_PATHS` drops below
  `GHOST_DISK_MIN_FREE_PCT` (10%), checked hourly.
- **A missing-backup warning** in the brief and `/status` when the last backup report is older than
  `GHOST_BACKUP_MAX_AGE_DAYS` (8).
- **Gateway logging**: a line when the connection to Discord drops, reconnects, resumes (with how
  many missed events were replayed) or errors, and when the event loop stalls. A command that
  arrives too late to answer is skipped with one line, instead of a 10062 stack trace.
- **`/np`**: what's playing on Navidrome or Jellyfin, only for the accounts in `GHOST_NP_USERS`.

Settings for all of these are in HOSTING.md step 11 and `.env.example`; each part is off until
its settings are there.

### Changed

- **`/status` is for everyone now,** as a card: her version and the commit she runs (linked, with
  its subject and age), who runs her, a ✓/✗ health row (Discord, brain, memory, script), uptime,
  latency and scenes, with her avatar and banner from Discord. Whoever runs her gets it privately,
  with 🏠 homelab in the health row and a green or amber **Details** card in place of the text
  report.
- **`/about`** shows the same card above what happens to people's messages.
- **Who runs her** is cached, refreshed in the background every 3 hours so no command waits on it,
  the last answer is used if Discord can't be asked, and `GHOST_ADMIN_IDS` adds people by Discord
  user ID.

### Security

- **discord.js's undici 6.29.2 and ws 8.23.2,** for npm audit's high findings (a TLS check that
  could be skipped, request desync, and several denial-of-service bugs). Both only talk to Discord.

## 1.0.0 (2026-12-15)

The first stable release, after a month running 24/7. It was prepared as 0.9.3 and never released
under that number, so everything since 0.9.2 is listed here.

Run `npm run deploy` once after updating: there's a new command.

### Changed

- **The message log is kept for 90 days by default.** Before, it was kept forever unless
  `MESSAGE_LOG_DAYS` was set. On the first start after updating, entries in `messages.jsonl` older
  than 90 days are deleted. To keep them, set `MESSAGE_LOG_DAYS=0` (keep everything) or a longer
  period first. `conversations.jsonl`, the training data, isn't affected.

### Added

- `/about`: tells people, privately, who she is and what happens to what they send her (logging,
  training data, memory, how long things are kept). It's built from the settings in use.
- A limit on replies per person: 8 a minute by default (`RATE_LIMIT_PER_MINUTE`; 0 turns it off).
  Over it, she says to slow down once a minute and otherwise stays quiet.
- One console line per command use, like `⚡ /ping by ana in My Server #general`, so `journalctl`
  shows what she's doing.
- `.env.example`, listing every setting with its default.
- CI: lint and tests on every push and pull request, from a clean install on Node 22 and 24.
- A LICENSE file (ISC, as `package.json` already said) and a fan-project notice in the README.

### Fixed

- HOSTING.md now says correctly what her console shows, including messages.

### Internal

- Her Discord status text and emoji moved from `ready.js` into `character.js`.
- `package.json` is marked private and names its author.

## 0.9.2 (2026-11-06)

### Added

- Ollama outage DMs go to the team's accepted admins as well as the owner.

### Fixed

- **Reply as Ghost** knows the message was probably said to someone else, unless it @mentions
  her, uses her name or replies to her. She butts in instead of answering it as if it were to
  her.
- **Reply as Ghost** gets the conversation around the message where she can read the channel:
  the 8 messages before it, and the one it replies to.

## 0.9.1 (2026-11-05)

### Added

- If Ollama doesn't answer, she replies with an in-character offline line, and the owner gets one
  DM when it stops and one when it's back (`OLLAMA_ALERTS=false` turns those off).
- Her caretaking side, paraphrased from the official ASMR drama.

### Fixed

- Every request to Ollama has a time limit (`OLLAMA_TIMEOUT_MS`, 60 seconds), so nobody waits
  on "typing…" for minutes.
- Messages in the same channel are answered one at a time, in order.
- "Typing…" keeps showing until the reply is ready.
- A command that fails after Discord's 3-second window can't crash the bot, and stray errors are
  logged instead of stopping it.
- She logs out on `systemctl stop` or `restart`, so she goes offline straight away.
- `npm run index` skips folders in `data/scripts/` instead of crashing on them.

## 0.9.0 (2026-11-04)

The first tagged release, for a live trial on a Debian machine (HOSTING.md).

- She chats in DMs and when @mentioned, in character, grounded in the *9-nine-* script through
  RAG, with a local Ollama model.
- `/ask` and Reply as Ghost for places she can't read, like group DMs.
- She remembers a few facts per person (`/memory`), keeps reminders (`/remind`, `/reminders`),
  and passes messages on (`/tell`, `/dm`, `/echo`).
- Grief and crisis get a separate, careful reply, and stay out of the logs and training data.
- 👍/👎 ratings, and scripts that turn them and the game script into fine-tuning data.
- Evals for habits, follow-ups, story facts, spoilers and grief.
- Dependencies are locked with `package-lock.json`.
