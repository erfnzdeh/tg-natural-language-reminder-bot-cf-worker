# How @SkeddyBot works, and what this bot does differently

This is what I learned about [Skeddy](https://skeddy.me/) before rebuilding its reminder part on Cloudflare's free tier. Everything here comes from its website and from about 300 messages I sent the bot from my own account in December 2026 (time zone Asia/Tehran). I deleted every test reminder afterwards.

## What Skeddy is

Skeddy is a free Telegram bot (no premium tier, supported on Patreon) that has been running since 2016. The site claims over 10,000 monthly users and over a million reminders sent a month; the bot's profile showed 21,423 users when I looked. The website is one page (English, plus a Russian copy) with four features:

1. **Just say it.** Plain sentences become reminders, with no fixed format.
2. **Any schedule.** Repeats are set up in a Telegram Mini App: intervals, weekdays, days of the month or year, and a date range.
3. **Snooze.** When a reminder arrives you pick when to hear about it again.
4. **Check it off.** A reminder can be saved as a task instead, which waits in a list until you mark it done.

Setup is four steps: start the bot, set time zone and language (in the Mini App), write a reminder, then snooze, repeat or finish it when it arrives. In groups you add the bot and use `/add`; the reminder goes to the whole group.

This rebuild keeps reminders, repeats and snooze. It drops tasks and the Mini App, as planned.

## The bot itself

**Commands:** `/start`, `/list`, `/help`, `/formats`, `/settings`, `/export`, `/cancel`, plus hidden help pages for reminder types and schedules, and `/miniapp`.

**Settings in chat:** time zone (a short list of popular cities, then every zone grouped by region), which languages it should parse (English and Russian on by default, others can be turned on), the interface language, and whether new items are reminders or tasks.

**Creating:** the confirmation shows only the time, not the text. Tapping it opens a view with the text, the next time and the schedule, and buttons to edit, delete (with an undo) and open the Mini App. If a message has no time, Skeddy asks for one.

**When it fires:** the message has snooze buttons for 15 min, 30 min, 1 hour, 3 hours and 1 day, plus "Enter time" and "Open". After a snooze it says how long until it comes back. Tasks are re-sent weekly while still open.

**Limits:** about 100 new reminders a day per user. Deleted ones still count. When you're over, it still parses the message and then refuses, so a message that has no time in it still gets "When should I remind you?" while one with a time gets the limit message. I used that difference to keep testing recognition after I hit the limit (marked "understood a time; daily limit hit" in the table below).

## How the parsing behaves

Skeddy is not an LLM, and it shows: it finds known patterns anywhere in the sentence, takes them out, and keeps what's left as the text. That works well for most everyday sentences. What I saw:

**It gets right:**
- Offsets in minutes and hours, exact to the second: `in 20 min`, `in 2h`, `in half an hour`, `in an hour and a half`, `10 minutes later`.
- Clock times in most spellings: `at 7pm`, `19:30`, `7.30pm`, `noon`, `half past 8`, `quarter to 9`, `5 pm`, `@ 9pm`.
- Days and dates: `tomorrow`, `day after tomorrow`, weekday names, `next Monday`, `this weekend`, `the 25th`, `Dec 25`, `25 December`, `25/12`, `12/25`, `2027-01-05`, `25.12.2027`, `end of the month`.
- Repeats: `every 10 minutes`, `every hour`, `every day at 9`, `every weekday`, `every Monday and Wednesday`, `every month on the 1st`, `every 1st of the month`, `every year on March 5`, `every 2 weeks`, `every other day`, `every day except Sunday`, `every 30 minutes from 9 to 17`, `every day for a week`.
- Time first or text first, on one line or two, any capitalization. It capitalizes the text after `Remind me to`.
- Russian works as well as English.

**Defaults it picks:**
- A day without a time is 12:00, including `in 2 days`, `in a week` and `next month`. Minute and hour offsets keep the current time.
- Morning is 9:00, afternoon 15:00, evening 20:00.
- A bare hour is the next one coming up: `meet at 5` sent before dawn is 5 AM, and `at 7` late in the evening is 7 AM tomorrow.
- `next Friday` is the Friday of next week, not the coming one.

**It gets wrong or doesn't know:**
- `tonight`, `13pm`, `today at 1am` (in the past), `25.12` without a year, `Feb 30`, `March 1 2020`.
- Word numbers above ten: `five minutes` works, `twenty minutes` doesn't, and `twenty five minutes` looks like 5 minutes.
- Repeats it can't type: `yearly`, `every 1 minute`, `every 30 seconds`, `every 2 days at 8am`, `every 6 months`, `every 2 years`, `starting next week`, `until Friday`.
- Negative and zero offsets (`in -5 minutes`, `in 0 minutes`).
- Persian, entirely.
- Left-over words in the text: `dentist on the weekend` keeps "dentist on the", `at the end of the month` leaves "dentist at", `Friday after next` leaves "dentist after next" (and picks this Friday), `in 2 weeks on Monday` keeps "in 2 weeks" and picks next Monday.
- `this Wednesday` sent on a Thursday becomes next week's Wednesday, and `next week` or `next month` near midnight is counted from the server's UTC date, not yours.

## How this bot does it

The same idea, done more carefully, in about a thousand lines of regular expressions with no model behind them (`src/parse.ts`):

1. **Normalize.** Lower-case, Persian and Arabic digits to ASCII, Arabic letters to Persian, the zero-width non-joiner to a space. Every change keeps the length, so positions still point into the original message.
2. **Find components.** About seventy patterns each produce a typed piece with its position: an offset (`in 20 min`), a clock time, a part of day, a date, a repeat rule, a window (`from 9 to 17`), `until`, `starting`, `except`, `for 2 weeks`.
3. **Resolve overlaps.** Longer matches win; equal lengths go by priority. So `every Monday at 9` is one repeat plus one time, not three loose pieces.
4. **Build the time.** The pieces combine into a one-off time or a rule (unit, interval, times of day, weekdays, days of the month, window, start, end, calendar). The next occurrence is worked out in your time zone, so daylight saving changes don't move a 9:00 reminder.
5. **Make the text.** Whatever wasn't used, minus filler like `remind me to`, `at`, `on` and stray commas. A date that doesn't exist (`Feb 30`) stays in the text, since it probably wasn't a date.

Parsing takes about 0.07 ms once warm. The first Persian message after a cold start used to take 68 ms because V8 compiles Unicode property classes slowly; using explicit letter ranges and parsing two samples while the Worker starts brought it under 20 ms, inside the free plan's startup allowance.

Beyond what Skeddy does, it handles `tonight`, word numbers up to ninety-nine, `yearly`, `every 2 days at 8am`, `every 6 months`, `starting next week`, `until Friday`, `Friday after next`, `in 2 weeks on Monday`, `25.12` without a year, and Persian with the Jalali calendar (`۱۵ دی`, `هر ماه ۱ام`, `هر سال ۱ فروردین`). Editing your message changes the reminder, and replying to any of the bot's reminder messages with a time moves it.

It differs from Skeddy on purpose in a few places:

| Case | Skeddy | This bot |
| --- | --- | --- |
| A day with no time | 12:00 | 9:00, and you can change it in /settings |
| Evening | 20:00 | 19:00 (night is 21:00) |
| A bare hour from 1 to 6 | the next one, often AM | PM first (`meet at 5` is 17:00), 7 to 11 still the next one |
| `this Wednesday` on a Wednesday | next week | today |
| `13pm` | not a time | 13:00 |
| `every 30 seconds` | not understood | every minute (the shortest repeat, since the cron runs once a minute) |
| Russian | yes | no |

## Side by side

Every phrase below was sent to Skeddy; the right two columns are what this bot's parser makes of the same message at the same moment. Times are Asia/Tehran. Rows marked "daily limit hit" were understood by Skeddy but refused, so their result isn't known. Skeddy's times for day-level phrases are 12:00 where this bot uses its 9:00 default, so those rows differ only in the hour.

| Message | Skeddy: text | Skeddy: time | This bot: text | This bot: time |
| --- | --- | --- | --- | --- |
| stretch in 20 min | stretch | Dec 17, 2026, 12:04 AM | stretch | Dec 17, 2026, 12:04 AM |
| stretch in 20m | stretch | Dec 17, 2026, 12:04 AM | stretch | Dec 17, 2026, 12:04 AM |
| stretch in 2h | stretch | Dec 17, 2026, 1:44 AM | stretch | Dec 17, 2026, 1:44 AM |
| stretch in 2 hours | stretch | Dec 17, 2026, 1:44 AM | stretch | Dec 17, 2026, 1:44 AM |
| stretch in an hour | stretch | Dec 17, 2026, 12:44 AM | stretch | Dec 17, 2026, 12:44 AM |
| stretch in half an hour | stretch | Dec 17, 2026, 12:14 AM | stretch | Dec 17, 2026, 12:14 AM |
| stretch in a minute | stretch | Dec 16, 2026, 11:46 PM | stretch | Dec 16, 2026, 11:46 PM |
| stretch in 1.5 hours | stretch | Dec 17, 2026, 1:15 AM | stretch | Dec 17, 2026, 1:15 AM |
| stretch in 1 hour 30 minutes | stretch | Dec 17, 2026, 1:15 AM | stretch | Dec 17, 2026, 1:15 AM |
| stretch in 1h30m | stretch | Dec 17, 2026, 1:15 AM | stretch | Dec 17, 2026, 1:15 AM |
| stretch in 2 days | stretch | Dec 18, 2026, 12:00 PM | stretch | Dec 18, 2026, 9:00 AM |
| stretch in a week | stretch | Dec 23, 2026, 12:00 PM | stretch | Dec 23, 2026, 9:00 AM |
| stretch in 3 weeks | stretch | Jan 6, 2027, 12:00 PM | stretch | Jan 6, 2027, 9:00 AM |
| stretch in a month | stretch | Jan 16, 2027, 12:00 PM | stretch | Jan 16, 2027, 9:00 AM |
| stretch in a year | stretch | Dec 16, 2027, 12:00 PM | stretch | Dec 16, 2027, 9:00 AM |
| stretch in 6 days and 12 hours | stretch | Dec 23, 2026, 11:46 AM | stretch | Dec 23, 2026, 11:46 AM |
| stretch after 10 minutes | stretch | Dec 16, 2026, 11:57 PM | stretch | Dec 16, 2026, 11:57 PM |
| stretch 10 minutes later | stretch | Dec 16, 2026, 11:57 PM | stretch | Dec 16, 2026, 11:57 PM |
| stretch in a couple of hours | stretch | Dec 17, 2026, 1:47 AM | stretch | Dec 17, 2026, 1:47 AM |
| stretch in a few minutes | stretch | Dec 16, 2026, 11:50 PM | stretch | Dec 16, 2026, 11:50 PM |
| stretch in 30 seconds | stretch | Dec 16, 2026, 11:48 PM | stretch | Dec 16, 2026, 11:48 PM |
| stretch in 90 minutes | stretch | Dec 17, 2026, 1:18 AM | stretch | Dec 17, 2026, 1:18 AM |
| stretch in 2 mins | stretch | Dec 16, 2026, 11:50 PM | stretch | Dec 16, 2026, 11:50 PM |
| stretch in 3 hrs | stretch | Dec 17, 2026, 2:48 AM | stretch | Dec 17, 2026, 2:48 AM |
| stretch in five minutes | stretch | Dec 16, 2026, 11:53 PM | stretch | Dec 16, 2026, 11:53 PM |
| stretch in twenty minutes | (no time found) |  | stretch | Dec 17, 2026, 12:08 AM |
| stretch in ten days | stretch | Dec 26, 2026, 12:00 PM | stretch | Dec 26, 2026, 9:00 AM |
| dinner at 7pm | dinner | Dec 17, 2026, 7:00 PM | dinner | Dec 17, 2026, 7:00 PM |
| dinner at 7 | dinner | Dec 17, 2026, 7:00 AM | dinner | Dec 17, 2026, 7:00 AM |
| dinner at 19:30 | dinner | Dec 17, 2026, 7:30 PM | dinner | Dec 17, 2026, 7:30 PM |
| dinner at 7.30pm | dinner | Dec 17, 2026, 7:30 PM | dinner | Dec 17, 2026, 7:30 PM |
| dinner at 7:30 | dinner | Dec 17, 2026, 7:30 AM | dinner | Dec 17, 2026, 7:30 AM |
| dinner 7pm | dinner | Dec 17, 2026, 7:00 PM | dinner | Dec 17, 2026, 7:00 PM |
| dinner at noon | dinner | Dec 17, 2026, 12:00 PM | dinner | Dec 17, 2026, 12:00 PM |
| dinner at midnight | dinner | Dec 17, 2026, 12:00 AM | dinner | Dec 17, 2026, 12:00 AM |
| dinner 19:30 | dinner | Dec 17, 2026, 7:30 PM | dinner | Dec 17, 2026, 7:30 PM |
| dinner at 7 in the evening | dinner | Dec 17, 2026, 7:00 PM | dinner | Dec 17, 2026, 7:00 PM |
| dinner at 7 in the morning | dinner | Dec 17, 2026, 7:00 AM | dinner | Dec 17, 2026, 7:00 AM |
| dinner at 7 p.m. | dinner | Dec 17, 2026, 7:00 PM | dinner | Dec 17, 2026, 7:00 PM |
| dinner at 0730 | dinner | Dec 17, 2026, 7:30 AM | dinner | Dec 17, 2026, 7:30 AM |
| dinner at 1930 | dinner | Dec 17, 2026, 7:30 PM | dinner | Dec 17, 2026, 7:30 PM |
| dinner at 13pm | (no time found) |  | dinner | Dec 17, 2026, 1:00 PM |
| dinner at 25:00 | (no time found) |  | dinner at 25:00 | (no time found) |
| dinner at 7am | dinner | Dec 17, 2026, 7:00 AM | dinner | Dec 17, 2026, 7:00 AM |
| gym tomorrow | gym | Dec 17, 2026, 12:00 PM | gym | Dec 17, 2026, 9:00 AM |
| gym tomorrow at 9 | gym | Dec 17, 2026, 9:00 AM | gym | Dec 17, 2026, 9:00 AM |
| gym tomorrow morning | gym | Dec 17, 2026, 9:00 AM | gym | Dec 17, 2026, 9:00 AM |
| gym tomorrow evening | gym | Dec 17, 2026, 8:00 PM | gym | Dec 17, 2026, 7:00 PM |
| gym tomorrow afternoon | gym | Dec 17, 2026, 3:00 PM | gym | Dec 17, 2026, 3:00 PM |
| gym tonight | (no time found) |  | gym | Dec 16, 2026, 9:00 PM |
| gym this evening | gym | Dec 17, 2026, 8:00 PM | gym | Dec 17, 2026, 7:00 PM |
| gym this morning | gym | Dec 17, 2026, 9:00 AM | gym | Dec 17, 2026, 9:00 AM |
| gym day after tomorrow | gym | Dec 18, 2026, 12:00 PM | gym | Dec 18, 2026, 9:00 AM |
| gym the day after tomorrow at 10 | gym | Dec 18, 2026, 10:00 AM | gym | Dec 18, 2026, 10:00 AM |
| gym today at 23:59 | gym | Dec 16, 2026, 11:59 PM | gym | Dec 16, 2026, 11:59 PM |
| gym today at 1am | (no time found) |  | gym | Dec 16, 2026, 1:00 AM |
| gym tomorrow 9am | gym | Dec 17, 2026, 9:00 AM | gym | Dec 17, 2026, 9:00 AM |
| gym tmrw at 9 | gym | Dec 17, 2026, 9:00 AM | gym | Dec 17, 2026, 9:00 AM |
| gym tomorow at 9 | gym | Dec 17, 2026, 9:00 AM | gym | Dec 17, 2026, 9:00 AM |
| gym 2morrow at 9 | gym | Dec 17, 2026, 9:00 AM | gym | Dec 17, 2026, 9:00 AM |
| dentist on Friday | dentist | Dec 18, 2026, 12:00 PM | dentist | Dec 18, 2026, 9:00 AM |
| dentist this Wednesday at 15:00 | dentist | Dec 23, 2026, 3:00 PM | dentist | Dec 23, 2026, 3:00 PM |
| dentist next Monday | dentist | Dec 21, 2026, 12:00 PM | dentist | Dec 21, 2026, 9:00 AM |
| dentist next week | dentist | Dec 23, 2026, 12:00 PM | dentist | Dec 23, 2026, 9:00 AM |
| dentist next month | dentist | Jan 16, 2027, 12:00 PM | dentist | Jan 16, 2027, 9:00 AM |
| dentist next year | dentist | Dec 16, 2027, 12:00 PM | dentist | Dec 16, 2027, 9:00 AM |
| dentist on monday at 10am | dentist | Dec 21, 2026, 10:00 AM | dentist | Dec 21, 2026, 10:00 AM |
| dentist monday 10am | dentist | Dec 21, 2026, 10:00 AM | dentist | Dec 21, 2026, 10:00 AM |
| dentist mon 10am | dentist | Dec 21, 2026, 10:00 AM | dentist | Dec 21, 2026, 10:00 AM |
| dentist on the 25th | dentist | Dec 25, 2026, 12:00 PM | dentist | Dec 25, 2026, 9:00 AM |
| dentist on 25th at 10 | dentist | Dec 25, 2026, 10:00 AM | dentist | Dec 25, 2026, 10:00 AM |
| dentist December 25 | dentist | Dec 25, 2026, 12:00 PM | dentist | Dec 25, 2026, 9:00 AM |
| dentist Dec 25 at 10am | dentist | Dec 25, 2026, 10:00 AM | dentist | Dec 25, 2026, 10:00 AM |
| dentist 25 December | dentist | Dec 25, 2026, 12:00 PM | dentist | Dec 25, 2026, 9:00 AM |
| dentist 25 dec 10:00 | dentist | Dec 25, 2026, 10:00 AM | dentist | Dec 25, 2026, 10:00 AM |
| dentist 25.12 | (no time found) |  | dentist | Dec 25, 2026, 9:00 AM |
| dentist 25.12.2027 | dentist | Dec 25, 2027, 12:00 PM | dentist | Dec 25, 2027, 9:00 AM |
| dentist 25/12 | dentist | Dec 25, 2026, 12:00 PM | dentist | Dec 25, 2026, 9:00 AM |
| dentist 12/25 | dentist | Dec 25, 2026, 12:00 PM | dentist | Dec 25, 2026, 9:00 AM |
| dentist 01/30/2036 at 11am | dentist | Jan 30, 2036, 11:00 AM | dentist | Jan 30, 2036, 11:00 AM |
| dentist 2027-01-05 | dentist | Jan 5, 2027, 12:00 PM | dentist | Jan 5, 2027, 9:00 AM |
| dentist on January 5th 2027 | dentist | Jan 5, 2027, 12:00 PM | dentist | Jan 5, 2027, 9:00 AM |
| dentist 5 jan | dentist | Jan 5, 2027, 12:00 PM | dentist | Jan 5, 2027, 9:00 AM |
| dentist this weekend | dentist | Dec 19, 2026, 12:00 PM | dentist | Dec 19, 2026, 9:00 AM |
| dentist on the weekend | dentist on the | Dec 19, 2026, 12:00 PM | dentist | Dec 19, 2026, 9:00 AM |
| dentist at the end of the month | dentist at | Dec 31, 2026, 12:00 PM | dentist | Dec 31, 2026, 9:00 AM |
| dentist next Friday at 6pm | dentist | Dec 25, 2026, 6:00 PM | dentist | Dec 25, 2026, 6:00 PM |
| dentist Friday after next | dentist after next | Dec 18, 2026, 12:00 PM | dentist | Dec 25, 2026, 9:00 AM |
| dentist in 2 weeks on Monday | dentist in 2 weeks | Dec 21, 2026, 12:00 PM | dentist | Dec 28, 2026, 9:00 AM |
| dentist February 30 | (no time found) |  | dentist February 30 | (no time found) |
| dentist March 1 2020 | (no time found) |  | dentist | Mar 1, 2020, 9:00 AM |
| tomorrow at 10 call mom | call mom | Dec 18, 2026, 10:00 AM | call mom | Dec 18, 2026, 10:00 AM |
| at 5pm call mom | call mom | Dec 17, 2026, 5:00 PM | call mom | Dec 17, 2026, 5:00 PM |
| in 5 minutes: pizza | pizza | Dec 17, 2026, 12:06 AM | pizza | Dec 17, 2026, 12:06 AM |
| remind me to call mom tomorrow at 10 | call mom | Dec 18, 2026, 10:00 AM | call mom | Dec 18, 2026, 10:00 AM |
| remind me in 10 minutes to stretch | stretch | Dec 17, 2026, 12:11 AM | stretch | Dec 17, 2026, 12:11 AM |
| remind me at 6pm that the shop closes | the shop closes | Dec 17, 2026, 6:00 PM | the shop closes | Dec 17, 2026, 6:00 PM |
| Remind me to call the dentist tomorrow at 10am | Call the dentist | Dec 18, 2026, 10:00 AM | Call the dentist | Dec 18, 2026, 10:00 AM |
| send the presentation tomorrow at 10am | send the presentation | Dec 18, 2026, 10:00 AM | send the presentation | Dec 18, 2026, 10:00 AM |
| congratulate John🎂 tomorrow at 10am | congratulate John🎂 | Dec 18, 2026, 10:00 AM | congratulate John🎂 | Dec 18, 2026, 10:00 AM |
| check your email in 20 minutes | check your email | Dec 17, 2026, 12:22 AM | check your email | Dec 17, 2026, 12:22 AM |
| call 911 at 5pm | call 911 | Dec 17, 2026, 5:00 PM | call 911 | Dec 17, 2026, 5:00 PM |
| buy 2 apples tomorrow | buy 2 apples | Dec 18, 2026, 12:00 PM | buy 2 apples | Dec 18, 2026, 9:00 AM |
| flight UA 123 at 14:00 | flight UA 123 | Dec 17, 2026, 2:00 PM | flight UA 123 | Dec 17, 2026, 2:00 PM |
| meet at 5 at Starbucks | meet at Starbucks | Dec 17, 2026, 5:00 AM | meet at Starbucks | Dec 17, 2026, 5:00 PM |
| room 404 at 3pm tomorrow | (understood a time; daily limit hit) |  | room 404 | Dec 18, 2026, 3:00 PM |
| pay 1500 dollars rent on the 1st | (understood a time; daily limit hit) |  | pay 1500 dollars rent | Jan 1, 2027, 9:00 AM |
| read chapter 7 tomorrow | (understood a time; daily limit hit) |  | read chapter 7 | Dec 18, 2026, 9:00 AM |
| take 2 pills in 4 hours | (understood a time; daily limit hit) |  | take 2 pills | Dec 17, 2026, 4:03 AM |
| watch 24 tonight | (no time found) |  | watch 24 | Dec 17, 2026, 9:00 PM |
| water every 10 minutes | (understood a time; daily limit hit) |  | water | every 10 minutes, first Dec 17, 2026, 12:14 AM |
| water every hour | (understood a time; daily limit hit) |  | water | every hour, first Dec 17, 2026, 1:04 AM |
| water every day at 9am | (understood a time; daily limit hit) |  | water | every day at 9:00 AM, first Dec 17, 2026, 9:00 AM |
| water every morning | (understood a time; daily limit hit) |  | water | every day at 9:00 AM, first Dec 17, 2026, 9:00 AM |
| water daily at 8 | (understood a time; daily limit hit) |  | water | every day at 8:00 AM, first Dec 17, 2026, 8:00 AM |
| water every Monday | (understood a time; daily limit hit) |  | water | every Mon at 9:00 AM, first Dec 21, 2026, 9:00 AM |
| water every Monday at 9am | (understood a time; daily limit hit) |  | water | every Mon at 9:00 AM, first Dec 21, 2026, 9:00 AM |
| water every weekday at 9 | (understood a time; daily limit hit) |  | water | every weekday at 9:00 AM, first Dec 17, 2026, 9:00 AM |
| water every weekend at 10 | (understood a time; daily limit hit) |  | water | every weekend at 10:00 AM, first Dec 19, 2026, 10:00 AM |
| water every month on the 1st | (understood a time; daily limit hit) |  | water | every month on the 1st at 9:00 AM, first Jan 1, 2027, 9:00 AM |
| pay for internet every 1st of the month | (understood a time; daily limit hit) |  | pay for internet | every month on the 1st at 9:00 AM, first Jan 1, 2027, 9:00 AM |
| water the plants every Sunday at 1pm | (understood a time; daily limit hit) |  | water the plants | every Sun at 1:00 PM, first Dec 20, 2026, 1:00 PM |
| water every year on March 5 | (understood a time; daily limit hit) |  | water | every year on Mar 5 at 9:00 AM, first Mar 5, 2027, 9:00 AM |
| water every 2 weeks | (understood a time; daily limit hit) |  | water | every other week on Thu at 9:00 AM, first Dec 17, 2026, 9:00 AM |
| water every other day | (understood a time; daily limit hit) |  | water | every other day at 9:00 AM, first Dec 17, 2026, 9:00 AM |
| water every Monday and Wednesday at 10 | (understood a time; daily limit hit) |  | water | every Mon and Wed at 10:00 AM, first Dec 21, 2026, 10:00 AM |
| water every 3 hours | (understood a time; daily limit hit) |  | water | every 3 hours, first Dec 17, 2026, 3:05 AM |
| water hourly | (understood a time; daily limit hit) |  | water | every hour, first Dec 17, 2026, 1:05 AM |
| water weekly | (understood a time; daily limit hit) |  | water | every Thu at 9:00 AM, first Dec 17, 2026, 9:00 AM |
| water monthly | (understood a time; daily limit hit) |  | water | every month on the 17th at 9:00 AM, first Dec 17, 2026, 9:00 AM |
| water yearly | (no time found) |  | water | every year on Dec 17 at 9:00 AM, first Dec 17, 2026, 9:00 AM |
| water every day except Sunday | (understood a time; daily limit hit) |  | water | every Mon, Tue, Wed, Thu, Fri and Sat at 9:00 AM, first Dec 17, 2026, 9:00 AM |
| water weekly | (understood a time; daily limit hit) |  | water | every Thu at 9:00 AM, first Dec 17, 2026, 9:00 AM |
| water monthly | (understood a time; daily limit hit) |  | water | every month on the 17th at 9:00 AM, first Dec 17, 2026, 9:00 AM |
| water yearly | (no time found) |  | water | every year on Dec 17 at 9:00 AM, first Dec 17, 2026, 9:00 AM |
| water every day except Sunday | (understood a time; daily limit hit) |  | water | every Mon, Tue, Wed, Thu, Fri and Sat at 9:00 AM, first Dec 17, 2026, 9:00 AM |
| water every 1 minute | (no time found) |  | water | every minute, first Dec 17, 2026, 12:07 AM |
| water every 30 seconds | (no time found) |  | water | every minute, first Dec 17, 2026, 12:07 AM |
| water every day at 9 and 21 | (understood a time; daily limit hit) |  | water | every day at 9:00 AM and 9:00 PM, first Dec 17, 2026, 9:00 AM |
| water every evening | (understood a time; daily limit hit) |  | water | every day at 7:00 PM, first Dec 17, 2026, 7:00 PM |
| water every night at 23 | (understood a time; daily limit hit) |  | water | every day at 11:00 PM, first Dec 17, 2026, 11:00 PM |
| water every 15th | (understood a time; daily limit hit) |  | water | every month on the 15th at 9:00 AM, first Jan 15, 2027, 9:00 AM |
| water every last day of the month | (understood a time; daily limit hit) |  | water | every month on the last day at 9:00 AM, first Dec 31, 2026, 9:00 AM |
| water every 2 days at 8am | (no time found) |  | water | every other day at 8:00 AM, first Dec 17, 2026, 8:00 AM |
| water each Friday | (understood a time; daily limit hit) |  | water | every Fri at 9:00 AM, first Dec 18, 2026, 9:00 AM |
| water every Friday at 18:30 starting next week | (no time found) |  | water | every Fri at 6:30 PM, first Dec 25, 2026, 6:30 PM |
| water every day until Friday | (no time found) |  | water | every day at 9:00 AM until Dec 18, first Dec 17, 2026, 9:00 AM |
| water every day for a week | (understood a time; daily limit hit) |  | water | every day at 9:00 AM until Dec 24, first Dec 17, 2026, 9:00 AM |
| water every 6 months | (no time found) |  | water | every 6 months on the 17th at 9:00 AM, first Dec 17, 2026, 9:00 AM |
| water every 2 years | (no time found) |  | water | every other year on Dec 17 at 9:00 AM, first Dec 17, 2026, 9:00 AM |
| water every Tuesday and Thursday | (understood a time; daily limit hit) |  | water | every Tue and Thu at 9:00 AM, first Dec 17, 2026, 9:00 AM |
| water every weekday | (understood a time; daily limit hit) |  | water | every weekday at 9:00 AM, first Dec 17, 2026, 9:00 AM |
| water every 30 minutes from 9 to 17 | (understood a time; daily limit hit) |  | water | every 30 minutes from 9:00 AM to 5:00 PM, first Dec 17, 2026, 9:00 AM |
| buy bread ⏎ tomorrow at 9 | (understood a time; daily limit hit) |  | buy bread | Dec 18, 2026, 9:00 AM |
| tomorrow at 9 ⏎ buy bread | (understood a time; daily limit hit) |  | buy bread | Dec 18, 2026, 9:00 AM |
| in 10 minutes | (understood a time; daily limit hit) |  | (none) | Dec 17, 2026, 12:17 AM |
| tomorrow | (understood a time; daily limit hit) |  | (none) | Dec 18, 2026, 9:00 AM |
| every day | (understood a time; daily limit hit) |  | (none) | every day at 9:00 AM, first Dec 17, 2026, 9:00 AM |
| at 7pm | (understood a time; daily limit hit) |  | (none) | Dec 17, 2026, 7:00 PM |
| check the oven in 0 minutes | (no time found) |  | check the oven | Dec 17, 2026, 12:08 AM |
| check the oven in -5 minutes | (no time found) |  | check the oven in -5 minutes | (no time found) |
| check the oven in 1000 years | (understood a time; daily limit hit) |  | check the oven | Dec 17, 3026, 9:00 AM |
| CALL MOM TOMORROW AT 9AM | (understood a time; daily limit hit) |  | CALL MOM | Dec 18, 2026, 9:00 AM |
| call mom TOMORROW at 9AM | (understood a time; daily limit hit) |  | call mom | Dec 18, 2026, 9:00 AM |
| call mom, tomorrow, 9am | (understood a time; daily limit hit) |  | call mom | Dec 18, 2026, 9:00 AM |
| call mom @ 9pm | (understood a time; daily limit hit) |  | call mom | Dec 17, 2026, 9:00 PM |
| call mom by 9pm | (understood a time; daily limit hit) |  | call mom | Dec 17, 2026, 9:00 PM |
| call mom before 9pm | (understood a time; daily limit hit) |  | call mom | Dec 17, 2026, 9:00 PM |
| call mom around 9pm | (understood a time; daily limit hit) |  | call mom | Dec 17, 2026, 9:00 PM |
| call mom at 9 o'clock | (understood a time; daily limit hit) |  | call mom | Dec 17, 2026, 9:00 AM |
| call mom at quarter past 9 | (understood a time; daily limit hit) |  | call mom | Dec 17, 2026, 9:15 AM |
| call mom at half past 8 | (understood a time; daily limit hit) |  | call mom | Dec 17, 2026, 8:30 AM |
| позвонить маме через 20 минут | (understood a time; daily limit hit) |  | позвонить маме через 20 минут | (no time found) |
| позвонить маме завтра в 10 утра | (understood a time; daily limit hit) |  | позвонить маме завтра в 10 утра | (no time found) |
| поливать цветы каждое воскресенье в 13:00 | (understood a time; daily limit hit) |  | поливать цветы каждое воскресенье в | Dec 17, 2026, 1:00 PM |
| оплатить интернет 1-го числа каждого месяца | (understood a time; daily limit hit) |  | оплатить интернет 1-го числа каждого месяца | (no time found) |
| ۲۰ دقیقه دیگه به مامان زنگ بزن | (no time found) |  | به مامان زنگ بزن | Dec 17, 2026, 12:29 AM |
| فردا ساعت ۱۰ به مامان زنگ بزن | (no time found) |  | به مامان زنگ بزن | Dec 18, 2026, 10:00 AM |
| به مامان زنگ بزن in 20 minutes | (understood a time; daily limit hit) |  | به مامان زنگ بزن | Dec 17, 2026, 12:29 AM |
| stretch in twenty five minutes | (understood a time; daily limit hit) |  | stretch | Dec 17, 2026, 12:34 AM |
| dentist in 2 weeks | (understood a time; daily limit hit) |  | dentist | Dec 31, 2026, 9:00 AM |
| gym at 7 tonight | (understood a time; daily limit hit) |  | gym | Dec 17, 2026, 7:00 PM |
| call mom on mondays | (understood a time; daily limit hit) |  | call mom | every Mon at 9:00 AM, first Dec 21, 2026, 9:00 AM |
| call mom 5 pm | (understood a time; daily limit hit) |  | call mom | Dec 17, 2026, 5:00 PM |
| call mom at 5 o'clock | (understood a time; daily limit hit) |  | call mom | Dec 17, 2026, 5:00 PM |
| lunch at 12:30 | (understood a time; daily limit hit) |  | lunch | Dec 17, 2026, 12:30 PM |
| pay rent on the last day of the month | (understood a time; daily limit hit) |  | pay rent | Dec 31, 2026, 9:00 AM |
| meeting on 3rd | (understood a time; daily limit hit) |  | meeting | Jan 3, 2027, 9:00 AM |
| meeting next tuesday at 4 | (understood a time; daily limit hit) |  | meeting | Dec 22, 2026, 4:00 PM |
