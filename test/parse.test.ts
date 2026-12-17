import { describe, expect, it } from "vitest";
import { parse } from "../src/parse.ts";
import { nextAfter } from "../src/recur.ts";
import { toWall } from "../src/time.ts";

// Wednesday, December 16th 2026, 10:00 in Tehran.
const NOW = Date.parse("2026-12-16T06:30:00Z");
const ZONE = "Asia/Tehran";

function loc(t: number, zone = ZONE): string {
	const w = toWall(t, zone);
	const p = (n: number) => String(n).padStart(2, "0");
	return `${w.y}-${p(w.m)}-${p(w.d)} ${p(w.h)}:${p(w.mi)}`;
}

function p(text: string, opts: Partial<Parameters<typeof parse>[1]> = {}) {
	return parse(text, { now: NOW, zone: ZONE, ...opts });
}

/** [text, title, first time, repeat unit?] */
type Case = [string, string, string | null, string?];

const cases: Case[] = [
	// From now
	["call John in 20 minutes", "call John", "2026-12-16 10:20"],
	["stretch in 20 min", "stretch", "2026-12-16 10:20"],
	["stretch in 20m", "stretch", "2026-12-16 10:20"],
	["stretch in 2h", "stretch", "2026-12-16 12:00"],
	["stretch in 1h30m", "stretch", "2026-12-16 11:30"],
	["stretch in 1 hour 30 minutes", "stretch", "2026-12-16 11:30"],
	["stretch in an hour and a half", "stretch", "2026-12-16 11:30"],
	["stretch in 1.5 hours", "stretch", "2026-12-16 11:30"],
	["stretch in half an hour", "stretch", "2026-12-16 10:30"],
	["stretch in an hour", "stretch", "2026-12-16 11:00"],
	["stretch in a couple of hours", "stretch", "2026-12-16 12:00"],
	["stretch in a few minutes", "stretch", "2026-12-16 10:03"],
	["stretch in twenty minutes", "stretch", "2026-12-16 10:20"],
	["stretch in twenty-five minutes", "stretch", "2026-12-16 10:25"],
	["stretch in 3 hrs", "stretch", "2026-12-16 13:00"],
	["stretch after 10 minutes", "stretch", "2026-12-16 10:10"],
	["stretch 10 minutes later", "stretch", "2026-12-16 10:10"],
	["stretch in 6 days and 12 hours", "stretch", "2026-12-22 22:00"],
	["stretch in 2 days", "stretch", "2026-12-18 09:00"],
	["stretch in 2 days at 7pm", "stretch", "2026-12-18 19:00"],
	["stretch in a week", "stretch", "2026-12-23 09:00"],
	["stretch in a month", "stretch", "2027-01-16 09:00"],
	["in 5 minutes: pizza", "pizza", "2026-12-16 10:05"],
	["20 min tea", "tea", "2026-12-16 10:20"],
	["take 2 pills in 4 hours", "take 2 pills", "2026-12-16 14:00"],

	// Clock times: an unsaid am/pm is the next one ahead, 1-6 read as afternoon
	["dinner at 7", "dinner", "2026-12-16 19:00"],
	["dinner at 9", "dinner", "2026-12-16 21:00"],
	["dinner at 11", "dinner", "2026-12-16 11:00"],
	["dinner at 3", "dinner", "2026-12-16 15:00"],
	["dinner at 7pm", "dinner", "2026-12-16 19:00"],
	["dinner 7pm", "dinner", "2026-12-16 19:00"],
	["dinner at 7 p.m.", "dinner", "2026-12-16 19:00"],
	["dinner 19:30", "dinner", "2026-12-16 19:30"],
	["dinner at 7.30pm", "dinner", "2026-12-16 19:30"],
	["dinner at 1930", "dinner", "2026-12-16 19:30"],
	["dinner at 0730", "dinner", "2026-12-17 07:30"],
	["dinner at noon", "dinner", "2026-12-16 12:00"],
	["dinner at midnight", "dinner", "2026-12-17 00:00"],
	["dinner at 7 in the evening", "dinner", "2026-12-16 19:00"],
	["dinner at 7 in the morning", "dinner", "2026-12-17 07:00"],
	["call at half past 8 tonight", "call", "2026-12-16 20:30"],
	["call mom at quarter to 9 pm", "call mom", "2026-12-16 20:45"],
	["call mom at 9 o'clock", "call mom", "2026-12-16 21:00"],
	["call mom @ 9pm", "call mom", "2026-12-16 21:00"],
	["dinner at 13pm", "dinner", "2026-12-16 13:00"],
	["dinner at 25:00", "dinner at 25:00", null],

	// Days
	["gym tomorrow", "gym", "2026-12-17 09:00"],
	["gym tomorrow at 9", "gym", "2026-12-17 09:00"],
	["gym tomorrow at 5", "gym", "2026-12-17 17:00"],
	["gym tomorrow morning", "gym", "2026-12-17 09:00"],
	["gym tomorrow evening", "gym", "2026-12-17 19:00"],
	["gym tomorrow afternoon", "gym", "2026-12-17 15:00"],
	["stretch in ninety five minutes", "stretch", "2026-12-16 11:35"],
	["pay rent on the last day of the month", "pay rent", "2026-12-31 09:00"],
	["gym this morning", "gym", "2026-12-17 09:00"],
	["dentist next Friday at 6pm", "dentist", "2026-12-25 18:00"],
	["dentist in 2 weeks on Monday", "dentist", "2026-12-28 09:00"],
	["dentist this Wednesday at 9", "dentist", "2026-12-16 21:00"],
	["dentist this Wednesday at 9am", "dentist", "2026-12-23 09:00"],
	["gym tonight", "gym", "2026-12-16 21:00"],
	["gym this evening", "gym", "2026-12-16 19:00"],
	["gym day after tomorrow", "gym", "2026-12-18 09:00"],
	["gym the day after tomorrow at 10", "gym", "2026-12-18 10:00"],
	["gym tmrw at 9", "gym", "2026-12-17 09:00"],
	["gym tomorow at 9", "gym", "2026-12-17 09:00"],
	["gym 2morrow at 9", "gym", "2026-12-17 09:00"],
	["dentist on Friday", "dentist", "2026-12-18 09:00"],
	["dentist this Wednesday at 15:00", "dentist", "2026-12-16 15:00"],
	["dentist next Monday", "dentist", "2026-12-21 09:00"],
	["dentist mon 10am", "dentist", "2026-12-21 10:00"],
	["dentist Friday after next", "dentist", "2026-12-25 09:00"],
	["dentist next week", "dentist", "2026-12-23 09:00"],
	["dentist next month", "dentist", "2027-01-16 09:00"],
	["dentist this weekend", "dentist", "2026-12-19 09:00"],
	["dentist on the weekend", "dentist", "2026-12-19 09:00"],
	["dentist at the end of the month", "dentist", "2026-12-31 09:00"],

	// Dates
	["dentist on the 25th", "dentist", "2026-12-25 09:00"],
	["dentist on the 5th", "dentist", "2027-01-05 09:00"],
	["dentist on 25th at 10", "dentist", "2026-12-25 10:00"],
	["dentist December 25", "dentist", "2026-12-25 09:00"],
	["dentist Dec 25 at 10am", "dentist", "2026-12-25 10:00"],
	["dentist 25 December 2027", "dentist", "2027-12-25 09:00"],
	["dentist on January 5th 2027", "dentist", "2027-01-05 09:00"],
	["dentist 5 jan", "dentist", "2027-01-05 09:00"],
	["dentist 25.12", "dentist", "2026-12-25 09:00"],
	["dentist 25.12.2027", "dentist", "2027-12-25 09:00"],
	["dentist 12/25", "dentist", "2026-12-25 09:00"],
	["dentist 25/12", "dentist", "2026-12-25 09:00"],
	["dentist 01/30/2036 at 11am", "dentist", "2036-01-30 11:00"],
	["dentist 2027-01-05", "dentist", "2027-01-05 09:00"],
	["dentist February 30", "dentist February 30", null],

	// Where the time sits, and what stays in the text
	["tomorrow at 10 call mom", "call mom", "2026-12-17 10:00"],
	["at 5pm call mom", "call mom", "2026-12-16 17:00"],
	["remind me to call mom tomorrow at 10", "call mom", "2026-12-17 10:00"],
	["remind me in 10 minutes to stretch", "stretch", "2026-12-16 10:10"],
	["remind me at 6pm that the shop closes", "the shop closes", "2026-12-16 18:00"],
	["Remind me to call the dentist tomorrow at 10am", "Call the dentist", "2026-12-17 10:00"],
	["congratulate John🎂 tomorrow at 10am", "congratulate John🎂", "2026-12-17 10:00"],
	["call 911 at 5pm", "call 911", "2026-12-16 17:00"],
	["buy 2 apples tomorrow", "buy 2 apples", "2026-12-17 09:00"],
	["flight UA 123 at 14:00", "flight UA 123", "2026-12-16 14:00"],
	["meet at 5 at Starbucks", "meet at Starbucks", "2026-12-16 17:00"],
	["read chapter 7 tomorrow", "read chapter 7", "2026-12-17 09:00"],
	["room 404 at 3pm tomorrow", "room 404", "2026-12-17 15:00"],
	["watch 24 tonight", "watch 24", "2026-12-16 21:00"],
	["CALL MOM TOMORROW AT 9AM", "CALL MOM", "2026-12-17 09:00"],
	["call mom, tomorrow, 9am", "call mom", "2026-12-17 09:00"],
	["buy bread\ntomorrow at 9", "buy bread", "2026-12-17 09:00"],
	["tomorrow at 9\nbuy bread", "buy bread", "2026-12-17 09:00"],
	["2 days trip", "2 days trip", null],
	["buy milk", "buy milk", null],
	["in 10 minutes", "", "2026-12-16 10:10"],

	// A bare number right after a day word is the hour
	["tomorrow 10", "", "2026-12-17 10:00"],
	["friday 18", "", "2026-12-18 18:00"],
	["gym today 5", "gym", "2026-12-16 17:00"],
	["gym tmrw 9", "gym", "2026-12-17 09:00"],
	["gym tomorow 10", "gym", "2026-12-17 10:00"],
	["dentist next monday 10", "dentist", "2026-12-21 10:00"],
	["movie tonight 9", "movie", "2026-12-16 21:00"],
	["gym day after tomorrow 8", "gym", "2026-12-18 08:00"],
	["gym tomorow morning 9", "gym", "2026-12-17 09:00"],
	["dentist mon 10", "dentist", "2026-12-21 10:00"],
	["gym tomorrow 07", "gym", "2026-12-17 07:00"],
	["tomorrow 10 with the design team", "with the design team", "2026-12-17 10:00"],
	["tomorrow 10, call mom", "call mom", "2026-12-17 10:00"],
	["tomorrow 10 class", "class", "2026-12-17 10:00"],
	["فردا ۱۰ جلسه", "جلسه", "2026-12-17 10:00"],
	["جمعه ۱۸ تولد علی", "تولد علی", "2026-12-18 18:00"],
	["فردا ۱۰ و نیم جلسه", "جلسه", "2026-12-17 10:30"],
	["امشب ۹ فیلم", "فیلم", "2026-12-16 21:00"],
	// ...but not a count of things, a unit, or an hour out of range
	["buy tomorrow 3 apples", "buy 3 apples", "2026-12-17 09:00"],
	["off friday 2 days", "off 2 days", "2026-12-18 09:00"],
	["call tomorrow 10 people", "call 10 people", "2026-12-17 09:00"],
	["read friday 10 pages", "read 10 pages", "2026-12-18 09:00"],
	["run tomorrow 5 km", "run 5 km", "2026-12-17 09:00"],
	["dentist friday 24", "dentist 24", "2026-12-18 09:00"],
	["فردا ۳ تا سیب بخر", "۳ تا سیب بخر", "2026-12-17 09:00"],
	["tickets friday 2 at 5pm", "tickets 2", "2026-12-18 17:00"],

	// Repeating
	["check the pie every 10 minutes", "check the pie", "2026-12-16 10:10", "minute"],
	["water every hour", "water", "2026-12-16 11:00", "hour"],
	["every 2 hours drink water", "drink water", "2026-12-16 12:00", "hour"],
	["water every day at 9am", "water", "2026-12-17 09:00", "day"],
	["water every morning", "water", "2026-12-17 09:00", "day"],
	["water every evening", "water", "2026-12-16 19:00", "day"],
	["water daily at 8", "water", "2026-12-17 08:00", "day"],
	["water every day at 9 and 21", "water", "2026-12-16 21:00", "day"],
	["water every other day", "water", "2026-12-18 09:00", "day"],
	["water every Monday", "water", "2026-12-21 09:00", "week"],
	["water the plants every Sunday at 1pm", "water the plants", "2026-12-20 13:00", "week"],
	["water every Monday and Wednesday at 10", "water", "2026-12-21 10:00", "week"],
	["on mondays and fridays gym at 7pm", "gym", "2026-12-18 19:00", "week"],
	["standup every weekday at 9:30", "standup", "2026-12-17 09:30", "week"],
	["water every weekend at 10", "water", "2026-12-19 10:00", "week"],
	["water every day except Sunday at 8", "water", "2026-12-17 08:00", "week"],
	["water every 2 weeks", "water", "2026-12-30 09:00", "week"],
	["pay for internet every 1st of the month", "pay for internet", "2027-01-01 09:00", "month"],
	["pay rent on the 1st of every month", "pay rent", "2027-01-01 09:00", "month"],
	["water every month on the 20th", "water", "2026-12-20 09:00", "month"],
	["water every 15th", "water", "2027-01-15 09:00", "month"],
	["water every last day of the month", "water", "2026-12-31 09:00", "month"],
	["water every year on March 5", "water", "2027-03-05 09:00", "year"],
	["birthday every March 5", "birthday", "2027-03-05 09:00", "year"],
	["water weekly", "water", "2026-12-23 09:00", "week"],
	["water every 30 minutes from 9 to 17", "water", "2026-12-16 10:30", "minute"],
	["water every day until Friday", "water", "2026-12-17 09:00", "day"],
	["water daily for 2 weeks", "water", "2026-12-17 09:00", "day"],
	["water every Friday at 18:30 starting next week", "water", "2026-12-25 18:30", "week"],
	["every day", "", "2026-12-17 09:00", "day"],

	// Persian
	["۲۰ دقیقه دیگه به مامان زنگ بزن", "به مامان زنگ بزن", "2026-12-16 10:20"],
	["یه ربع دیگه چای", "چای", "2026-12-16 10:15"],
	["یک ساعت و نیم دیگه جلسه", "جلسه", "2026-12-16 11:30"],
	["نیم ساعت دیگه", "", "2026-12-16 10:30"],
	["تا ۲ ساعت دیگه غذا", "غذا", "2026-12-16 12:00"],
	["بعد از ۳ روز", "", "2026-12-19 09:00"],
	["فردا ساعت ۱۰ صبح دندونپزشکی", "دندونپزشکی", "2026-12-17 10:00"],
	["فردا ساعت ۵ عصر کلاس", "کلاس", "2026-12-17 17:00"],
	["فردا صبح نون بخر", "نون بخر", "2026-12-17 09:00"],
	["امشب ساعت ۹ فیلم", "فیلم", "2026-12-16 21:00"],
	["ساعت ۸ و نیم شب شام", "شام", "2026-12-16 20:30"],
	["ساعت ۱۷:۳۰ جلسه", "جلسه", "2026-12-16 17:30"],
	["پنجشنبه ساعت ۱۰ جلسه", "جلسه", "2026-12-17 10:00"],
	["سه شنبه ساعت ۴ دکتر", "دکتر", "2026-12-22 16:00"],
	["سه‌شنبه ساعت ۴ دکتر", "دکتر", "2026-12-22 16:00"],
	["پس فردا ساعت ۷ پرواز", "پرواز", "2026-12-18 07:00"],
	["یادم بنداز فردا نون بخرم", "نون بخرم", "2026-12-17 09:00"],
	["فردا ساعت ۱۰ به علی زنگ بزن یادم بنداز", "به علی زنگ بزن", "2026-12-17 10:00"],
	["۱۵ دی جلسه", "جلسه", "2027-01-05 09:00"],
	["هر روز ساعت ۸ صبح قرص", "قرص", "2026-12-17 08:00", "day"],
	["هر شب ساعت ۱۱ مسواک", "مسواک", "2026-12-16 23:00", "day"],
	["هر شنبه و سه شنبه ساعت ۵ عصر باشگاه", "باشگاه", "2026-12-19 17:00", "week"],
	["شنبه‌ها ساعت ۹ کلاس", "کلاس", "2026-12-19 09:00", "week"],
	["هر ۲ ساعت آب بخور", "آب بخور", "2026-12-16 12:00", "hour"],
	["هر ماه ۱ام اجاره", "اجاره", "2026-12-22 09:00", "month"],
	["یک روز در میان ورزش", "ورزش", "2026-12-18 09:00", "day"],
	["call mom ۲۰ دقیقه دیگه", "call mom", "2026-12-16 10:20"],

	// The small hours of a night belong to the next day
	["sleep tonight at 1", "sleep", "2026-12-17 01:00"],
	["sleep tonight 1", "sleep", "2026-12-17 01:00"],
	["call tonight at 12", "call", "2026-12-17 00:00"],
	["call tonight at midnight", "call", "2026-12-17 00:00"],
	["party friday night at 2", "party", "2026-12-19 02:00"],
	["قرص امشب ساعت ۱", "قرص", "2026-12-17 01:00"],
	["water every night at 1", "water", "2026-12-17 01:00", "day"],

	// "starting at" is the start
	["stretch every hour starting at 11", "stretch", "2026-12-16 11:00", "hour"],
	["water every day starting at 9am", "water", "2026-12-17 09:00", "day"],

	// A range of hours goes off at its start; "N to M" in digits is a range
	["work tomorrow 9 to 5", "work", "2026-12-17 09:00"],
	["meeting tomorrow 7 to 9pm", "meeting", "2026-12-17 19:00"],
	["shop friday 10am-2pm", "shop", "2026-12-18 10:00"],
	["class tomorrow 9:30 till 11", "class", "2026-12-17 09:30"],
	["call at ten to five", "call", "2026-12-16 16:50"],
	["call at 10 minutes to 5", "call", "2026-12-16 16:50"],
	["score 2-1 tomorrow", "score 2-1", "2026-12-17 09:00"],

	// "until" a clock ends a short repeat
	["water every 10 minutes until 5", "water", "2026-12-16 10:10", "minute"],

	// Persian "next week"
	["دندونپزشکی جمعه هفته بعد", "دندونپزشکی", "2026-12-25 09:00"],
	["دندونپزشکی جمعه‌ی هفته‌ی بعد", "دندونپزشکی", "2026-12-25 09:00"],
	["دندونپزشکی جمعه بعد", "دندونپزشکی", "2026-12-18 09:00"],
];

