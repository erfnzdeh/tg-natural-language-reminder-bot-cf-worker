# tg-natural-language-reminder-bot-cf-worker

A Telegram reminder bot that understands plain sentences. You write `call mom tomorrow at 5pm` or `standup every weekday at 9:30` and it reminds you then, with snooze buttons when it does. It reads English and Persian (with the Jalali calendar), and it does that with regular expressions, not a language model.

It's a rebuild of the reminder side of [@SkeddyBot](https://t.me/SkeddyBot): reminders, repeating reminders and snooze, nothing else. It runs on Cloudflare's free tier (one Worker, one D1 database and a cron trigger), so there's no server to look after. [docs/skeddy-analysis.md](docs/skeddy-analysis.md) has what I found out about Skeddy and how 189 test phrases compare.

## Using it

**Make a reminder.** Send it in your own words. The time can go anywhere in the message:

- `in 20 min stretch`
- `remind me to call the dentist tomorrow at 10am`
- `pay rent on the last day of the month`
- `water the plants every Sunday at 1pm`
- `every 30 minutes from 9 to 17 drink water`
- `فردا ساعت ۱۰ صبح به مامان زنگ بزن`

If there's no time in it, the bot asks when, with a few quick choices. If the time has already passed, it offers the same time tomorrow. When it had to guess (`next Friday`, or `at 7` without am or pm), the confirmation has a button for the other reading. A question never gets in the way: send a new reminder instead of answering and the bot makes that one. Send `/formats` for everything it understands.

**When it arrives,** it quotes the message you wrote. Tap a snooze button (15 min, 1 hour and 3 hours by default, plus **This evening** or **Tomorrow** when they fit) or **Other time** and type any time. A repeating reminder has **Skip next** and **Pause** instead, and moves on to its next time by itself. **Done** clears the buttons.

**Change it.** Edit your original message and the reminder follows. Reply to any of the bot's messages about a reminder with a new time to move it. The confirmation has buttons to change the time, rename and delete (Undo, until it first goes off). Giving a repeat a new time of day keeps its days. The newest message about a reminder is the one kept up to date, and older ones point to it.

| Command | What it does |
| --- | --- |
| `/list` | Your reminders by day (today, tomorrow, later, paused), with a button for each |
| `/remind text and time` | A new reminder. In groups this (or `/add`) is how you make one |
| `/formats` | The times, dates and repeats it understands |
| `/timezone` | Change your time zone: a city, an offset like `+03:30`, or just your current time |
| `/settings` | Language, 12 or 24 hour clock, date order, default time, snooze buttons |
| `/language` | Switch between English and Persian |
| `/cancel` | Stop a question the bot is asking |
| `/help` | A short version of this section |

**Groups.** Add the bot to a group and use `/remind` or `/add`. The reminder goes to the whole group. It also answers replies to its own messages there, and ignores everything else.

### What it understands

| Kind | Examples |
| --- | --- |
| From now | in 20 min, in 2h30m, in an hour and a half, in twenty five minutes, 10 minutes later |
| Clock | at 7, at 7pm, 19:30, 7.30pm, noon, midnight, half past 8, quarter to 9, 9 to 5 (goes off at 9) |
| Days | today, tonight, tomorrow morning, day after tomorrow, on Friday, next Monday, Friday after next, this weekend |
| Dates | Dec 25, 25 December 2027, on the 15th, 25.12, 12/25, 2027-01-05, end of the month |
| Repeats | every 10 minutes, every day at 9, every weekday, every Mon and Thu at 18:00, every other week, every month on the 1st, every last day of the month, every year on March 5, yearly |
| Limits | every 30 min from 9 to 17, every 10 minutes until 5, every hour starting at 9, every day until Friday, daily for 2 weeks, every Friday starting next week, every day except Sunday |
| Persian | ۲۰ دقیقه دیگه, فردا ساعت ۱۰ صبح, پنجشنبه عصر, هر روز ساعت ۸, هر شنبه و سه‌شنبه, ۱۵ دی, هر ماه ۱ام |

