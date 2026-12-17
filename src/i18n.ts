// Every user-facing string, in English and Persian. Values are HTML.

import { faDigits, type Lang } from "./format.ts";

const en = {
	welcome: (zone: string, clock: string, asking: boolean) =>
		`👋 Hi! Tell me what to remind you about and when, in plain words:\n\n` +
		`• <i>call John in 20 minutes</i>\n• <i>dentist tomorrow at 10am</i>\n• <i>water the plants every Sunday at 1pm</i>\n• <i>pay rent on the 1st of every month</i>\n\n` +
		`When it's time I'll message you, with buttons to snooze it.\n\n` +
		(asking ? `🕒 Is it <b>${clock}</b> where you are? (${zone} time)` : `🕒 Time zone: <b>${zone}</b>. Change it any time with /timezone.`),
	help:
		`<b>How to use me</b>\n\nSend a reminder in your own words. The time can be anywhere in the sentence:\n` +
		`• <i>in 20 min stretch</i>\n• <i>remind me to call mom tomorrow at 5pm</i>\n• <i>standup every weekday at 9:30</i>\n\n` +
		`If there's no time in it, I'll ask when. When a reminder arrives, tap a snooze button or <b>Other time</b> and type any time.\n\n` +
		`<b>Tips</b>\n• Reply to any of my reminder messages with a new time to move it.\n• Edit your message and the reminder changes with it.\n• Persian works too: <i>فردا ساعت ۱۰ دندونپزشکی</i>\n\n` +
		`/list your reminders\n/formats what I understand\n/timezone change your time zone\n/settings language, clock, defaults\n/cancel stop what I'm asking`,
	formats:
		`<b>What I understand</b>\n\n` +
		`<b>From now</b>: in 20 min · in 2h30m · in an hour and a half · in 3 days · 10 minutes later\n` +
		`<b>Clock</b>: at 7 · at 7pm · 19:30 · 7.30pm · noon · midnight · half past 8 · quarter to 9\n` +
		`<b>Days</b>: today · tonight · tomorrow morning · day after tomorrow · on Friday · next Monday · this weekend\n` +
		`<b>Dates</b>: Dec 25 · 25 December 2027 · on the 15th · 25.12 · 12/25 · 2027-01-05 · end of the month\n` +
		`<b>Repeating</b>: every 10 minutes · every day at 9 · every weekday at 9:30 · every Mon and Thu at 18:00 · every other week · every month on the 1st · every last day of the month · every year on March 5 · every 30 min from 9 to 17 · every day until Friday · daily for 2 weeks\n` +
		`<b>Persian</b>: ۲۰ دقیقه دیگه · فردا ساعت ۱۰ صبح · پنجشنبه عصر · هر روز ساعت ۸ · هر شنبه و سه‌شنبه · ۱۵ دی · هر ماه ۱ام\n\n` +
		`A time without am/pm means the next one coming up (1-6 is read as afternoon). A date without a time means your default time (/settings). When I had to guess, the confirmation has a button for the other reading.`,
	defaultTitle: "Reminder",
	tooMany: "You've made a lot of reminders today. Try again tomorrow.",
	created: "✅ Reminder set",
	updated: "✏️ Reminder updated",
	askWhen: (t: string) => `⏰ When should I remind you about <b>${t}</b>?\n\nTap a time or type one, like <i>in 2 hours</i> or <i>tomorrow at 9</i>.`,
	askPast: (w: string, t: string) => `⏰ That's in the past (${w}). When should I remind you about <b>${t}</b>?`,
	fork: (t: string, w: string) => `Move <b>${t}</b> to ${w}, or make a new reminder?`,
	tzKept: (zone: string) => `🕒 Your time zone is still ${zone}.`,
	usedDefault: (c: string) => `🕘 No time given, so I used ${c} (/settings).`,
	changedBelow: "↓ Changed, see below.",
	pausedLong: "⏸ Paused. I won't remind you.",
	resumeNext: (w: string) => `Resume, and the next one is ${w}.`,
	nextShort: (d: string, rel: string) => `next: ${d} (${rel})`,
	skipped: (a: string, b: string) => `⏩ Skipped ${a}. Next: ${b}.`,
	pausedHere: "⏸ Paused. Resume it here or from /list.",
	resumedNext: (w: string) => `▶️ Resumed. Next: ${w}.`,
	passed: "That time has passed.",
	askWhat: "What should I remind you about?",
	tomorrowAt: (c: string) => `Tomorrow ${c}`,
	cancelled: "Cancelled.",
	nothingToCancel: "There's nothing to cancel.",
	badTime: `I couldn't find a time in that. Try <i>in 15 min</i>, <i>at 18:30</i> or <i>tomorrow 9am</i>, or /cancel.`,
	past: (w: string) => `That's in the past (${w}). Give me a time that's still ahead.`,
	next: "Next",
	repeats: "Repeats",
	snoozedUntil: (w: string, rel: string) => `💤 Snoozed until ${w} (${rel})`,
	paused: "⏸ Paused",
	resumedNote: "▶️ Resumed",
	stalled: "⚠️ Couldn't be delivered",
	doneNote: "✅ Done",
	finished: "This reminder has no more times.",
	deleted: "🗑 Deleted.",
	restored: "↩️ Restored.",
	gone: "That reminder no longer exists.",
	askSnooze: (t: string) => `⏰ When should I remind you about <b>${t}</b> again? Type a time, like <i>in 45 min</i> or <i>tonight at 9</i>.`,
	askNewTime: (t: string) => `⏰ New time for <b>${t}</b>? Type it, like <i>tomorrow at 10</i> or <i>every Monday at 9</i>.`,
	askRename: (t: string) => `📝 Send the new text for <b>${t}</b>.`,
	renamed: "📝 Text changed.",
	listTitle: (n: number) => `<b>Your reminders</b> (${n})`,
	listEmpty: "You have no reminders. Send me one, like <i>call mom tomorrow at 6pm</i>.",
	listPick: "Tap one to open it.",
	lToday: "Today",
	lTomorrow: "Tomorrow",
	lLater: "Later",
	lPaused: "Paused",
	lPausedNote: "paused",
	tzAsk: (zone: string, clock: string) =>
		`🕒 Time zone now: <b>${zone}</b> (${clock}).\n\nPick one, or type a city (<i>Berlin</i>, <i>Tehran</i>), a zone (<i>Europe/Berlin</i>), an offset (<i>+03:30</i>), or just your current time (<i>14:05</i>).`,
	tzSet: (zone: string, clock: string) => `🕒 Time zone set to <b>${zone}</b>. It's ${clock} there now.`,
	tzUnknown: "I don't know that time zone. Try a big city near you, or an offset like +03:30.",
	tzGuessed: (zone: string, clock: string) => `🕒 I'm using the <b>${zone}</b> time zone (now ${clock}). If that's wrong, send /timezone.`,
	settingsTitle: "<b>Settings</b>",
	sLang: "🌐 Language: English",
	sZone: (z: string) => `🕒 Time zone: ${z}`,
	sClock: (h12: boolean) => `🕐 Times look like ${h12 ? "2:30 PM" : "14:30"}`,
	sOrder: (o: string) => `📅 03/04 means ${o === "dmy" ? "3 April" : "March 4"}`,
	sDefault: (c: string) => `⏰ Date with no time: ${c}`,
	sSnooze: (s: string) => `💤 Snooze: ${s}`,
	dtTitle: `⏰ <b>Date with no time</b>\nWhen you write just a day, like <i>dentist on Friday</i>, I'll use:`,
	snzTitle: `💤 <b>Snooze buttons</b>\nWhich ones a reminder comes with. I add <i>This evening</i> or <i>Tomorrow</i> when they fit.`,
	askDefault: "Send the time to use when a date has no time, like <i>9:00</i> or <i>18:30</i>.",
	askSnoozeSet: "Send your snooze buttons, like <i>10m 30m 1h 3h</i> (up to 6).",
	badSnoozeSet: "I couldn't read that. Send times like <i>10m 30m 1h 3h</i>, or /cancel.",
	saved: "Saved.",
	groupHint: "In groups, write <code>/remind</code> followed by the reminder, like <code>/remind standup every weekday at 10</code>.",
	b: {
		changeTime: "✏️ Time",
		rename: "📝 Text",
		delete: "🗑 Delete",
		undo: "↩️ Undo",
		restore: "↩️ Restore",
		done: "✅ Done",
		other: "⏰ Other time",
		pause: "⏸ Pause",
		resume: "▶️ Resume",
		back: "« Back",
		list: "📋 List",
		cancel: "✖️ Cancel",
		prev: "‹ Prev",
		next: "Next ›",
		more: "🌍 Other",
		open: "Open",
		yes: "✅ Yes",
		changeZone: "🌍 No, change it",
		instead: (w: string) => `↪️ ${w} instead`,
		moveIt: (t: string) => `✏️ Move ${t}`,
		newOne: (t: string) => `➕ New: ${t}`,
		skip: "⏭ Skip next",
		evening: "🌆 This evening",
		typeOther: "✍️ Type another",
		settings: "« Settings",
	},
	dur: (m: number) => (m % 1440 === 0 ? `${m / 1440}d` : m % 60 === 0 ? `${m / 60}h` : `${m}m`),
};