describe("parse", () => {
	for (const [text, title, at, unit] of cases) {
		it(JSON.stringify(text), () => {
			const r = p(text);
			expect(r.title).toBe(title);
			if (at === null) {
				expect(r.when).toBeNull();
				return;
			}
			expect(r.when, `found: ${r.found.join(" | ")}`).not.toBeNull();
			expect(loc(r.when!.at)).toBe(at);
			if (unit) {
				expect(r.when!.kind).toBe("repeat");
				expect(r.when!.kind === "repeat" && r.when!.rule.unit).toBe(unit);
			} else expect(r.when!.kind).toBe("once");
		});
	}

	it("reads a past time as past, so the bot can say so", () => {
		const r = p("gym today at 1am");
		expect(r.when!.at).toBeLessThan(NOW);
	});

	it("reads 'tomorrow' before 4 AM as the coming day", () => {
		const late = Date.parse("2026-12-16T21:30:00Z"); // 01:00 on Dec 17 in Tehran
		expect(loc(p("milk tomorrow at 8", { now: late }).when!.at)).toBe("2026-12-17 08:00");
		expect(loc(p("milk tomorrow", { now: late }).when!.at)).toBe("2026-12-17 09:00");
		expect(loc(p("milk day after tomorrow", { now: late }).when!.at)).toBe("2026-12-18 09:00");
		expect(loc(p("فردا ساعت ۸ شیر", { now: late }).when!.at)).toBe("2026-12-17 08:00");
		expect(loc(p("milk today at 8", { now: late }).when!.at)).toBe("2026-12-17 08:00");
		expect(loc(p("milk in 1 day", { now: late }).when!.at)).toBe("2026-12-18 09:00");
		const four = Date.parse("2026-12-17T00:30:00Z"); // 04:00 on Dec 17 in Tehran
		expect(loc(p("milk tomorrow at 8", { now: four }).when!.at)).toBe("2026-12-18 08:00");
	});

	it("takes a bare number as a clock time only when answering 'when?'", () => {
		expect(p("5").when).toBeNull();
		expect(loc(p("5", { timeOnly: true }).when!.at)).toBe("2026-12-16 17:00");
		expect(loc(p("20 min", { timeOnly: true }).when!.at)).toBe("2026-12-16 10:20");
	});

	it("reads a bare hour after a day word when answering 'when?' too", () => {
		expect(loc(p("tomorrow 10", { timeOnly: true }).when!.at)).toBe("2026-12-17 10:00");
		expect(loc(p("friday 18", { timeOnly: true }).when!.at)).toBe("2026-12-18 18:00");
		expect(loc(p("فردا ۱۰", { timeOnly: true }).when!.at)).toBe("2026-12-17 10:00");
	});

	it("keeps 'tomorrow 3 hours' a duration", () => {
		const r = p("tomorrow 3 hours");
		expect(r.found).toContain("dur:3 hours");
		expect(r.found.some((f) => f.startsWith("time:"))).toBe(false);
		expect(loc(r.when!.at)).toBe("2026-12-16 13:00");
	});

	it("reads 03/04 in the chosen order", () => {
		expect(loc(p("x 03/04", { dateOrder: "mdy" }).when!.at)).toBe("2027-03-04 09:00");
		expect(loc(p("x 03/04", { dateOrder: "dmy" }).when!.at)).toBe("2027-04-03 09:00");
	});

	it("uses the chat's default time for a date alone", () => {
		expect(loc(p("x tomorrow", { defaultTime: 12 * 60 }).when!.at)).toBe("2026-12-17 12:00");
	});

	it("keeps going after the first time for repeats", () => {
		const r = p("water every Monday and Wednesday at 10");
		const rule = r.when!.kind === "repeat" ? r.when!.rule : null;
		const a = nextAfter(rule!, ZONE, r.when!.at)!;
		const b = nextAfter(rule!, ZONE, a)!;
		expect([loc(a), loc(b)]).toEqual(["2026-12-23 10:00", "2026-12-28 10:00"]);
	});

	it("stops a repeat at its end", () => {
		const r = p("water every day until Friday");
		const rule = r.when!.kind === "repeat" ? r.when!.rule : null;
		const times: string[] = [];
		let t: number | null = r.when!.at;
		while (t !== null && times.length < 5) {
			times.push(loc(t));
			t = nextAfter(rule!, ZONE, t);
		}
		expect(times).toEqual(["2026-12-17 09:00", "2026-12-18 09:00"]);
	});

	it("ends a short repeat at the next time 'until' names", () => {
		const until = (text: string, now = NOW) => {
			const r = p(text, { now });
			return r.when?.kind === "repeat" && r.when.rule.until !== undefined ? loc(r.when.rule.until) : null;
		};
		expect(until("water every 10 minutes until 5")).toBe("2026-12-16 17:00");
		expect(until("water every 10 minutes until 18:00")).toBe("2026-12-16 18:00");
		// Said at 19:00, the next 5 o'clock is in the morning.
		expect(until("water every 10 minutes until 5", Date.parse("2026-12-16T15:30:00Z"))).toBe("2026-12-17 05:00");
		// After a start, not after now. (Without the comma, "11 until 3" is a daily window.)
		expect(until("stretch every hour starting at 11, until 3")).toBe("2026-12-16 15:00");
	});

	it("keeps 'tonight at 1' tonight once the night has begun", () => {
		// 00:30 on Thursday in Tehran.
		const r = p("sleep tonight at 1", { now: Date.parse("2026-12-16T21:00:00Z") });
		expect(loc(r.when!.at)).toBe("2026-12-17 01:00");
	});

	it("leaves amounts alone in a range", () => {
		expect(p("buy 1 to 2 kg rice tomorrow").found.some((f) => f.startsWith("window"))).toBe(false);
		expect(p("call 555-1234 tomorrow").found.some((f) => f.startsWith("window"))).toBe(false);
	});

	it("repeats inside a window", () => {
		const r = p("water every 30 minutes from 9 to 17");
		const rule = r.when!.kind === "repeat" ? r.when!.rule : null;
		const evening = Date.parse("2026-12-16T13:20:00Z"); // 16:50 Tehran
		expect(loc(nextAfter(rule!, ZONE, evening)!)).toBe("2026-12-16 17:00");
		expect(loc(nextAfter(rule!, ZONE, evening + 15 * 60_000)!)).toBe("2026-12-17 09:00");
	});

	it("follows the Persian calendar for Persian monthly repeats", () => {
		const r = p("هر ماه ۱ام اجاره");
		const rule = r.when!.kind === "repeat" ? r.when!.rule : null;
		expect(rule!.cal).toBe("jalali");
		// 1 Dey, 1 Bahman, 1 Esfand 1405
		const a = r.when!.at;
		const b = nextAfter(rule!, ZONE, a)!;
		const c = nextAfter(rule!, ZONE, b)!;
		expect([loc(a), loc(b), loc(c)]).toEqual(["2026-12-22 09:00", "2027-01-21 09:00", "2027-02-20 09:00"]);
	});

	it("keeps wall-clock times across daylight saving", () => {
		const ny = "America/New_York";
		const now = Date.parse("2027-03-13T15:00:00Z"); // Sat 10:00 EST; clocks go forward Sunday
		const r = parse("every day at 9", { now, zone: ny });
		const rule = r.when!.kind === "repeat" ? r.when!.rule : null;
		const a = r.when!.at;
		const b = nextAfter(rule!, ny, a)!;
		expect([loc(a, ny), loc(b, ny)]).toEqual(["2027-03-14 09:00", "2027-03-15 09:00"]);
		expect(b - a).toBe(24 * 3_600_000);
	});
});