A few rules decide the unclear cases. A day without a time uses your default time (9:00 unless you change it), and the confirmation says so. Morning is 9:00, noon 12:00, afternoon 15:00, evening 19:00 and night 21:00, and `tonight at 1` is after midnight. A number right after a day is the hour: `tomorrow 10`, `friday 18`, `فردا ۱۰`. An hour without am or pm is the next one coming up, except that 1 to 6 means the afternoon first, and the confirmation offers the other half of the day. `next Friday` is the Friday of next week, with a button for the coming one. Before 4 AM, `tomorrow` means the day that's about to start, since you haven't slept yet. To try a phrase without Telegram:

```bash
node scripts/try.ts "dentist next Friday at 6pm" --tz Europe/London
```

## Set up your own

You need a Telegram account, a free [Cloudflare account](https://dash.cloudflare.com/sign-up), and a recent Node.js (22.23+, 24.22+ or 26.12+).

### 1. Create the bot

Talk to [@BotFather](https://t.me/BotFather). Send `/newbot`, then pick a name and a username (it has to end in `bot`). BotFather replies with a token. Save it, and keep it private: anyone who has it controls your bot.

These are optional:

| Send | What it's for |
| --- | --- |
| `/setuserpic` | A profile picture |
| `/setabouttext` | The short text on the bot's profile |
| `/setdescription` | The text shown in an empty chat with the bot |
| `/setjoingroups` | **Disable** if you don't want it added to groups |

Leave group privacy on. The bot only needs commands and replies to its own messages, which Telegram sends it either way. Skip `/setcommands` too, because step 5 fills in the command menu in English and Persian.

### 2. Get the code and create the database

```bash
git clone https://github.com/erfnzdeh/tg-natural-language-reminder-bot-cf-worker.git
cd tg-natural-language-reminder-bot-cf-worker
npm install
npx cf auth login
npx cf d1 create --name tg-reminder-bot
```

The last command prints the new database's id. You need it next.

### 3. Put in your own values

The values in `cloudflare.config.ts` are mine (they run [@outofmilkbot](https://t.me/outofmilkbot)), so replace these three:

| Setting | Your value |
| --- | --- |
| `DB` → `id` | The database id from step 2 |
| `BOT_USERNAME` | Your bot's username, without the `@` |
| `DEFAULT_TZ` | The time zone for people whose Telegram language doesn't suggest one, such as `Europe/Berlin` |

Then create a file called `.secrets.json` (git already ignores it) with your bot token and a long random string. `openssl rand -hex 32` makes a good one.

```json
{
  "BOT_TOKEN": "<YOUR_TOKEN>",
  "WEBHOOK_SECRET": "<YOUR_RANDOM_STRING>"
}
```

### 4. Deploy

```bash
npx cf d1 migrations apply <YOUR_DATABASE_ID>
npx cf deploy --secrets-file .secrets.json
```

Your Worker now has an address like `https://tg-reminder-bot.<your-subdomain>.workers.dev`. Open it in a browser, and it should say it's running.

### 5. Connect Telegram to it

```bash
curl -X POST -H "x-setup-key: <YOUR_RANDOM_STRING>" https://tg-reminder-bot.<your-subdomain>.workers.dev/setup
```

This points your bot at the Worker and fills in its command menu. Now send it `in 2 minutes test`.

## Changing things later

- **Code or config:** run `npx cf deploy`. The secrets stay on the Worker.
- **Token or webhook secret:** if your token leaks, send `/revoke` to BotFather for a new one. Update `.secrets.json`, deploy with `--secrets-file .secrets.json`, and repeat step 5.
- **Command menu:** edit the lists in `src/index.ts`, deploy, and repeat step 5.
- **Database changes:** add a new file in `migrations/` and apply it as in step 4.

## A spare username (optional)

`redirect/` is a second, tiny Worker for a backup username. It answers every private message with "Please use @yourbot instead" and a button that opens the real bot, straight from the webhook response, so it costs nothing beyond one request per message. Mine runs on @outofmilk_bot. To use it, create the second bot with BotFather, set `TARGET` in `redirect/cloudflare.config.ts` to your main bot's username, then:

```bash
cd redirect
npm install
npx cf deploy --secrets-file <its-secrets-file>.json
curl -X POST -H "x-setup-key: <ITS_RANDOM_STRING>" https://outofmilk-redirect.<your-subdomain>.workers.dev/setup
```

The secrets file has the same two keys as in step 3, with the second bot's token.

## If something doesn't work

- **The bot doesn't reply:** open `https://api.telegram.org/bot<YOUR_TOKEN>/getWebhookInfo`. The `url` should be your Worker's address ending in `/webhook`, and `last_error_message` usually says what went wrong.
- **Reminders arrive at the wrong hour:** check `/timezone`. The bot guesses from your Telegram language at first, and falls back to `DEFAULT_TZ`.
- **Reminders don't arrive at all:** look for the cron trigger in the Worker's settings on the Cloudflare dashboard. To run one delivery round by hand: `curl -X POST -H "x-setup-key: <YOUR_RANDOM_STRING>" https://tg-reminder-bot.<your-subdomain>.workers.dev/tick`.
- **Someone blocked the bot:** their reminders stop and wait. They start again when that person writes to the bot.

Errors also land in the Worker's logs on the Cloudflare dashboard.

## How it works

Telegram sends each message, edit and button press to the Worker at `/webhook`, with a secret header the Worker checks. The parser turns the text into a title and either one time or a repeat rule, and the reminder goes into D1 with its next time.

A cron trigger runs the Worker once a minute. Each run takes the reminders due before the next run, marks them as taken in one batch (so an overlapping run can't send them twice), then waits for each one's exact second and sends it. Waiting doesn't use CPU time, so reminders arrive on the second they're set for, not just in the right minute. Repeats move to their next time, worked out in the person's time zone, so daylight saving changes don't shift them. A send that fails is retried a minute later.

The parts: `src/parse.ts` is the language parser, `src/recur.ts` finds the next time of a repeat, `src/bot.ts` handles messages and buttons, `src/deliver.ts` sends what's due, `src/db.ts` has the queries and `src/telegram.ts` the Telegram client. The tables are in `migrations/`.

### Does it really fit in the free tier?

| Resource | Free limit | What the bot uses |
| --- | --- | --- |
| Worker requests | 100,000 a day | One per message or button press, plus 1,440 cron runs |
| CPU time | 10 ms per request | Parsing a message takes well under 1 ms |
| Subrequests | 50 per request | Each run sends up to 24 reminders itself (a reminder's first send also updates its confirmation) and hands the rest to more runs of itself |
| D1 rows read | 5 million a day | A handful per message and per reminder sent |
| D1 rows written | 100,000 a day | About 2 per reminder sent and 1 to 3 per message |
| D1 storage | 500 MB per database | A few hundred bytes per reminder |

Rows written is the limit you'd reach first: roughly 30,000 reminders sent a day, which is plenty for yourself, your family and a few groups. Telegram itself allows about 30 messages a second from one bot, and 20 a minute into one group. Each chat can make 300 reminders a day, so one runaway script can't use up the budget. If you do hit a Cloudflare limit, the bot pauses until it resets at midnight UTC, and anything missed is sent when it comes back (a repeat skips to its next time instead of firing many times).

## Working on the code

```bash
cp .dev.vars.example .dev.vars
npm test
npm run typecheck
```

The tests run the parser against about 170 phrases and walk through the bot's flows with a local SQLite stand-in for D1 and a fake Telegram API, so they never touch a real bot.

## License

[MIT](LICENSE). Use it, change it, and make it your own.