type Strings = typeof en;

const fa: Strings = {
	welcome: (zone, clock, asking) =>
		`👋 سلام! بگو چی رو کی یادت بندازم، به زبان خودت:\n\n` +
		`• <i>۲۰ دقیقه دیگه به مامان زنگ بزن</i>\n• <i>فردا ساعت ۱۰ صبح دندونپزشکی</i>\n• <i>هر جمعه ساعت ۱ ظهر به گل‌ها آب بده</i>\n• <i>هر ماه ۱ام اجاره</i>\n\n` +
		`سر وقتش پیام می‌دم، با دکمه‌هایی برای عقب انداختن.\n\n` +
		(asking ? `🕒 الان اونجا ساعت <b>${clock}</b> است؟ (به وقت ${zone})` : `🕒 منطقهٔ زمانی: <b>${zone}</b>. هر وقت خواستی با /timezone عوضش کن.`),
	help:
		`<b>راهنما</b>\n\nیادآوری رو با کلمات خودت بفرست. زمان هر جای جمله باشه پیداش می‌کنم:\n` +
		`• <i>نیم ساعت دیگه استراحت</i>\n• <i>یادم بنداز پنجشنبه ساعت ۵ عصر به علی زنگ بزنم</i>\n• <i>هر روز ساعت ۸ صبح قرص</i>\n\n` +
		`اگه زمان نداشته باشه، ازت می‌پرسم کی. وقتی یادآوری رسید، یکی از دکمه‌های عقب انداختن یا <b>زمان دیگر</b> رو بزن.\n\n` +
		`<b>نکته‌ها</b>\n• به هر پیام یادآوری با یک زمان جدید ریپلای کن تا جابه‌جا بشه.\n• پیامت رو ویرایش کنی، یادآوری هم عوض می‌شه.\n• انگلیسی هم می‌فهمم: <i>call mom tomorrow at 5pm</i>\n\n` +
		`/list یادآوری‌ها\n/formats چه چیزهایی رو می‌فهمم\n/timezone منطقهٔ زمانی\n/settings تنظیمات\n/cancel لغو سؤالی که پرسیدم`,
	formats:
		`<b>چه چیزهایی رو می‌فهمم</b>\n\n` +
		`<b>از الان</b>: ۲۰ دقیقه دیگه · یه ربع دیگه · یک ساعت و نیم دیگه · ۳ روز دیگه · بعد از ۲ ساعت\n` +
		`<b>ساعت</b>: ساعت ۷ · ساعت ۷ عصر · ۱۹:۳۰ · ساعت ۸ و نیم · ۱۰ صبح · ظهر · نیمه‌شب\n` +
		`<b>روز</b>: امروز · امشب · فردا صبح · پس‌فردا · پنجشنبه · شنبهٔ بعد · هفتهٔ بعد\n` +
		`<b>تاریخ</b>: ۱۵ دی · ۱۵ دی ۱۴۰۶ · ۱۴۰۵/۱۰/۲۰ · ۲۰ام · آخر ماه\n` +
		`<b>تکراری</b>: هر ۱۰ دقیقه · هر روز ساعت ۹ · هر شنبه و سه‌شنبه · هر شب · یک روز در میان · هر ماه ۱ام · هر سال ۱ فروردین · هر ۳۰ دقیقه از ۹ تا ۱۷ · روزانه به مدت ۲ هفته\n` +
		`<b>انگلیسی</b>: in 20 min · tomorrow at 9am · every Monday at 10 · Dec 25\n\n` +
		`ساعت بدون صبح/عصر یعنی نزدیک‌ترین زمانِ پیشِ رو (۱ تا ۶ بعدازظهر حساب می‌شه). تاریخ بدون ساعت یعنی ساعت پیش‌فرض تو (/settings). هر جا مجبور شدم حدس بزنم، زیر تأیید یک دکمه برای برداشت دیگه هست.`,
	defaultTitle: "یادآوری",
	tooMany: "امروز یادآوری‌های زیادی ساختی. فردا دوباره امتحان کن.",
	created: "✅ یادآوری ثبت شد",
	updated: "✏️ یادآوری به‌روز شد",
	askWhen: (t) => `⏰ کی دربارهٔ <b>${t}</b> یادت بندازم؟\n\nیک زمان رو بزن یا بنویس، مثل <i>۲ ساعت دیگه</i> یا <i>فردا ساعت ۹</i>.`,
	askPast: (w, t) => `⏰ این زمان گذشته (${w}). کی دربارهٔ <b>${t}</b> یادت بندازم؟`,
	fork: (t, w) => `<b>${t}</b> رو ببرم به ${w}، یا یک یادآوری جدید بسازم؟`,
	tzKept: (zone) => `🕒 منطقهٔ زمانی همون ${zone} موند.`,
	usedDefault: (c) => `🕘 ساعت نگفتی، برای همین ${c} گذاشتم (/settings).`,
	changedBelow: "↓ عوض شد، پایین‌تر رو ببین.",
	pausedLong: "⏸ متوقف است. یادت نمی‌اندازم.",
	resumeNext: (w) => `اگه ادامه بدی، بعدی ${w} است.`,
	nextShort: (d, rel) => `بعدی: ${d} (${rel})`,
	skipped: (a, b) => `⏩ ${a} رد شد. بعدی: ${b}.`,
	pausedHere: "⏸ متوقف شد. از همین‌جا یا /list ادامه بده.",
	resumedNext: (w) => `▶️ دوباره فعال شد. بعدی: ${w}.`,
	passed: "این زمان گذشته.",
	askWhat: "چی رو یادت بندازم؟",
	tomorrowAt: (c) => `فردا ${c}`,
	cancelled: "لغو شد.",
	nothingToCancel: "چیزی برای لغو نیست.",
	badTime: `زمانی توی پیامت پیدا نکردم. مثلاً بنویس <i>۱۵ دقیقه دیگه</i>، <i>ساعت ۱۸:۳۰</i> یا <i>فردا ۹ صبح</i>، یا /cancel.`,
	past: (w) => `این زمان گذشته (${w}). یه زمانی بگو که هنوز نرسیده.`,
	next: "بعدی",
	repeats: "تکرار",
	snoozedUntil: (w, rel) => `💤 عقب افتاد تا ${w} (${rel})`,
	paused: "⏸ متوقف",
	resumedNote: "▶️ دوباره فعال شد",
	stalled: "⚠️ ارسال نشد",
	doneNote: "✅ انجام شد",
	finished: "این یادآوری زمان دیگری ندارد.",
	deleted: "🗑 حذف شد.",
	restored: "↩️ برگشت.",
	gone: "این یادآوری دیگر وجود ندارد.",
	askSnooze: (t) => `⏰ کی دوباره دربارهٔ <b>${t}</b> یادت بندازم؟ بنویس، مثل <i>۴۵ دقیقه دیگه</i> یا <i>امشب ساعت ۹</i>.`,
	askNewTime: (t) => `⏰ زمان جدید برای <b>${t}</b>؟ بنویس، مثل <i>فردا ساعت ۱۰</i> یا <i>هر دوشنبه ساعت ۹</i>.`,
	askRename: (t) => `📝 متن جدید <b>${t}</b> رو بفرست.`,
	renamed: "📝 متن عوض شد.",
	listTitle: (n) => `<b>یادآوری‌های تو</b> (${faDigits(n)})`,
	listEmpty: "یادآوری‌ای نداری. یکی بفرست، مثل <i>فردا ساعت ۶ عصر به مامان زنگ بزن</i>.",
	listPick: "برای باز کردن، روش بزن.",
	lToday: "امروز",
	lTomorrow: "فردا",
	lLater: "بعدتر",
	lPaused: "متوقف",
	lPausedNote: "متوقف",
	tzAsk: (zone, clock) =>
		`🕒 منطقهٔ زمانی فعلی: <b>${zone}</b> (${clock}).\n\nیکی رو انتخاب کن، یا اسم یک شهر (<i>Tehran</i>، <i>Berlin</i>)، یک منطقه (<i>Europe/Berlin</i>)، اختلاف ساعت (<i>+03:30</i>) یا فقط ساعت الانت (<i>14:05</i>) رو بنویس.`,
	tzSet: (zone, clock) => `🕒 منطقهٔ زمانی شد <b>${zone}</b>. الان اونجا ساعت ${clock} است.`,
	tzUnknown: "این منطقهٔ زمانی رو نمی‌شناسم. اسم یک شهر بزرگ نزدیکت یا اختلاف ساعت مثل +03:30 رو بنویس.",
	tzGuessed: (zone, clock) => `🕒 منطقهٔ زمانی <b>${zone}</b> رو در نظر گرفتم (الان ${clock}). اگه درست نیست /timezone رو بفرست.`,
	settingsTitle: "<b>تنظیمات</b>",
	sLang: "🌐 زبان: فارسی",
	sZone: (z) => `🕒 منطقهٔ زمانی: ${z}`,
	sClock: () => `🕐 ساعت: ۲۴ ساعته`,
	sOrder: (o) => `📅 03/04 یعنی ${o === "dmy" ? "۳ آوریل" : "۴ مارس"}`,
	sDefault: (c) => `⏰ تاریخ بدون ساعت: ${c}`,
	sSnooze: (s) => `💤 عقب انداختن: ${s}`,
	dtTitle: `⏰ <b>تاریخ بدون ساعت</b>\nوقتی فقط روز رو بگی، مثل <i>جمعه دندونپزشکی</i>، این ساعت رو می‌ذارم:`,
	snzTitle: `💤 <b>دکمه‌های عقب انداختن</b>\nکدوم‌ها زیر یادآوری بیاد. هر وقت به کار بیاد <i>امشب</i> یا <i>فردا</i> رو هم اضافه می‌کنم.`,
	askDefault: "ساعتی رو بفرست که برای تاریخ بدون ساعت استفاده کنم، مثل <i>9:00</i> یا <i>18:30</i>.",
	askSnoozeSet: "دکمه‌های عقب انداختن رو بفرست، مثل <i>10m 30m 1h 3h</i> (تا ۶ تا).",
	badSnoozeSet: "متوجه نشدم. زمان‌ها رو مثل <i>10m 30m 1h 3h</i> بفرست، یا /cancel.",
	saved: "ذخیره شد.",
	groupHint: "در گروه، اول پیام <code>/remind</code> بنویس، مثل <code>/remind جلسه هر روز ساعت ۱۰</code>.",
	b: {
		changeTime: "✏️ زمان",
		rename: "📝 متن",
		delete: "🗑 حذف",
		undo: "↩️ برگرداندن",
		restore: "↩️ بازگردانی",
		done: "✅ انجام شد",
		other: "⏰ زمان دیگر",
		pause: "⏸ توقف",
		resume: "▶️ ادامه",
		back: "« برگشت",
		list: "📋 فهرست",
		cancel: "✖️ لغو",
		prev: "‹ قبلی",
		next: "بعدی ›",
		more: "🌍 بقیه",
		open: "باز کردن",
		yes: "✅ آره",
		changeZone: "🌍 نه، عوضش کن",
		instead: (w) => `↪️ به‌جاش ${w}`,
		moveIt: (t) => `✏️ جابه‌جایی ${t}`,
		newOne: (t) => `➕ جدید: ${t}`,
		skip: "⏭ رد کردن بعدی",
		evening: "🌆 امشب",
		typeOther: "✍️ نوشتن ساعت دیگر",
		settings: "« تنظیمات",
	},
	dur: (m) => (m % 1440 === 0 ? `${faDigits(m / 1440)} روز` : m % 60 === 0 ? `${faDigits(m / 60)} ساعت` : `${faDigits(m)} دقیقه`),
};

export function t(lang: Lang): Strings {
	return lang === "fa" ? fa : en;
}