describe("alt: the other reading", () => {
	// Thursday, December 17th 2026, 10:00 in Tehran.
	const THU = Date.parse("2026-12-17T06:30:00Z");
	/** [when, alt] in local time, alt null when absent. */
	const both = (text: string, opts: Partial<Parameters<typeof parse>[1]> = {}) => {
		const r = p(text, opts);
		return [r.when ? loc(r.when.at) : null, r.alt ? loc(r.alt.at) : null];
	};

	it("offers the coming weekday for 'next friday'", () => {
		expect(both("dentist next friday 6pm", { now: THU })).toEqual(["2026-12-25 18:00", "2026-12-18 18:00"]);
		expect(both("dentist next Sunday")).toEqual(["2026-12-27 09:00", "2026-12-20 09:00"]);
		expect(p("dentist next friday 6pm", { now: THU }).alt!.kind).toBe("once");
	});

	it("prefers the weekday reading over the am/pm one", () => {
		expect(both("dentist next friday at 6", { now: THU })).toEqual(["2026-12-25 18:00", "2026-12-18 18:00"]);
	});

	it("has no weekday alt when both readings are the same day", () => {
		expect(both("dentist next Monday")).toEqual(["2026-12-21 09:00", null]);
		expect(both("dentist next Wednesday")).toEqual(["2026-12-23 09:00", null]);
		expect(both("dentist Friday after next")).toEqual(["2026-12-25 09:00", null]);
		expect(both("dentist this Friday")).toEqual(["2026-12-18 09:00", null]);
	});

	it("offers the coming Friday for 'جمعه هفته بعد'", () => {
		const r = p("دندونپزشکی جمعه هفته بعد");
		expect(loc(r.alt!.at)).toBe("2026-12-18 09:00");
	});

	it("offers the same day of the next Persian week for 'جمعه بعد'", () => {
		expect(both("جمعه بعد جلسه")).toEqual(["2026-12-18 09:00", "2026-12-25 09:00"]);
		for (const text of ["جمعهٔ بعد جلسه", "جمعه‌ی بعد جلسه", "جمعۀ بعد جلسه"]) {
			const r = p(text);
			expect(r.title, text).toBe("جلسه");
			expect([loc(r.when!.at), loc(r.alt!.at)], text).toEqual(["2026-12-18 09:00", "2026-12-25 09:00"]);
		}
		// Saturday starts the Persian week: the coming one is already next week's.
		expect(both("شنبه بعد جلسه")).toEqual(["2026-12-19 09:00", null]);
	});

	it("offers the other half of the day for a bare hour", () => {
		expect(both("dinner at 7")).toEqual(["2026-12-16 19:00", "2026-12-17 07:00"]);
		expect(both("dinner at 11")).toEqual(["2026-12-16 11:00", "2026-12-16 23:00"]);
		expect(both("dinner at 7:30")).toEqual(["2026-12-16 19:30", "2026-12-17 07:30"]);
		expect(both("call at 10", { now: Date.parse("2026-12-16T11:22:00Z") })).toEqual(["2026-12-16 22:00", "2026-12-17 10:00"]);
		expect(both("tomorrow 10")).toEqual(["2026-12-17 10:00", "2026-12-17 22:00"]);
		expect(both("in 2 days at 7")).toEqual(["2026-12-18 07:00", "2026-12-18 19:00"]);
		expect(both("dentist this Wednesday at 9")).toEqual(["2026-12-16 21:00", "2026-12-23 09:00"]);
		expect(both("ساعت ۵ کلاس")).toEqual(["2026-12-16 17:00", "2026-12-17 05:00"]);
		expect(both("5", { timeOnly: true })).toEqual(["2026-12-16 17:00", "2026-12-17 05:00"]);
	});

	it("has no alt when the time was clear, or the other half has passed", () => {
		for (const text of [
			"dinner 19:30",
			"dinner 7pm",
			"dinner at 7 in the morning",
			"dinner at 0730",
			"gym tomorrow 07",
			"dinner at noon",
			"dinner at midnight",
			"movie tonight 9",
			"gym tomorrow morning",
			"dentist friday",
			"call John in 20 minutes",
			"فردا ساعت ۱۰ صبح دندونپزشکی",
			"buy milk",
		]) {
			expect(p(text).alt, text).toBeUndefined();
		}
		// Today's 9:00 is gone, and "today" can't move to another day.
		expect(both("gym today at 9")).toEqual(["2026-12-16 21:00", null]);
		expect(both("gym today 5")).toEqual(["2026-12-16 17:00", null]);
	});

	it("offers the same repeat at the other half of the day", () => {
		const r = p("water every day at 7");
		expect(r.when!.kind === "repeat" && r.when!.rule.times).toEqual([7 * 60]);
		expect(loc(r.when!.at)).toBe("2026-12-17 07:00");
		expect(r.alt!.kind).toBe("repeat");
		const rule = r.alt!.kind === "repeat" ? r.alt!.rule : null;
		expect(rule!.unit).toBe("day");
		expect(rule!.times).toEqual([19 * 60]);
		expect(loc(r.alt!.at)).toBe("2026-12-16 19:00");
		expect(nextAfter(rule!, ZONE, r.alt!.at)).toBe(r.alt!.at + 86_400_000);

		const weekly = p("gym every Monday at 6");
		const wr = weekly.alt!.kind === "repeat" ? weekly.alt!.rule : null;
		expect([loc(weekly.when!.at), loc(weekly.alt!.at)]).toEqual(["2026-12-21 18:00", "2026-12-21 06:00"]);
		expect(wr!.weekdays).toEqual([1]);
	});

	it("has no alt for repeats with several times, a clear time, or minute and hour steps", () => {
		expect(p("water every day at 9 and 21").alt).toBeUndefined();
		expect(p("water every day at 9am").alt).toBeUndefined();
		expect(p("water every morning at 7").alt).toBeUndefined();
		expect(p("stretch every 2 hours at 8").alt).toBeUndefined();
		expect(p("water every day").alt).toBeUndefined();
	});
});

describe("defaulted", () => {
	it("is set when the time of day came from the default", () => {
		for (const text of ["pay rent on the 1st of every month", "dentist friday", "in 2 days", "gym tomorrow", "water every Monday", "dentist next Sunday", "buy tomorrow 3 apples", "فردا نون بخر"]) {
			expect(p(text).defaulted, text).toBe(true);
		}
	});

	it("is absent for a clock, a part of day, or a time from now", () => {
		for (const text of ["gym tomorrow morning", "call John in 20 minutes", "dinner at 7", "water every morning", "tomorrow 10", "movie tonight", "in 2 days at 7", "water every day at 9am", "فردا صبح نون بخر", "buy milk"]) {
			expect(p(text).defaulted, text).toBeUndefined();
		}
	});
});

describe("day labels late at night", () => {
	it("names the day instead of saying tomorrow before 4 AM", async () => {
		const { when } = await import("../src/format.ts");
		const late = Date.parse("2026-12-16T22:00:00Z"); // 01:30 on Thu Dec 17 in Tehran
		const fri = Date.parse("2026-12-18T17:09:00Z"); // Fri 20:39
		const thu = Date.parse("2026-12-17T04:30:00Z"); // Thu 08:00
		const en = { lang: "en" as const, zone: ZONE, h12: false, order: "dmy" as const };
		expect(when(fri, en, late)).toBe("Friday at 20:39");
		expect(when(thu, en, late)).toBe("today at 08:00");
		expect(when(fri, en, NOW)).toBe("Friday at 20:39");
		expect(when(thu, en, NOW)).toBe("tomorrow at 08:00");
	});
});
