// Natural-language reminders, in English and Persian, with plain patterns.
//
// parse("call mom tomorrow at 5pm") finds the parts that say when (here
// "tomorrow" and "at 5pm"), turns them into a time or a repeating rule, and
// keeps the rest as the reminder's text. No model, no network: a few dozen
// regular expressions run over the message and a resolver combines what they
// found. Each pattern produces a component (a duration, a clock time, a date,
// a repeat...) with the span of text it covers; overlapping candidates are
// settled by length, and only the spans the resolver actually uses are cut
// from the text.

import { toGregorian, toJalali, jalaliMonthDays } from "./jalali.ts";
import { nextAfter, type Rule, type Unit } from "./recur.ts";
import { addDays, daysIn, fromWall, MINUTE, toWall, type Wall } from "./time.ts";

export type When = { kind: "once"; at: number } | { kind: "repeat"; rule: Rule; at: number };

export interface ParseOptions {
	now: number;
	zone: string;
	/** How to read 03/04: day first or month first. Dots are always day first. */
	dateOrder?: "dmy" | "mdy";
	/** Time of day, in minutes, for a date given without one. */
	defaultTime?: number;
	/** The whole message is an answer to "when?": allow bare "20 min", "5". */
	timeOnly?: boolean;
}

export interface Parsed {
	/** The reminder's text, with the time phrases taken out. */
	title: string;
	when: When | null;
	/** The other reasonable reading, when the parser had to choose between two. Absent when the text was unambiguous. */
	alt?: When;
	/** The time of day came from opts.defaultTime: a date or repeat given with no clock and no part of day. */
	defaulted?: boolean;
	/** What was understood, for debugging: component kinds and their text. */
	found: string[];
}

// ---------------------------------------------------------------------------
// Components

type Dur = { y: number; mo: number; w: number; d: number; h: number; mi: number; s: number };
type Mer = "am" | "pm";
type Part = "morning" | "noon" | "afternoon" | "evening" | "night" | "midnight";
type Clock = { h: number; mi: number; mer?: Mer; strong: boolean; /** Written as 24-hour (07:30, 0730): no am/pm guessing. */ h24?: boolean };
type DateSpec =
	| { k: "rel"; days: number }
	| { k: "wd"; wd: number; mod?: "this" | "next" | "nextweek" | "after"; /** Weeks start on Saturday (Persian), not Monday. */ satWeek?: boolean }
	| { k: "ymd"; y?: number; m: number; d: number; cal?: "jalali" }
	| { k: "mday"; d: number; cal?: "jalali" }
	| { k: "nextunit"; unit: "week" | "month" | "year" }
	| { k: "weekend" }
	| { k: "eom" };
type RecSpec = { unit: Unit; every: number; weekdays?: number[]; monthDays?: number[]; part?: Part; cal?: "jalali" };

type Comp =
	| { t: "dur"; dur: Dur }
	| { t: "time"; list: Clock[] }
	| { t: "part"; part: Part }
	| { t: "date"; date: DateSpec; part?: Part }
	| { t: "rec"; rec: RecSpec }
	| { t: "window"; a: Clock; b: Clock }
	| { t: "until" }
	| { t: "from" }
	| { t: "except"; days: number[] }
	| { t: "for"; dur: Dur };

interface Hit {
	start: number;
	end: number;
	comp: Comp;
	/** Lower wins a tie in length. */
	prio: number;
	used?: boolean;
}

// ---------------------------------------------------------------------------
// Text helpers

// Word edges. A plain class compiles far faster than \p{L} (which matters on a
// cold isolate): Latin, Cyrillic, Arabic script and digits.
const WORD = "A-Za-z0-9_\\u00C0-\\u024F\\u0400-\\u04FF\\u0600-\\u06FF\\uFB50-\\uFDFF\\uFE70-\\uFEFF";
const L = `(?<![${WORD}])`;
const R = `(?![${WORD}])`;
const NOT_LETTER = "(?![A-Za-z\\u00C0-\\u024F\\u0400-\\u04FF\\u0600-\\u06FF])";

/** Same length as the input, so indexes map straight back to the original. */
export function normalize(s: string): string {
	let out = "";
	for (const ch of s) {
		const c = ch.codePointAt(0)!;
		let r = ch;
		if (c >= 0x06f0 && c <= 0x06f9) r = String(c - 0x06f0);
		else if (c >= 0x0660 && c <= 0x0669) r = String(c - 0x0660);
		else if (ch === "ي" || ch === "ى") r = "ی";
		else if (ch === "ك") r = "ک";
		else if (ch === "ۀ") r = "ه"; // "جمعۀ بعد": heh with the ezafe on it
		else if (ch === "‌" || ch === " " || ch === "\n" || ch === "\t" || ch === "\r") r = " ";
		else if (ch === "’" || ch === "‘") r = "'";
		else if (ch === "،") r = ",";
		else if (ch === "٫") r = ".";
		else {
			const low = ch.toLowerCase();
			if (low.length === ch.length) r = low;
		}
		// Keep one UTF-16 unit per unit of the original.
		if (r.length !== ch.length) r = r.length > ch.length ? r.slice(0, ch.length) : r.padEnd(ch.length, " ");
		out += r;
	}
	return out;
}

const EN_NUM: Record<string, number> = {
	a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
	eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18,
	nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100,
	couple: 2, "a couple": 2, "a couple of": 2, "couple of": 2, few: 3, "a few": 3, several: 3, half: 0.5, "a half": 0.5,
};
const EN_ONES = "one|two|three|four|five|six|seven|eight|nine";
const EN_NUM_RE = `(?:\\d+(?:[.,]\\d+)?|(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:[- ](?:${EN_ONES}))?|${EN_ONES}|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|hundred|an?|a couple(?: of)?|couple(?: of)?|a few|few|several)`;

const FA_ONES: Record<string, number> = {
	یک: 1, یه: 1, دو: 2, سه: 3, چهار: 4, پنج: 5, شش: 6, شیش: 6, هفت: 7, هشت: 8, نه: 9,
};
const FA_NUM: Record<string, number> = {
	...FA_ONES, ده: 10, یازده: 11, دوازده: 12, سیزده: 13, چهارده: 14, پانزده: 15, پونزده: 15, شانزده: 16, شونزده: 16,
	هفده: 17, هیفده: 17, هجده: 18, هیجده: 18, نوزده: 19, بیست: 20, سی: 30, چهل: 40, پنجاه: 50, شصت: 60, صد: 100,
	چند: 3, نیم: 0.5,
};
const FA_TENS = "بیست|سی|چهل|پنجاه";
const FA_NUM_RE = `(?:\\d+(?:[.,]\\d+)?|(?:${FA_TENS})(?: ?و ?(?:${Object.keys(FA_ONES).join("|")}))?|${Object.keys(FA_NUM)
	.sort((a, b) => b.length - a.length)
	.join("|")})`;

function num(raw: string): number {
	const s = raw.trim().replace(/\s+/g, " ");
	if (/^\d/.test(s)) return Number(s.replace(",", "."));
	if (s in EN_NUM) return EN_NUM[s]!;
	if (s in FA_NUM) return FA_NUM[s]!;
	const en = /^(twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)[- ](\w+)$/.exec(s);
	if (en) return EN_NUM[en[1]!]! + EN_NUM[en[2]!]!;
	const fa = /^(\S+) ?و ?(\S+)$/.exec(s);
	if (fa && fa[1]! in FA_NUM && fa[2]! in FA_NUM) return FA_NUM[fa[1]!]! + FA_NUM[fa[2]!]!;
	return NaN;
}

const WD_EN: [RegExp, number][] = [
	[/^sun/, 0], [/^mon/, 1], [/^tue/, 2], [/^wed/, 3], [/^thu/, 4], [/^fri/, 5], [/^sat/, 6],
];
function wdEn(s: string): number {
	for (const [re, n] of WD_EN) if (re.test(s)) return n;
	return -1;
}
const WD_EN_FULL = "(?:sunday|monday|tuesday|wednesday|thursday|friday|saturday)";
const WD_EN_ANY = "(?:sun(?:day)?|mon(?:day)?|tue(?:s(?:day)?)?|wed(?:s|nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?)";

const WD_FA: Record<string, number> = { شنبه: 6, "یک شنبه": 0, یکشنبه: 0, "دو شنبه": 1, دوشنبه: 1, "سه شنبه": 2, سهشنبه: 2, "چهار شنبه": 3, چهارشنبه: 3, "پنج شنبه": 4, پنجشنبه: 4, جمعه: 5 };
const WD_FA_RE = "(?:یک ?شنبه|دو ?شنبه|سه ?شنبه|چهار ?شنبه|پنج ?شنبه|شنبه|جمعه)";
function wdFa(s: string): number {
	return WD_FA[s.replace(/\s+/g, " ")] ?? WD_FA[s.replace(/\s+/g, "")] ?? -1;
}

const MONTHS_EN = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH_EN_RE = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
function monthEn(s: string): number {
	return MONTHS_EN.indexOf(s.slice(0, 3)) + 1;
}
const MONTHS_FA = ["فروردین", "اردیبهشت", "خرداد", "تیر", "مرداد", "شهریور", "مهر", "آبان", "آذر", "دی", "بهمن", "اسفند"];
const MONTH_FA_RE = `(?:${MONTHS_FA.join("|")})`;
const MONTHS_FA_GREG = ["ژانویه", "فوریه", "مارس", "آوریل", "مه", "ژوئن", "ژوئیه", "اوت", "سپتامبر", "اکتبر", "نوامبر", "دسامبر"];
const MONTH_FA_GREG_RE = `(?:${MONTHS_FA_GREG.join("|")}|جولای|آگوست)`;
function monthFaGreg(s: string): number {
	if (s === "جولای") return 7;
	if (s === "آگوست") return 8;
	return MONTHS_FA_GREG.indexOf(s) + 1;
}

// Units, English and Persian, to a duration field.
function unitKey(u: string): keyof Dur | null {
	const s = u.toLowerCase();
	if (/^(s|secs?|seconds?|ثانیه)$/.test(s)) return "s";
	if (/^(m|mins?|minutes?|mn|دقیقه|دیقه)$/.test(s)) return "mi";
	if (/^(h|hrs?|hours?|ساعت)$/.test(s)) return "h";
	if (/^(d|days?|روز)$/.test(s)) return "d";
	if (/^(w|wks?|weeks?|هفته)$/.test(s)) return "w";
	if (/^(mos?|months?|ماه)$/.test(s)) return "mo";
	if (/^(y|yrs?|years?|سال)$/.test(s)) return "y";
	return null;
}
const UNIT_EN_RE = "(?:seconds?|secs?|s|minutes?|mins?|mn|m|hours?|hrs?|h|days?|d|weeks?|wks?|w|months?|mos?|years?|yrs?|y)";
const UNIT_EN_LONG = "(?:seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|wks?|months?|years?|yrs?)";
const DIGITS = "\\d+(?:[.,]\\d+)?";
const UNIT_FA_RE = "(?:ثانیه|دقیقه|دیقه|ساعت|روز|هفته|ماه|سال)";

const emptyDur = (): Dur => ({ y: 0, mo: 0, w: 0, d: 0, h: 0, mi: 0, s: 0 });

function addAmount(d: Dur, n: number, key: keyof Dur) {
	// Fractions roll down to the next unit: 1.5 hours is 90 minutes.
	const down: Partial<Record<keyof Dur, [keyof Dur, number]>> = { y: ["mo", 12], mo: ["d", 30], w: ["d", 7], d: ["h", 24], h: ["mi", 60], mi: ["s", 60] };
	const whole = Math.floor(n);
	d[key] += whole;
	const frac = n - whole;
	if (frac > 0) {
		const [k, f] = down[key] ?? ["s", 0];
		d[k] += Math.round(frac * f);
	}
}

/** Reads "1 hour 30 minutes", "2h30m", "an hour and a half" (English). */
function durEn(text: string): Dur | null {
	const d = emptyDur();
	let any = false;
	// "half an hour" first, so its "an hour" isn't counted again.
	let rest = text;
	const halves: [RegExp, keyof Dur, number][] = [
		[/(^|\s)half\s+(?:an?|one)\s+hour/, "mi", 30],
		[/(?:a\s+)?quarter(?:\s+of\s+an)?\s+hour/, "mi", 15],
		[/half\s+(?:a|one)\s+day/, "h", 12],
	];
	for (const [re, k, n] of halves) {
		if (re.test(rest)) {
			d[k] += n;
			any = true;
			rest = rest.replace(re, " ");
		}
	}
	const re = new RegExp(`(?:(?<!\\d)(${DIGITS})\\s*-?\\s*(${UNIT_EN_RE})|${L}(${EN_NUM_RE})\\s+-?\\s*(${UNIT_EN_LONG}))${NOT_LETTER}(\\s+and\\s+a\\s+half)?`, "gu");
	for (const m of rest.matchAll(re)) {
		const n = num(m[1] ?? m[3]!);
		const k = unitKey(m[2] ?? m[4]!);
		if (!k || !Number.isFinite(n)) continue;
		addAmount(d, n + (m[5] ? 0.5 : 0), k);
		any = true;
	}
	return any ? d : null;
}

/** Reads "۲ ساعت و نیم", "یه ربع", "یک ساعت و ۲۰ دقیقه" (Persian). */
function durFa(text: string): Dur | null {
	const d = emptyDur();
	let any = false;
	const re = new RegExp(`(${FA_NUM_RE})\\s*(${UNIT_FA_RE})(\\s*و\\s*نیم)?`, "gu");
	for (const m of text.matchAll(re)) {
		const n = num(m[1]!);
		const k = unitKey(m[2]!);
		if (!k || !Number.isFinite(n)) continue;
		addAmount(d, n + (m[3] ? 0.5 : 0), k);
		any = true;
	}
	const q = /(یه|یک|دو|سه|\d)\s*ربع/u.exec(text);
	if (q) {
		d.mi += 15 * (num(q[1]!) || 1);
		any = true;
	}
	return any ? d : null;
}

/** Whole days, weeks, months or years only: those land on a time of day. */
function durDayish(d: Dur): boolean {
	return d.h === 0 && d.mi === 0 && d.s === 0 && d.y + d.mo + d.w + d.d > 0;
}

// ---------------------------------------------------------------------------
// Patterns

type Make = (m: RegExpExecArray, s: string) => Comp | null;
interface Pattern {
	re: RegExp;
	make: Make;
	prio: number;
}
const patterns: Pattern[] = [];
function P(src: string, make: Make, prio = 5) {
	patterns.push({ re: new RegExp(src, "gu"), make, prio });
}

function meridiem(s: string | undefined): Mer | undefined {
	if (!s) return undefined;
	const c = s.replace(/[.\s]/g, "");
	if (c.startsWith("a")) return "am";
	if (c.startsWith("p")) return "pm";
	return undefined;
}

function clock(h: number, mi: number, mer: Mer | undefined, strong: boolean): Clock | null {
	if (!Number.isInteger(h) || !Number.isInteger(mi) || mi < 0 || mi > 59 || h < 0) return null;
	if (mer) {
		if (h < 1 || h > 12) return h >= 13 && h <= 23 ? { h, mi, strong } : null; // "13pm" is still 13:00
	} else if (h > 24) return null;
	return { h: h === 24 ? 0 : h, mi, mer, strong };
}

function partOf(s: string | undefined): Part | undefined {
	if (!s) return undefined;
	if (/morning|صبح|بامداد/.test(s)) return "morning";
	if (/afternoon|بعد ?از ?ظهر|عصر/.test(s)) return "afternoon";
	if (/noon|midday|^ظهر$/.test(s)) return "noon";
	if (/evening|غروب/.test(s)) return "evening";
	if (/midnight|نیمه ?شب/.test(s)) return "midnight";
	if (/night|tonight|شب/.test(s)) return "night";
	return undefined;
}

const MER = "(a\\.?\\s?m\\.?|p\\.?\\s?m\\.?|am|pm|a|p)";
const MER_NC = "(?:a\\.?\\s?m\\.?|p\\.?\\s?m\\.?|am|pm|a|p)";
const AT = "(?:(?:at|@|by|around|about|before|after|till|until|from|to|ca\\.?)\\s+)";
const EN_PART_SUFFIX = "(?:\\s*(?:in the|at|this)?\\s*(morning|afternoon|evening|night|tonight))?";

// A single clock time, English. Groups: 1 h, 2 min, 3 meridiem.
const T_COLON = `(\\d{1,2})[:.](\\d{2})(?:\\s*${MER}${R})?`;
const T_MER = `(\\d{1,2})\\s*${MER}${R}`;

function clockFromColon(m: string[], o: number): Clock | null {
	return clock(Number(m[o]), Number(m[o + 1]), meridiem(m[o + 2]), true);
}

/** One clock time from free text (used inside lists). */
function clockText(raw: string, allowBare: boolean): Clock | null {
	const s = raw.trim();
	let m = new RegExp(`^${T_COLON}$`, "u").exec(s);
	if (m) {
		const c = clockFromColon(m, 1);
		if (c && !c.mer && /^0\d/.test(s)) c.h24 = true;
		return c;
	}
	m = new RegExp(`^${T_MER}$`, "u").exec(s);
	if (m) return clock(Number(m[1]), 0, meridiem(m[2]), true);
	// Noon is said in full: no am/pm to guess (12 am would be midnight).
	if (/^(noon|midday)$/.test(s)) return { h: 12, mi: 0, mer: "pm", strong: true };
	if (s === "midnight") return { h: 0, mi: 0, strong: true };
	m = /^(\d{1,2})(\d{2})$/.exec(s);
	if (m && allowBare) {
		const c = clock(Number(m[1]), Number(m[2]), undefined, true);
		if (c) c.h24 = true;
		return c;
	}
	m = /^(\d{1,2})(?:\s*o'?clock)?$/.exec(s);
	if (m && allowBare) return clock(Number(m[1]), 0, undefined, false);
	const w = /^(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)(?:\s*o'?clock)?$/.exec(s);
	if (w && allowBare) return clock(EN_NUM[w[1]!]!, 0, undefined, false);
	return null;
}

const ONE_CLOCK = `(?:\\d{1,2}[:.]\\d{2}(?:\\s*${MER_NC}${R})?|\\d{1,2}\\s*${MER_NC}${R}|noon|midday|midnight|\\d{3,4}${R}|\\d{1,2}(?:\\s*o'?clock)?${R}|(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)(?:\\s*o'?clock)?${R})`;
const STRONG_CLOCK = `(?:\\d{1,2}[:.]\\d{2}(?:\\s*${MER_NC}${R})?|\\d{1,2}\\s*${MER_NC}${R}|noon|midday|midnight|\\d{1,2}\\s*o'?clock)`;

/** "at 1 at night", "tonight at 12": hours 1 to 4 and 12 at night are after midnight. */
function smallHours(part: Part | undefined, h: number): boolean {
	return part === "night" && (h <= 4 || h === 12);
}

function partToMer(p: Part | undefined): Mer | undefined {
	if (p === "morning") return "am";
	if (p === "afternoon" || p === "evening" || p === "night") return "pm";
	return undefined;
}

function clockList(text: string, allowBare: boolean, part?: Part): Clock[] | null {
	const items = text.split(/\s*(?:,|\band\b|&|\bو\b)\s*/u).filter(Boolean);
	const out: Clock[] = [];
	for (const it of items) {
		const c = clockText(it, allowBare);
		if (!c) return null;
		out.push(c);
	}
	// "at 7 in the evening": the part decides am/pm for bare hours.
	const pm = partToMer(part);
	if (pm) for (const c of out) if (!c.mer && c.h >= 1 && c.h <= 12) c.mer = smallHours(part, c.h) ? "am" : pm;
	return out.length ? out : null;
}

// ---- English -------------------------------------------------------------

// Repeats. "every 10 minutes", "every other day", "every 2 weeks".
P(`${L}(?:every|each)\\s+(other\\s+|second\\s+)?(?:(${EN_NUM_RE})\\s+)?(seconds?|minutes?|mins?|hours?|hrs?|days?|weeks?|wks?|months?|years?)${R}`, (m) => {
	const k = unitKey(m[3]!);
	const unit = ({ s: "minute", mi: "minute", h: "hour", d: "day", w: "week", mo: "month", y: "year" } as const)[k!];
	let every = m[2] ? num(m[2]) : 1;
	if (k === "s") every = Math.max(1, Math.round(every / 60));
	if (m[1]) every *= 2;
	if (!Number.isFinite(every) || every <= 0) return null;
	return { t: "rec", rec: { unit, every: Math.max(1, Math.round(every)) } };
});
P(`${L}(daily|everyday|every\\s+single\\s+day|hourly|weekly|bi-?weekly|fortnightly|monthly|yearly|annually)${R}`, (m) => {
	const s = m[1]!;
	if (/hour/.test(s)) return { t: "rec", rec: { unit: "hour", every: 1 } };
	if (/bi-?week|fortnight/.test(s)) return { t: "rec", rec: { unit: "week", every: 2 } };
	if (/week/.test(s)) return { t: "rec", rec: { unit: "week", every: 1 } };
	if (/month/.test(s)) return { t: "rec", rec: { unit: "month", every: 1 } };
	if (/year|annual/.test(s)) return { t: "rec", rec: { unit: "year", every: 1 } };
	return { t: "rec", rec: { unit: "day", every: 1 } };
});
P(`${L}(?:every|each)\\s+(morning|afternoon|evening|night|noon|midnight)${R}`, (m) => ({ t: "rec", rec: { unit: "day", every: 1, part: partOf(m[1]) } }));
P(`${L}(?:every|each|on)\\s+(?:week ?days?|workdays?|working days?|business days?)${R}`, () => ({ t: "rec", rec: { unit: "week", every: 1, weekdays: [1, 2, 3, 4, 5] } }));
P(`${L}(?:every|each|on)\\s+week-?ends?${R}`, () => ({ t: "rec", rec: { unit: "week", every: 1, weekdays: [0, 6] } }));
// "every monday and thursday", "on mondays", "mondays and fridays"
P(
	`${L}(?:(every|each|on)\\s+)?(${WD_EN_ANY}s?(?:\\s*(?:,|and|&|/|or)\\s*(?:on\\s+)?${WD_EN_ANY}s?)*)${R}`,
	(m) => {
		const words = m[2]!.split(/\s*(?:,|&|\/|\band\b|\bor\b|\bon\b)\s*/).filter(Boolean);
		const plural = words.some((w) => w.endsWith("s") && !/^(tues|thurs|weds)$/.test(w));
		const every = m[1] === "every" || m[1] === "each";
		const days = words.map(wdEn);
		if (days.some((d) => d < 0)) return null;
		const allFull = words.every((w) => new RegExp(`^${WD_EN_FULL}s?$`).test(w));
		if (!every && !plural) return null; // one weekday is a date, handled below
		if (!every && !allFull) return null; // "sat", "sun" alone are too often words
		return { t: "rec", rec: { unit: "week", every: 1, weekdays: [...new Set(days)].sort() } };
	},
	4,
);
// "every 15th", "every 1st of the month", "the 1st of every month", "every last day of the month"
P(`${L}(?:every|each)\\s+(?:the\\s+)?(\\d{1,2})(?:st|nd|rd|th)?(?:\\s+(?:day\\s+)?of\\s+(?:the|each|every)\\s+month)?${R}`, (m) => {
	const d = Number(m[1]);
	return d >= 1 && d <= 31 ? { t: "rec", rec: { unit: "month", every: 1, monthDays: [d] } } : null;
}, 4);
P(`${L}(?:on\\s+)?(?:the\\s+)?(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:day\\s+)?of\\s+(?:each|every)\\s+month${R}`, (m) => {
	const d = Number(m[1]);
	return d >= 1 && d <= 31 ? { t: "rec", rec: { unit: "month", every: 1, monthDays: [d] } } : null;
});
P(`${L}(?:every|each)\\s+(?:the\\s+)?last\\s+day\\s+of\\s+(?:the|each|every)\\s+month${R}|${L}(?:on\\s+)?(?:the\\s+)?last\\s+day\\s+of\\s+(?:each|every)\\s+month${R}`, () => ({ t: "rec", rec: { unit: "month", every: 1, monthDays: [-1] } }));
// Without "every" it's one date: "on the last day of the month".
P(`${L}(?:on\\s+)?(?:the\\s+)?last\\s+day\\s+of\\s+(?:the\\s+|this\\s+)?month${R}`, () => ({ t: "date", date: { k: "eom" } }));
// "every march 5", "every 5th of march" -> yearly; the date part comes from the date pattern.
P(`${L}(?:every|each)\\s+(?=(?:the\\s+)?\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH_EN_RE}${R}|${MONTH_EN_RE}\\s+\\d)`, () => ({ t: "rec", rec: { unit: "year", every: 1 } }));
P(`${L}except\\s+((?:${WD_EN_ANY}s?(?:\\s*(?:,|and|&|or)\\s*)?)+)`, (m) => {
	const days = m[1]!.split(/\s*(?:,|and|&|or)\s*/).filter(Boolean).map(wdEn);
	return days.length && days.every((d) => d >= 0) ? { t: "except", days } : null;
});
P(`${L}(?:until|till|til|untill|through|thru|up to)${R}`, () => ({ t: "until" }), 9);
// Not "at": "starting at 9" is the marker and then a clock, which the resolver binds to it.
P(`${L}(?:starting|beginning|from|start)(?:\\s+(?:on|from))?${R}`, () => ({ t: "from" }), 9);
P(`${L}for\\s+(?:the\\s+next\\s+)?((?:${EN_NUM_RE})\\s*(?:days?|weeks?|months?|years?))${R}`, (m) => {
	const d = durEn(m[1]!);
	return d ? { t: "for", dur: d } : null;
});
// "from 9 to 17", "between 9am and 5pm"
P(`${L}(?:from|between)\\s+(${ONE_CLOCK})\\s*(?:to|till|until|and|-|–)\\s*(${ONE_CLOCK})`, (m) => {
	const a = clockText(m[1]!, true);
	const b = clockText(m[2]!, true);
	return a && b ? { t: "window", a, b } : null;
}, 3);

// "9 to 5", "10am-2pm", "9:30 till 11": a range without "from". With a dash, one end
// needs a colon or am/pm, so scores and counts ("2-1", "3-4") stay text.
const RANGE_END = `(?:\\d{1,2}(?:[:.]\\d{2})?(?:\\s*${MER_NC}${R})?|noon|midnight)`;
P(`${L}(${RANGE_END})\\s*(to|till|until|-|–)\\s*(${RANGE_END})${R}(?![-/.:]?\\d)`, (m, s) => {
	if (/^[-–]$/.test(m[2]!) && !/[:.]|[ap]/.test(m[1]! + m[3]!)) return null;
	// "2 to 3 people", "1 to 2 hours" are amounts.
	if (!hourMayFollow(s.slice(m.index + m[0].length))) return null;
	const a = clockText(m[1]!.replace(".", ":"), true);
	const b = clockText(m[3]!.replace(".", ":"), true);
	return a && b ? { t: "window", a, b } : null;
}, 3);

// Durations. "in 20 minutes", "after 2h", "1 hour 30 minutes later", "in an hour and a half"
const AMOUNT_EN = `(?:${DIGITS}\\s*-?\\s*${UNIT_EN_RE}|${EN_NUM_RE}\\s+-?\\s*${UNIT_EN_LONG})${NOT_LETTER}(?:\\s+and\\s+a\\s+half)?`;
const CHAIN_EN = `(?:half\\s+(?:an?|one)\\s+hour|(?:a\\s+)?quarter(?:\\s+of\\s+an)?\\s+hour|half\\s+(?:a|one)\\s+day|${AMOUNT_EN}(?:\\s*(?:,|and)?\\s*${AMOUNT_EN})*)`;
P(`${L}(?:in|after|within)\\s+(?:about\\s+|around\\s+|another\\s+|like\\s+)?(${CHAIN_EN})`, (m) => {
	const d = durEn(m[1]!);
	return d ? { t: "dur", dur: d } : null;
}, 2);
P(`${L}(${CHAIN_EN})\\s+(?:later|from\\s+now|after|hence)${R}`, (m) => {
	const d = durEn(m[1]!);
	return d ? { t: "dur", dur: d } : null;
}, 2);
// Bare "20 min" at the very start or end: only short units, so "2 days trip" stays text.
P(`(?:^\\s*(${CHAIN_EN})(?=\\s|$|[,:.!-])|(?<=\\s)(${CHAIN_EN})\\s*[.!]?\\s*$)`, (m, s) => {
	const text = (m[1] ?? m[2])!;
	const d = durEn(text);
	if (!d) return null;
	if (durDayish(d) && !/\b(day|week|month|year)s?\b/.test(s.trim()) ) return null;
	if (!(d.h || d.mi || d.s) && s.trim() !== text.trim()) return null;
	if (/^\d+\s*[mhs]$/.test(text.trim()) === false && /^\d+$/.test(text.trim())) return null;
	return { t: "dur", dur: d };
}, 6);

// Clock times. "at 7", "at 7pm and 9pm", "19:30", "7.30pm", "at 7 in the evening"
P(`${L}${AT}(${ONE_CLOCK}(?:\\s*(?:,|and|&)\\s*(?:at\\s+)?${ONE_CLOCK})*)${EN_PART_SUFFIX}`, (m) => {
	const part = partOf(m[2]);
	const list = clockList(m[1]!.replace(/\bat\s+/g, ""), true, part);
	return list ? { t: "time", list } : null;
}, 1);
P(`${L}(${STRONG_CLOCK}(?:\\s*(?:,|and|&)\\s*${STRONG_CLOCK})*)${EN_PART_SUFFIX}`, (m) => {
	const part = partOf(m[2]);
	const list = clockList(m[1]!, false, part) ?? clockList(m[1]!.replace(/\s*o'?clock/g, ""), true, part);
	return list ? { t: "time", list } : null;
}, 2);
// "half past 8", "quarter to 9", "20 past 9", "10 to 5"
P(`${L}(?:at\\s+)?(half|(?:a\\s+)?quarter|\\d{1,2}|${EN_ONES}|ten|twenty|twenty-five|twenty five)\\s+(?:minutes?\\s+)?(past|after|to|till|before)\\s+(\\d{1,2}|${EN_ONES}|ten|eleven|twelve)(?:\\s*${MER}${R})?${R}${EN_PART_SUFFIX}`, (m) => {
	const q = m[1]!;
	const mins = q === "half" ? 30 : /quarter/.test(q) ? 15 : num(q.replace(" ", "-"));
	let h = num(m[3]!);
	if (!Number.isFinite(mins) || !Number.isFinite(h) || mins >= 60 || h > 12) return null;
	// In digits, "9 to 5" and "10 till 2" are ranges of hours; "10 minutes to 5" and "ten to five" are 4:50.
	if (/^\d/.test(q) && /to|till|before/.test(m[2]!) && !/minute/.test(m[0])) return null;
	let mi = mins;
	if (/to|till|before/.test(m[2]!)) {
		h = h === 1 ? 12 : h - 1;
		mi = 60 - mins;
	}
	const list = [{ h, mi, strong: true } as Clock];
	const pm = meridiem(m[4]) ?? partToMer(partOf(m[5]));
	if (pm) list[0]!.mer = pm;
	return { t: "time", list };
}, 1);
P(`${L}(?:(?:in\\s+the|this|at|tomorrow|tmrw?)\\s+)?(morning|afternoon|evening|night|noon|midday|midnight)${R}`, (m) => {
	const p = partOf(m[1]);
	if (!p) return null;
	if (/^(tomorrow|tmrw?)/.test(m[0])) return { t: "date", date: { k: "rel", days: 1 }, part: p };
	return { t: "part", part: p };
}, 3);
P(`${L}tonight${R}`, () => ({ t: "date", date: { k: "rel", days: 0 }, part: "night" }));

// Dates.
P(`${L}(?:(?:on|for)\\s+)?(?:today|tod)${R}`, () => ({ t: "date", date: { k: "rel", days: 0 } }), 4);
P(`${L}(?:(?:on|for)\\s+)?(?:the\\s+)?(?:day\\s+after\\s+(?:tomorrow|tmrw)|overmorrow)${R}`, () => ({ t: "date", date: { k: "rel", days: 2 } }));
P(`${L}(?:(?:on|for)\\s+)?(?:tomorrow|tomorow|tommorow|tommorrow|tomorrrow|tmrw|tmr|tmrow|2morrow|2morow|2moro|tomoz)${R}`, () => ({ t: "date", date: { k: "rel", days: 1 } }), 4);
P(`${L}(?:(on|this|next|coming|this\\s+coming|upcoming)\\s+)?(${WD_EN_ANY})(?:\\s+(after\\s+next|next\\s+week))?${R}`, (m, s) => {
	const wd = wdEn(m[2]!);
	if (wd < 0) return null;
	const full = new RegExp(`^${WD_EN_FULL}$`).test(m[2]!);
	// "mon", "sat", "sun", "wed" are words too: only with a prefix or a clock right after.
	if (!full && !m[1]) {
		const after = s.slice(m.index + m[0].length);
		if (!/^\s*(?:at\s+)?\d/.test(after)) return null;
	}
	// "next friday": the friday of next week (weeks start on Monday).
	const mod = m[3] ? "after" : m[1] === "next" ? "nextweek" : m[1] && /this|coming/.test(m[1]) ? "this" : undefined;
	return { t: "date", date: { k: "wd", wd, mod } };
}, 5);
P(`${L}(?:next|the\\s+following)\\s+(week|month|year)${R}`, (m) => ({ t: "date", date: { k: "nextunit", unit: m[1] as "week" | "month" | "year" } }));
P(`${L}(?:(?:this|on\\s+the|at\\s+the|over\\s+the|on|next)\\s+)?weekend${R}`, () => ({ t: "date", date: { k: "weekend" } }));
P(`${L}(?:(?:at|by|on)\\s+)?(?:the\\s+)?end\\s+of\\s+(?:the\\s+|this\\s+)?month${R}`, () => ({ t: "date", date: { k: "eom" } }));
// "december 25", "dec 25th, 2027", "25 december", "the 5th of march 2027"
P(`${L}(?:on\\s+)?(${MONTH_EN_RE})\\.?\\s+(?:the\\s+)?(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?${R}`, (m) => ymd(m[3], monthEn(m[1]!), m[2]!));
P(`${L}(?:on\\s+)?(?:the\\s+)?(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${MONTH_EN_RE})${R}\\.?(?:,?\\s+(\\d{4}))?`, (m) => ymd(m[3], monthEn(m[2]!), m[1]!));
// Numeric: 2027-01-05, 25.12, 25.12.2027, 12/25, 01/30/2036
P(`${L}(?:on\\s+)?(\\d{4})[-/.](\\d{1,2})[-/.](\\d{1,2})${R}`, (m) => {
	const y = Number(m[1]);
	if (y < 1700) return ymd(m[1], Number(m[2]), m[3]!, "jalali");
	return ymd(m[1], Number(m[2]), m[3]!);
}, 3);
P(`${L}(?:on\\s+)?(\\d{1,2})([./])(\\d{1,2})(?:\\2(\\d{4}|\\d{2}))?${R}(?![.:]\\d)`, (m) => {
	// Kept for the resolver to read with the user's date order.
	return { t: "date", date: { k: "ymd", y: m[4] ? Number(m[4].length === 2 ? `20${m[4]}` : m[4]) : undefined, m: -1, d: -1, raw: [Number(m[1]), Number(m[3]), m[2]] } as never };
}, 6);
// "on the 25th", "on 25th", "the 25th", "25th"
P(`${L}(?:on\\s+(?:the\\s+)?|the\\s+)(\\d{1,2})(?:st|nd|rd|th)?${R}(?!\\s*(?:of\\s+)?(?:${MONTH_EN_RE}|each|every))`, (m) => mday(m[1]!), 6);
P(`${L}(\\d{1,2})(?:st|nd|rd|th)${R}(?!\\s*(?:of\\s+)?(?:${MONTH_EN_RE}|each|every))`, (m) => mday(m[1]!), 7);

// ---- Persian -------------------------------------------------------------

P(`${L}هر\\s+(?:(${FA_NUM_RE})\\s+)?(ثانیه|دقیقه|دیقه|ساعت|روز|هفته|ماه|سال)${R}`, (m) => {
	const k = unitKey(m[2]!);
	const unit = ({ s: "minute", mi: "minute", h: "hour", d: "day", w: "week", mo: "month", y: "year" } as const)[k!];
	const every = m[1] ? num(m[1]) : 1;
	if (!Number.isFinite(every) || every <= 0) return null;
	return { t: "rec", rec: { unit, every: Math.max(1, Math.round(k === "s" ? every / 60 : every)), ...(unit === "month" || unit === "year" ? { cal: "jalali" as const } : {}) } };
});
P(`${L}(?:روزانه|هر\\s*روزه|یک\\s*روز\\s*در\\s*میان|یه\\s*روز\\s*در\\s*میان|روز\\s*در\\s*میان|هفتگی|هفته\\s*ای\\s*یک\\s*بار|ماهانه|ماهیانه|ماهی\\s*یک\\s*بار|سالانه|سالیانه|ساعتی\\s*یک\\s*بار)${R}`, (m) => {
	const s = m[0];
	if (/میان/.test(s)) return { t: "rec", rec: { unit: "day", every: 2 } };
	if (/ساعتی/.test(s)) return { t: "rec", rec: { unit: "hour", every: 1 } };
	if (/هفت/.test(s)) return { t: "rec", rec: { unit: "week", every: 1 } };
	if (/ماه/.test(s)) return { t: "rec", rec: { unit: "month", every: 1, cal: "jalali" } };
	if (/سال/.test(s)) return { t: "rec", rec: { unit: "year", every: 1, cal: "jalali" } };
	return { t: "rec", rec: { unit: "day", every: 1 } };
});
P(`${L}هر\\s+(صبح|ظهر|بعد ?از ?ظهر|عصر|غروب|شب|نیمه ?شب)${R}`, (m) => ({ t: "rec", rec: { unit: "day", every: 1, part: partOf(m[1]) } }));
P(`${L}(?:(هر)\\s+)?(${WD_FA_RE}(?:\\s*ها)?(?:\\s*(?:,|و)\\s*${WD_FA_RE}(?:\\s*ها)?)*)${R}`, (m) => {
	const plural = /ها/.test(m[2]!);
	if (!m[1] && !plural) return null;
	const days = m[2]!.replace(/\s*ها/g, "").split(/\s*(?:,|\sو\s)\s*/u).map((w) => wdFa(w.trim()));
	if (days.some((d) => d < 0)) return null;
	return { t: "rec", rec: { unit: "week", every: 1, weekdays: [...new Set(days)].sort() } };
}, 4);
P(`${L}(?:هر\\s+)?روزهای\\s+(?:کاری|هفته)${R}`, () => ({ t: "rec", rec: { unit: "week", every: 1, weekdays: [6, 0, 1, 2, 3] } }));
P(`${L}(?:هر\\s+ماه\\s+)?(?:روز\\s+)?(\\d{1,2})\\s*(?:ام|اُم|م)\\s*(?:هر|همه)\\s+ماه${R}`, (m) => {
	const d = Number(m[1]);
	return d >= 1 && d <= 31 ? { t: "rec", rec: { unit: "month", every: 1, monthDays: [d], cal: "jalali" } } : null;
}, 3);
P(`${L}(?:آخر|روز\\s+آخر)\\s+هر\\s+ماه${R}`, () => ({ t: "rec", rec: { unit: "month", every: 1, monthDays: [-1], cal: "jalali" } }));
P(`${L}(?:تا|تا\\s+قبل\\s+از)${R}(?=\\s*(?:${WD_FA_RE}|فردا|پس|آخر|\\d|${MONTH_FA_RE}|هفته|ماه|سال))`, () => ({ t: "until" }), 9);
P(`${L}(?:از)${R}(?=\\s*(?:${WD_FA_RE}|فردا|پس|امروز|\\d{1,2}\\s*${MONTH_FA_RE}|هفته|ماه))`, () => ({ t: "from" }), 9);
P(`${L}به\\s+مدت\\s+((?:${FA_NUM_RE})\\s*(?:روز|هفته|ماه|سال))${R}`, (m) => {
	const d = durFa(m[1]!);
	return d ? { t: "for", dur: d } : null;
});
P(`${L}(?:از\\s+)?(?:ساعت\\s+)?(\\d{1,2}(?:[:.]\\d{2})?)\\s*(?:تا)\\s*(?:ساعت\\s+)?(\\d{1,2}(?:[:.]\\d{2})?)${R}`, (m, s) => {
	// Only a window when something repeats every few minutes or hours.
	if (!/هر\s+(?:\S+\s+)?(?:دقیقه|ساعت)/u.test(s)) return null;
	const a = clockText(m[1]!.replace(".", ":"), true);
	const b = clockText(m[2]!.replace(".", ":"), true);
	return a && b ? { t: "window", a, b } : null;
}, 3);

// Durations: "۲۰ دقیقه دیگه", "تا یه ساعت دیگه", "بعد از ۲ ساعت", "یه ربع دیگه"
const AMOUNT_FA = `(?:(?:${FA_NUM_RE})\\s*${UNIT_FA_RE}(?:\\s*و\\s*نیم)?|(?:یه|یک|دو|سه|\\d)\\s*ربع|نیم\\s*ساعت)`;
const CHAIN_FA = `${AMOUNT_FA}(?:\\s*و\\s*${AMOUNT_FA})*`;
P(`${L}(?:تا\\s+)?(${CHAIN_FA})\\s+(?:دیگه|دیگر|بعد)${R}`, (m) => {
	const d = durFa(m[1]!);
	return d ? { t: "dur", dur: d } : null;
}, 2);
P(`${L}(?:بعد\\s+از|پس\\s+از|ظرف)\\s+(${CHAIN_FA})${R}`, (m) => {
	const d = durFa(m[1]!);
	return d ? { t: "dur", dur: d } : null;
}, 2);
P(`^\\s*(${CHAIN_FA})\\s*$`, (m) => {
	const d = durFa(m[1]!);
	return d ? { t: "dur", dur: d } : null;
}, 6);

// Clock times: "ساعت ۵", "ساعت ۵ و نیم عصر", "ساعت ۱۷:۳۰", "۱۰ صبح", "ظهر"
const FA_PART = "(صبح|ظهر|بعد ?از ?ظهر|عصر|غروب|شب|بامداد|نیمه ?شب)";
const FA_HOUR = `(\\d{1,2}(?:[:.]\\d{2})?|${Object.keys(FA_NUM).filter((k) => FA_NUM[k]! >= 1 && FA_NUM[k]! <= 12 && Number.isInteger(FA_NUM[k])).join("|")})`;
const FA_MIN = "(?:\\s*و\\s*(نیم|ربع|(?:\\d{1,2}|بیست|سی|چهل|پنجاه|ده|پانزده|پونزده|پنج)(?:\\s*دقیقه)?))?";
function faClock(hRaw: string, minRaw: string | undefined, partRaw: string | undefined): Comp | null {
	let h: number;
	let mi = 0;
	const hm = /^(\d{1,2})[:.](\d{2})$/.exec(hRaw);
	if (hm) {
		h = Number(hm[1]);
		mi = Number(hm[2]);
	} else h = num(hRaw);
	if (minRaw) {
		const r = minRaw.replace(/\s*دقیقه/, "");
		mi = r === "نیم" ? 30 : r === "ربع" ? 15 : num(r);
	}
	const part = partOf(partRaw);
	const c = clock(h, mi, undefined, true);
	if (!c) return null;
	if (part === "noon") {
		if (c.h >= 1 && c.h <= 4) c.mer = "pm";
		else if (c.h === 12) c.mer = "pm";
	} else {
		const pm = partToMer(part);
		if (pm && c.h >= 1 && c.h <= 12) c.mer = smallHours(part, c.h) ? "am" : pm;
		if (part === "morning" && c.h === 12) c.h = 0;
	}
	return { t: "time", list: [c] };
}
P(`${L}(?:سر\\s+)?ساعت\\s*${FA_HOUR}${FA_MIN}(?:\\s*${FA_PART})?${R}`, (m) => faClock(m[1]!, m[2], m[3]), 1);
P(`${L}(\\d{1,2}(?:[:.]\\d{2})?|${Object.keys(FA_NUM).filter((k) => FA_NUM[k]! >= 1 && FA_NUM[k]! <= 12 && Number.isInteger(FA_NUM[k])).join("|")})${FA_MIN}\\s*${FA_PART}${R}`, (m) => faClock(m[1]!, m[2], m[3]), 2);
P(`${L}(?:امروز|امشب)?\\s*(صبح|ظهر|بعد ?از ?ظهر|عصر|غروب|نیمه ?شب)${R}`, (m) => {
	const p = partOf(m[1]);
	return p ? { t: "part", part: p } : null;
}, 4);
P(`${L}امشب${R}`, () => ({ t: "date", date: { k: "rel", days: 0 }, part: "night" }));
P(`${L}(?:فردا|فردا)\\s*(صبح|ظهر|بعد ?از ?ظهر|عصر|غروب|شب)${R}`, (m) => ({ t: "date", date: { k: "rel", days: 1 }, part: partOf(m[1]) }), 3);
P(`${L}امروز${R}`, () => ({ t: "date", date: { k: "rel", days: 0 } }), 4);
P(`${L}فردا${R}`, () => ({ t: "date", date: { k: "rel", days: 1 } }), 4);
P(`${L}پس\\s*فردا${R}`, () => ({ t: "date", date: { k: "rel", days: 2 } }), 3);
// The ezafe may join them: "جمعهٔ بعد", "جمعه‌ی بعد" (the joiner reads as a space here).
const EZAFE = "(?:\\u0654|\\s?ی)?";
P(`${L}(?:(این)\\s+)?(${WD_FA_RE})(?:${EZAFE}\\s+(بعد|آینده|دیگه|دیگر|هفته${EZAFE}\\s+(?:بعد|آینده|دیگه)))?${R}`, (m) => {
	const wd = wdFa(m[2]!);
	if (wd < 0) return null;
	// "جمعه بعد" is the coming Friday; "جمعه هفته بعد" is Friday of next week.
	const mod = m[3] ? (/^هفته/.test(m[3]) ? "nextweek" : "next") : m[1] ? "this" : undefined;
	return { t: "date", date: { k: "wd", wd, mod, satWeek: true } };
}, 5);
P(`${L}(هفته|ماه|سال)\\s+(?:بعد|آینده|دیگه|دیگر)${R}`, (m) => ({ t: "date", date: { k: "nextunit", unit: m[1] === "هفته" ? "week" : m[1] === "ماه" ? "month" : "year" } }), 3);
P(`${L}آخر\\s+(?:این\\s+)?هفته${R}`, () => ({ t: "date", date: { k: "wd", wd: 5 } }));
P(`${L}آخر\\s+(?:این\\s+)?ماه${R}`, () => ({ t: "date", date: { k: "eom" } }));
// "۱۵ دی", "۱۵ام دی ۱۴۰۵", "دی ۱۵"
P(`${L}(\\d{1,2})\\s*(?:ام|اُم|م)?\\s+(${MONTH_FA_RE})(?:\\s+ماه)?(?:\\s+(\\d{4}))?${R}`, (m) => ymd(m[3], MONTHS_FA.indexOf(m[2]!) + 1, m[1]!, "jalali"), 3);
P(`${L}(\\d{1,2})\\s*(?:ام|اُم|م)?\\s+(${MONTH_FA_GREG_RE})(?:\\s+(\\d{4}))?${R}`, (m) => ymd(m[3], monthFaGreg(m[2]!), m[1]!), 3);
P(`${L}(?:روز\\s+)?(\\d{1,2})\\s*(?:ام|اُم)${R}(?:\\s+(?:این\\s+)?ماه)?`, (m) => mday(m[1]!, "jalali"), 6);

function ymd(y: string | undefined, m: number, d: string, cal?: "jalali"): Comp | null {
	const day = Number(d);
	if (m < 1 || m > 12 || day < 1 || day > 31) return null;
	return { t: "date", date: { k: "ymd", y: y ? Number(y) : undefined, m, d: day, cal } };
}
function mday(d: string, cal?: "jalali"): Comp | null {
	const day = Number(d);
	return day >= 1 && day <= 31 ? { t: "date", date: { k: "mday", d: day, cal } } : null;
}

// ---------------------------------------------------------------------------
// Matching

function collect(s: string, timeOnly: boolean): Hit[] {
	const hits: Hit[] = [];
	for (const p of patterns) {
		p.re.lastIndex = 0;
		for (const m of s.matchAll(p.re)) {
			const comp = p.make(m as RegExpExecArray, s);
			if (!comp) continue;
			let start = m.index;
			let end = start + m[0].length;
			// Trim whitespace the pattern swallowed at its edges.
			while (start < end && s[start] === " ") start++;
			while (end > start && s[end - 1] === " ") end--;
			if (end > start) hits.push({ start, end, comp, prio: p.prio });
		}
	}
	if (timeOnly) {
		// "5", "17", "5:30" alone as an answer to "when?"
		const bare = /^\s*(\d{1,2}(?:[:.]\d{2})?)\s*$/.exec(s);
		if (bare) {
			const c = clockText(bare[1]!.replace(".", ":"), true);
			if (c) hits.push({ start: s.indexOf(bare[1]!), end: s.indexOf(bare[1]!) + bare[1]!.length, comp: { t: "time", list: [c] }, prio: 0 });
		}
	}
	// Longest first, then priority, then leftmost; keep those that don't overlap.
	hits.sort((a, b) => b.end - b.start - (a.end - a.start) || a.prio - b.prio || a.start - b.start);
	const taken: Hit[] = [];
	for (const h of hits) if (!taken.some((t) => h.start < t.end && t.start < h.end)) taken.push(h);
	const hour = hourAfterDay(s, taken);
	if (hour) taken.push(hour);
	return taken.sort((a, b) => a.start - b.start);
}

// A bare number right after a day word is the hour: "tomorrow 10", "friday 18",
// "tonight 9", "فردا ۱۰", "جمعه ۱۸ و نیم". Only 0 to 23: the parser reads 24 as
// 00:00 of that day, which is the night before, not what "friday 24" means.
//
// The number is a count rather than an hour when the next word says so. It is
// taken when the text ends there, when punctuation follows ("tomorrow 10, call
// mom"), or when the next word is anything else ("tomorrow 10 with the team").
// It is left alone when the next word is a unit of time or measure ("tomorrow 3
// hours", "friday 2 days", "5 km"), an English plural ("3 apples", "10 emails",
// guessed from a final s, but not ss, us or is), an irregular plural or count
// word ("3 people", "2 more", "10 of them"), a Persian unit or counter ("۳ تا",
// "۲ نفر", "۱۰ صفحه"), or another number. Only that one word is looked at, so
// "tomorrow 3 red apples" still reads 3 as 15:00.
const COUNT_EN = new Set([
	"people", "persons", "children", "kids", "men", "women", "feet", "teeth", "mice", "geese", "more", "extra", "other", "of",
	"x", "times", "dozen", "hundred", "thousand", "million", "percent", "pc", "pcs", "kg", "g", "gr", "mg", "lb", "oz", "km", "cm", "mm", "mi", "l", "ml", "k",
]);
const NOT_PLURAL_EN = new Set(["its", "was", "has", "does", "goes", "yes", "lets", "thanks", "always", "perhaps", "sometimes", "towards", "afterwards", "besides", "whereas"]);
const COUNT_FA = new Set([
	"تا", "عدد", "دونه", "دانه", "نفر", "بار", "کیلو", "گرم", "لیتر", "متر", "کیلومتر", "سانت", "بسته", "صفحه", "جلد", "لیوان", "تومن", "تومان", "ریال", "هزار", "میلیون", "درصد",
]);
const UNIT_WORD = new RegExp(`^(?:${UNIT_EN_RE}|${UNIT_FA_RE})$`, "u");
const HOUR_AFTER = new RegExp(`^\\s+(\\d{1,2})(?![${WORD}])`, "u");
const FA_MIN_AFTER = new RegExp(`^\\s*و\\s*(نیم|ربع|\\d{1,2}|بیست|سی|چهل|پنجاه|ده|پانزده|پونزده|پنج)(?:\\s*دقیقه)?(?![${WORD}])`, "u");

function hourMayFollow(rest: string): boolean {
	if (/^\s*$/.test(rest)) return true;
	if (/^\s*[,;:!?؟.)\-–—](?!\d)/u.test(rest)) return true;
	const w = /^\s+([^\s,;:!?؟.()\-–—]+)/u.exec(rest);
	if (!w) return false;
	const word = w[1]!;
	if (/^\d/.test(word) || UNIT_WORD.test(word) || COUNT_EN.has(word) || COUNT_FA.has(word)) return false;
	if (/^[a-z]{2,}s$/.test(word) && !/(?:ss|us|is)$/.test(word) && !NOT_PLURAL_EN.has(word)) return false;
	return true;
}

function hourAfterDay(s: string, taken: Hit[]): Hit | null {
	// A clock said elsewhere wins: "tickets friday 2 at 5pm".
	if (taken.some((h) => h.comp.t === "time" || h.comp.t === "window")) return null;
	for (const d of taken) {
		if (d.comp.t !== "date" || (d.comp.date.k !== "rel" && d.comp.date.k !== "wd")) continue;
		// "every day until friday 18" is the end of a repeat: leave it to the until rules.
		if (taken.some((u) => u.comp.t === "until" && u.end <= d.start && /^[\s,]*$/.test(s.slice(u.end, d.start)))) continue;
		// "tomorow morning 9": a part of day may sit in between.
		let end = d.end;
		const part = taken.find((p) => p.comp.t === "part" && p.start >= end && /^\s*$/.test(s.slice(end, p.start)));
		if (part) end = part.end;
		const m = HOUR_AFTER.exec(s.slice(end));
		if (!m) continue;
		const start = end + m[0].length - m[1]!.length;
		let stop = end + m[0].length;
		const h = Number(m[1]);
		if (h > 23) continue;
		// "فردا ۱۰ و نیم": Persian minutes after the hour.
		let mi = 0;
		const fm = FA_MIN_AFTER.exec(s.slice(stop));
		if (fm) {
			mi = fm[1] === "نیم" ? 30 : fm[1] === "ربع" ? 15 : num(fm[1]!);
			if (!(mi >= 0 && mi <= 59)) continue;
			stop += fm[0].length;
		}
		if (taken.some((t) => start < t.end && t.start < stop)) continue;
		if (!hourMayFollow(s.slice(stop))) continue;
		const c: Clock = { h, mi, strong: false };
		// "tomorrow 07" is written 24-hour style.
		if (/^0\d$/.test(m[1]!)) c.h24 = true;
		return { start, end: stop, comp: { t: "time", list: [c] }, prio: 0 };
	}
	return null;
}

// ---------------------------------------------------------------------------
// Resolving

const PART_TIME: Record<Part, number> = { morning: 9 * 60, noon: 12 * 60, afternoon: 15 * 60, evening: 19 * 60, night: 21 * 60, midnight: 0 };

type Day = { y: number; m: number; d: number };

function sameOrAfter(a: Day, b: Day) {
	return Date.UTC(a.y, a.m - 1, a.d) >= Date.UTC(b.y, b.m - 1, b.d);
}

/** Minutes after midnight for a clock, choosing am/pm when it wasn't said. */
function clockMinutes(c: Clock, part: Part | undefined, pick: "am" | "pm" | "auto"): number[] {
	let h = c.h;
	if (c.h24) return [h * 60 + c.mi];
	if (c.mer === "am") h = h === 12 ? 0 : h;
	else if (c.mer === "pm") h = h < 12 ? h + 12 : h;
	else if (h >= 1 && h <= 12) {
		const pm = smallHours(part, h) ? "am" : partToMer(part);
		if (pm === "pm") h = h === 12 ? 12 : h + 12;
		else if (pm === "am") h = h === 12 ? 0 : h;
		else if (pick === "auto") {
			// Unsaid: try both, the caller takes the first that is still ahead.
			const am = h === 12 ? 12 : h;
			const pmH = h === 12 ? 0 : h + 12;
			// 1-6 o'clock usually means the afternoon; 7-11 the morning.
			return h <= 6 ? [pmH, am].map((x) => x * 60 + c.mi) : [am, pmH].map((x) => x * 60 + c.mi);
		}
	}
	return [h * 60 + c.mi];
}

/** Until this hour, "tomorrow" still means the day that is about to start. */
const LATE_NIGHT_END = 4;

function resolveDate(spec: DateSpec, now: Wall, order: "dmy" | "mdy"): { day: Day; flexible: "week" | "year" | "month" | null } | null {
	const today = { y: now.y, m: now.m, d: now.d };
	switch (spec.k) {
		case "rel": {
			// Before 4 AM people haven't slept yet: "tomorrow" is the coming morning.
			const days = spec.days >= 1 && now.h < LATE_NIGHT_END ? spec.days - 1 : spec.days;
			return { day: addDays(now.y, now.m, now.d, days), flexible: null };
		}
		case "wd": {
			let delta = (spec.wd - now.wd + 7) % 7;
			if (spec.mod === "next" && delta === 0) delta = 7;
			if (spec.mod === "nextweek") delta = nextWeekDelta(spec, now);
			if (spec.mod === "after") delta += 7;
			return { day: addDays(now.y, now.m, now.d, delta), flexible: delta === 0 && (!spec.mod || spec.mod === "this") ? "week" : null };
		}
		case "nextunit": {
			if (spec.unit === "week") return { day: addDays(now.y, now.m, now.d, 7), flexible: null };
			if (spec.unit === "month") {
				const m = now.m === 12 ? 1 : now.m + 1;
				const y = now.m === 12 ? now.y + 1 : now.y;
				return { day: { y, m, d: Math.min(now.d, daysIn(y, m)) }, flexible: null };
			}
			return { day: { y: now.y + 1, m: now.m, d: Math.min(now.d, daysIn(now.y + 1, now.m)) }, flexible: null };
		}
		case "weekend": {
			const delta = now.wd === 0 ? 0 : (6 - now.wd + 7) % 7;
			return { day: addDays(now.y, now.m, now.d, delta), flexible: null };
		}
		case "eom":
			return { day: { y: now.y, m: now.m, d: daysIn(now.y, now.m) }, flexible: null };
		case "mday": {
			if (spec.cal === "jalali") {
				const j = toJalali(now.y, now.m, now.d);
				let jy = j.y;
				let jm = j.m;
				if (spec.d < j.d) {
					jm++;
					if (jm > 12) {
						jm = 1;
						jy++;
					}
				}
				const g = toGregorian(jy, jm, Math.min(spec.d, jalaliMonthDays(jy, jm)));
				return { day: g, flexible: spec.d === j.d ? "month" : null };
			}
			let y = now.y;
			let m = now.m;
			if (spec.d < now.d) {
				m++;
				if (m > 12) {
					m = 1;
					y++;
				}
			}
			return { day: { y, m, d: Math.min(spec.d, daysIn(y, m)) }, flexible: spec.d === now.d ? "month" : null };
		}
		case "ymd": {
			const raw = (spec as { raw?: [number, number, string] }).raw;
			let { m, d } = spec;
			if (raw) {
				const [a, b, sep] = raw;
				// Dots are day first; slashes follow the user's order unless that can't be a date.
				let dayFirst = sep === "." || order === "dmy";
				if (dayFirst && b > 12 && a <= 12) dayFirst = false;
				if (!dayFirst && a > 12 && b <= 12) dayFirst = true;
				[d, m] = dayFirst ? [a, b] : [b, a];
				if (m < 1 || m > 12 || d < 1 || d > 31) return null;
			}
			if (spec.cal === "jalali") {
				const j = toJalali(now.y, now.m, now.d);
				let jy = spec.y ?? j.y;
				if (spec.y === undefined && (m < j.m || (m === j.m && d < j.d))) jy++;
				if (d > jalaliMonthDays(jy, m)) return null;
				return { day: toGregorian(jy, m, d), flexible: spec.y === undefined && m === j.m && d === j.d ? "year" : null };
			}
			let y = spec.y ?? now.y;
			if (d > daysIn(y, m)) {
				if (spec.y !== undefined || !(m === 2 && d === 29)) return null;
			}
			if (spec.y === undefined && !sameOrAfter({ y, m, d }, today)) y++;
			if (d > daysIn(y, m)) return null;
			return { day: { y, m, d }, flexible: spec.y === undefined && m === now.m && d === now.d ? "year" : null };
		}
	}
}

function bump(day: Day, flex: "week" | "year" | "month"): Day {
	if (flex === "week") return addDays(day.y, day.m, day.d, 7);
	if (flex === "year") return { y: day.y + 1, m: day.m, d: Math.min(day.d, daysIn(day.y + 1, day.m)) };
	const m = day.m === 12 ? 1 : day.m + 1;
	const y = day.m === 12 ? day.y + 1 : day.y;
	return { y, m, d: Math.min(day.d, daysIn(y, m)) };
}

function addDur(now: number, zone: string, d: Dur): number {
	const w = toWall(now, zone);
	let t = now;
	if (d.y || d.mo || d.w || d.d) {
		const months = w.m - 1 + d.mo + d.y * 12;
		const y = w.y + Math.floor(months / 12);
		const m = (months % 12) + 1;
		const day = Math.min(w.d, daysIn(y, m)) + d.w * 7 + d.d;
		t = fromWall(zone, y, m, day, w.h, w.mi) + w.s * 1000 + (now % 1000);
	}
	return t + ((d.h * 60 + d.mi) * 60 + d.s) * 1000;
}

const DOW = 86_400_000;

export function parse(text: string, opts: ParseOptions): Parsed {
	const s = normalize(text);
	const hits = collect(s, !!opts.timeOnly);
	const now = opts.now;
	const zone = opts.zone;
	const nw = toWall(now, zone);
	const defaultTime = opts.defaultTime ?? 9 * 60;
	const order = opts.dateOrder ?? "mdy";

	const of = <T extends Comp["t"]>(t: T) => hits.filter((h) => h.comp.t === t) as (Hit & { comp: Extract<Comp, { t: T }> })[];
	const use = (h: Hit | undefined) => {
		if (h) h.used = true;
		return h;
	};

	// Markers bind to the date or time right after them.
	const follows = (marker: Hit, h: Hit) => h.start >= marker.end && /^[\s,]*$/.test(s.slice(marker.end, h.start));
	const untilM = of("until");
	const fromM = of("from");
	const dates = of("date");
	const times = of("time");
	const parts = of("part");
	const isUntil = (h: Hit) => untilM.some((u) => follows(u, h));
	const isFrom = (h: Hit) => fromM.some((u) => follows(u, h));
	const rec = of("rec");
	const durs = of("dur");
	/** Repeats every few minutes or hours, which can run within a day. */
	const short = rec.some((h) => h.comp.rec.unit === "minute" || h.comp.rec.unit === "hour");
	const untilDate = dates.find(isUntil);
	const fromDate = dates.find(isFrom);
	const mainDates = dates.filter((h) => h !== untilDate && h !== fromDate);
	// "until 5" is one clock pattern ("until" is one of its lead words): in a short repeat it's the end.
	const untilTime = times.find(isUntil) ?? (short ? times.find((h) => /^(?:until|till|til)\s/.test(s.slice(h.start, h.end))) : undefined);
	// "starting at 9" counts as the time.
	const mainTimes = times.filter((h) => h !== untilTime);

	const part = (parts[0]?.comp.part ?? mainDates.find((d) => d.comp.part)?.comp.part) as Part | undefined;
	// Outside short repeats, a range of hours goes off at its start: "work tomorrow 9 to 5".
	const range = short || mainTimes.length ? undefined : of("window")[0];
	const clockList = range ? [rangeStart(range.comp.a, range.comp.b)] : mainTimes.flatMap((h) => h.comp.list);
	/** Marks the clocks the resolver took, with the range or "starting" that came with them. */
	const useClocks = (n = Infinity) => {
		mainTimes.slice(0, n).forEach(use);
		use(range);
		fromM.filter((f) => mainTimes.some((h) => h.used && follows(f, h))).forEach(use);
	};

	let when: When | null = null;
	// The other reading, when there was one: see Parsed.alt.
	let alt: When | undefined;
	let defaulted = false;
	// Only one, and only a real other choice: ahead of now and not the same moment.
	const offer = (w: When) => {
		if (!alt && when && w.at > now && w.at !== when.at) alt = w;
	};

	if (rec.length) {
		// Merge every repeat phrase: "every monday" + "every week" + "every morning".
		const r: RecSpec = { ...rec[0]!.comp.rec };
		for (const h of rec.slice(1)) {
			const o = h.comp.rec;
			if (o.weekdays) r.weekdays = [...new Set([...(r.weekdays ?? []), ...o.weekdays])].sort();
			if (o.monthDays) r.monthDays = o.monthDays;
			if (o.part) r.part = o.part;
			if (o.unit === "week" && r.unit === "day" && o.weekdays) r.unit = "week";
			if (o.unit === "month" && r.unit !== "month" && o.monthDays) r.unit = "month";
			if (o.cal) r.cal = o.cal;
		}
		rec.forEach(use);
		const rule: Rule = { unit: r.unit, every: r.every, start: now };
		if (r.cal && (r.unit === "month" || r.unit === "year")) rule.cal = r.cal;
		const rp = r.part ?? part;
		if (parts[0]) use(parts[0]);

		// Day, week, month and year rules need times of day.
		let otherHalf: number | undefined;
		if (r.unit !== "minute" && r.unit !== "hour") {
			let mins: number[] = [];
			for (const c of clockList) mins.push(clockMinutes(c, rp, "auto")[0]!);
			mins = [...new Set(mins)].sort((a, b) => a - b);
			if (!mins.length && rp) mins = [PART_TIME[rp]];
			if (!mins.length) {
				mins = [defaultTime];
				defaulted = true;
			}
			rule.times = mins;
			useClocks();
			// "every day at 7": the same repeat at 19:00 is the other reading.
			if (clockList.length === 1) otherHalf = clockMinutes(clockList[0]!, rp, "auto")[1];
		}
		if (r.weekdays?.length) {
			rule.unit = r.unit === "day" ? "week" : rule.unit;
			rule.weekdays = r.weekdays;
		}
		const except = of("except")[0];
		if (except && (rule.unit === "day" || rule.unit === "week")) {
			const base = rule.weekdays ?? [0, 1, 2, 3, 4, 5, 6];
			rule.unit = "week";
			rule.weekdays = base.filter((d) => !except.comp.days.includes(d));
			use(except);
		}
		if (r.monthDays) rule.monthDays = r.monthDays;

		// A date in the sentence gives the day of a weekly, monthly or yearly rule.
		let startDay: Day | null = null;
		for (const dh of mainDates) {
			const ds = dh.comp.date;
			if (rule.unit === "week" && ds.k === "wd" && !rule.weekdays?.length) {
				rule.weekdays = [ds.wd];
				use(dh);
			} else if (rule.unit === "month" && (ds.k === "mday" || ds.k === "ymd") && !rule.monthDays) {
				const res = resolveDate(ds, nw, order);
				if (res) {
					rule.monthDays = [ds.k === "mday" ? ds.d : ds.cal === "jalali" ? ds.d : res.day.d];
					if (ds.cal) rule.cal = ds.cal;
					use(dh);
				}
			} else if (rule.unit === "year" && ds.k === "ymd") {
				const res = resolveDate(ds, nw, order);
				if (res) {
					if (ds.cal === "jalali") {
						rule.cal = "jalali";
						rule.month = ds.m;
						rule.day = ds.d;
					} else {
						rule.month = res.day.m;
						rule.day = res.day.d;
					}
					use(dh);
				}
			} else if (!startDay) {
				// "every day starting tomorrow", "every monday from next week"
				const res = resolveDate(ds, nw, order);
				if (res) {
					startDay = res.day;
					use(dh);
				}
			}
		}
		if (fromDate) {
			const res = resolveDate(fromDate.comp.date, nw, order);
			if (res) {
				startDay = res.day;
				use(fromDate);
				fromM.forEach(use);
			}
		}
		// A monthly or yearly rule with no day named keeps today's.
		if (rule.unit === "month" && !rule.monthDays?.length) rule.monthDays = [rule.cal === "jalali" ? toJalali(nw.y, nw.m, nw.d).d : nw.d];
		if (startDay && (rule.unit === "day" || rule.unit === "week" || rule.unit === "month" || rule.unit === "year")) {
			rule.start = fromWall(zone, startDay.y, startDay.m, startDay.d, 0, 0);
		}
		if (rule.unit === "week" && !rule.weekdays?.length) rule.weekdays = [toWall(rule.start, zone).wd];

		if (rule.unit === "minute" || rule.unit === "hour") {
			const step = (rule.unit === "minute" ? 1 : 60) * rule.every * MINUTE;
			const win = of("window")[0];
			if (win) {
				const a = clockMinutes(win.comp.a, undefined, "am")[0]!;
				let b = clockMinutes(win.comp.b, undefined, "am")[0]!;
				// "from 9 to 5": the end is later in the day than the start.
				if (b <= a && !win.comp.b.mer && win.comp.b.h < 12) b += 12 * 60;
				rule.window = [a, b];
				use(win);
				const base = startDay ?? { y: nw.y, m: nw.m, d: nw.d };
				rule.start = fromWall(zone, base.y, base.m, base.d, Math.floor(a / 60), a % 60);
			} else if (clockList.length) {
				// "every hour starting at 9", "every 2 hours from 8am"
				const mins = clockMinutes(clockList[0]!, rp, "auto");
				const base = startDay ?? { y: nw.y, m: nw.m, d: nw.d };
				let st = fromWall(zone, base.y, base.m, base.d, Math.floor(mins[0]! / 60), mins[0]! % 60);
				if (!startDay && st <= now) st = mins[1] !== undefined && fromWall(zone, base.y, base.m, base.d, Math.floor(mins[1] / 60), mins[1] % 60) > now ? fromWall(zone, base.y, base.m, base.d, Math.floor(mins[1] / 60), mins[1] % 60) : st + Math.ceil((now - st + 1) / step) * step;
				rule.start = st;
				mainTimes.forEach(use);
				fromM.forEach(use);
			} else {
				rule.start = (startDay ? fromWall(zone, startDay.y, startDay.m, startDay.d, 0, 0) : now) + (startDay ? 0 : step);
			}
		}

		// The end: "until friday", "for 2 weeks"
		if (untilDate) {
			const res = resolveDate(untilDate.comp.date, nw, order);
			if (res) {
				const endMin = untilTime ? clockMinutes(untilTime.comp.list[0]!, undefined, "am")[0]! : 23 * 60 + 59;
				rule.until = fromWall(zone, res.day.y, res.day.m, res.day.d, Math.floor(endMin / 60), endMin % 60);
				use(untilDate);
				if (untilTime) use(untilTime);
				untilM.forEach(use);
			}
		} else if (untilTime && (rule.unit === "minute" || rule.unit === "hour")) {
			// "every 10 minutes until 18:00", "until 5": the next time that clock comes round after the start.
			const from = Math.max(now, rule.start);
			const fw = toWall(from, zone);
			const ends = clockMinutes(untilTime.comp.list[0]!, undefined, "auto").flatMap((x) =>
				[0, 1].map((n) => {
					const d = addDays(fw.y, fw.m, fw.d, n);
					return fromWall(zone, d.y, d.m, d.d, Math.floor(x / 60), x % 60);
				}),
			);
			const end = ends.filter((x) => x > from).sort((a, b) => a - b)[0];
			if (end !== undefined) {
				rule.until = end;
				use(untilTime);
				untilM.forEach(use);
			}
		}
		const forH = of("for")[0];
		if (forH && rule.until === undefined) {
			rule.until = addDur(now, zone, forH.comp.dur);
			use(forH);
		}

		const first = nextAfter(rule, zone, rule.unit === "minute" || rule.unit === "hour" ? Math.max(rule.start - 1, now) : now);
		if (first !== null) when = { kind: "repeat", rule, at: first };
		if (otherHalf !== undefined && rule.unit !== "minute" && rule.unit !== "hour") {
			const other: Rule = { ...structuredClone(rule), times: [otherHalf] };
			const at = nextAfter(other, zone, now);
			if (at !== null) offer({ kind: "repeat", rule: other, at });
		}
	} else if (durs.length) {
		const dh = durs[0]!;
		use(dh);
		let at = addDur(now, zone, dh.comp.dur);
		let otherAt: number | undefined;
		if (durDayish(dh.comp.dur)) {
			// "in 2 days at 9", or the default time on that day.
			let w: { y: number; m: number; d: number; wd: number } = toWall(at, zone);
			// "in 2 weeks on monday": that weekday in the week it lands in.
			const wdH = mainDates.find((x) => x.comp.date.k === "wd");
			if (wdH && wdH.comp.date.k === "wd") {
				w = addDays(w.y, w.m, w.d, ((wdH.comp.date.wd + 6) % 7) - ((w.wd + 6) % 7));
				use(wdH);
			}
			const mins = clockList.length ? clockMinutes(clockList[0]!, part, "auto") : [part ? PART_TIME[part] : defaultTime];
			if (clockList.length) useClocks();
			else if (!part) defaulted = true;
			if (parts[0]) use(parts[0]);
			at = fromWall(zone, w.y, w.m, w.d, Math.floor(mins[0]! / 60), mins[0]! % 60);
			// "in 2 days at 7": the other half of that day.
			if (mins[1] !== undefined && !part) otherAt = fromWall(zone, w.y, w.m, w.d, Math.floor(mins[1] / 60), mins[1] % 60);
		}
		when = { kind: "once", at };
		if (otherAt !== undefined) offer({ kind: "once", at: otherAt });
	} else if (mainDates.length || clockList.length || parts.length) {
		// "tomorrow morning" carries its own part.
		const dh = mainDates[0];
		useClocks(1);
		if (parts[0]) use(parts[0]);
		const res = dh ? resolveDate(dh.comp.date, nw, order) : { day: { y: nw.y, m: nw.m, d: nw.d }, flexible: "day" as const };
		if (res) {
			use(dh);
			let day = res.day;
			const p = part ?? dh?.comp.part;
			const cands = clockList.length ? clockMinutes(clockList[0]!, p, "auto") : [p ? PART_TIME[p] : defaultTime];
			if (!clockList.length && !p) defaulted = true;
			const at = (d: Day, min: number) => fromWall(zone, d.y, d.m, d.d, Math.floor(min / 60), min % 60);
			// "midnight" belongs to the night after the day it was said with.
			if (p === "midnight" && !clockList.length) day = addDays(day.y, day.m, day.d, 1);
			// So do the small hours of a night: "tonight at 1", "friday night at 2". Not when
			// that night has already begun: "tonight at 1" said at 00:30 is half an hour away.
			const begun = dh?.comp.date.k === "rel" && dh.comp.date.days === 0 && nw.h < LATE_NIGHT_END;
			if (dh && p === "night" && clockList.length && !begun && cands.every((c) => c < 5 * 60)) day = addDays(day.y, day.m, day.d, 1);
			// The moment for these readings of the clock (minutes after midnight), on the day said.
			const place = (cands: number[]): number => {
				let t = cands.map((c) => at(day, c)).find((x) => x > now);
				if (t === undefined) {
					if (res.flexible === "day" || (!dh && !clockList.length)) {
						// A time alone that already passed today: tomorrow, at the first reading.
						t = at(addDays(day.y, day.m, day.d, 1), cands[0]!);
						if (cands.length > 1 && !clockList[0]!.mer) {
							const later = cands.map((c) => at(day, c)).filter((x) => x > now).sort((a, b) => a - b)[0];
							if (later) t = later;
						}
					} else if (res.flexible) {
						t = at(bump(day, res.flexible), cands[0]!);
					} else {
						// A set day already gone by ("today at 9" said at 22:00): as written, in the past.
						t = at(day, cands[0]!);
					}
				}
				if (cands.length > 1 && dh && res.flexible !== "day") {
					// An unsaid am/pm on another day: the first reading (1-6 pm, 7-11 am).
					const first = at(day, cands[0]!);
					if (first > now) t = first;
				}
				return t;
			};
			const t = place(cands);
			when = { kind: "once", at: t };
			// "next friday": the friday of next week, or the coming one.
			const ds = dh?.comp.date;
			if (ds?.k === "wd") {
				const other = otherWeekday(ds, nw);
				const tw = toWall(t, zone);
				if (other) offer({ kind: "once", at: at(other, tw.h * 60 + tw.mi) });
			}
			// "at 7" with no am or pm: the other half of the day, placed by the same rules.
			if (cands.length === 2 && !p) {
				const tw = toWall(t, zone);
				const picked = tw.h * 60 + tw.mi;
				if (cands.includes(picked)) offer({ kind: "once", at: place(cands.filter((c) => c !== picked)) });
			}
		}
	}

	const used = hits.filter((h) => h.used);
	let title = cut(text, used);
	title = cleanTitle(title);
	return {
		title,
		when,
		...(when && alt ? { alt } : {}),
		...(when && defaulted ? { defaulted: true } : {}),
		found: used.map((h) => `${h.comp.t}:${text.slice(h.start, h.end)}`),
	};
}

/**
 * The other reading of "next friday", when it lands on another day. English
 * "next friday" and Persian "جمعه هفته بعد" are the friday of next week (weeks
 * start on Monday in English, Saturday in Persian), and the coming friday is
 * the other reading. Persian "جمعه بعد" is the coming one, and the same day in
 * the following Persian week is the other reading.
 */
/**
 * The start of a range like "9 to 5" or "7 to 9pm", with am or pm worked out
 * from its end when it wasn't said: 9 before 5 is the morning, 7 before 9pm the
 * evening, and 9 before 17 a 24-hour clock.
 */
function rangeStart(a: Clock, b: Clock): Clock {
	const c = { ...a };
	if (c.mer || c.h24 || c.h < 1 || c.h > 12) return c;
	if (b.mer) c.mer = a.h % 12 < b.h % 12 ? b.mer : b.mer === "pm" ? "am" : "pm";
	else if (b.h > 12) c.h24 = true;
	else if (a.h % 12 > b.h % 12) c.mer = "am";
	return c;
}

/** Days until that weekday in next week. English weeks start on Monday, Persian ones on Saturday. */
function nextWeekDelta(spec: Extract<DateSpec, { k: "wd" }>, now: Wall): number {
	const first = spec.satWeek ? 6 : 1;
	return ((first - now.wd + 7) % 7 || 7) + ((spec.wd - first + 7) % 7);
}

function otherWeekday(spec: Extract<DateSpec, { k: "wd" }>, now: Wall): Day | null {
	const coming = (spec.wd - now.wd + 7) % 7 || 7;
	let delta: number;
	if (spec.mod === "nextweek") {
		const nextWeek = nextWeekDelta(spec, now);
		if (nextWeek === coming) return null;
		delta = coming;
	} else if (spec.mod === "next") {
		const toFriday = (5 - now.wd + 7) % 7;
		if (coming > toFriday) return null;
		delta = coming + 7;
	} else return null;
	return addDays(now.y, now.m, now.d, delta);
}

function cut(text: string, used: Hit[]): string {
	let out = "";
	let i = 0;
	for (const h of [...used].sort((a, b) => a.start - b.start)) {
		out += text.slice(i, h.start) + " ";
		i = h.end;
	}
	return out + text.slice(i);
}

const LEAD_EN = /^(?:\s|[,.;:!\-–—@]|(?:at|on|in|by|and|to|for|from|then|please|pls|plz)(?=\s|$))+/i;
const TRAIL_EN = /(?:\s|[,;:\-–—@]|(?<=\s)(?:at|on|in|by|and|to|for|from|the|of|every|each|starting|until|till)(?=\s*$))+$/i;
const REMIND_EN = /^(?:please\s+|pls\s+|hey\s+)?(?:(?:can|could|would)\s+you\s+)?(?:remind\s+(?:me|us)(?:\s+(?:to|that|about|of))?|remind\s+(?:to|that|about)|reminder(?:\s*(?:to|:|-))?|don'?t\s+(?:let\s+me\s+)?forget(?:\s+(?:to|that|about))?|note\s+to\s+self\s*:?)\s+/i;
const REMIND_FA = /^(?:لطفا\s+|لطفاً\s+)?(?:(?:به\s*من|بهم)\s+)?(?:یادم\s+(?:بنداز|بیار|باشه|بده)|یادآوری\s+کن|یاد\s*آوری\s+کن|یادآوری|یادت\s+باشه)(?:\s+(?:که|تا|برای))?\s+/u;
const REMIND_FA_TAIL = /\s+(?:رو\s+|را\s+)?(?:(?:به\s*من|بهم)\s+)?(?:یادم\s+(?:بنداز|بیار|بده)|یادآوری\s+کن|یاد\s*آوری\s+کن)\s*[.!]?$/u;
const LEAD_FA = /^(?:\s|[,،.;:!\-–—]|(?:که|و)(?=\s|$))+/u;
const TRAIL_FA = /(?:\s|[,،;:\-–—]|(?<=\s)(?:که|تا|و|از|هر|در)(?=\s*$))+$/u;

export function cleanTitle(raw: string): string {
	const lines = raw
		.split("\n")
		.map((l) => l.replace(/[ \t ]+/g, " ").trim())
		.filter((l) => l.length);
	let t = lines.join("\n");
	// "Remind me to call the dentist" -> "Call the dentist", as the sentence was capitalized.
	const capital = /^\p{Lu}/u.test(t) && REMIND_EN.test(t);
	for (let i = 0; i < 4; i++) {
		const before = t;
		t = t.replace(REMIND_EN, "").replace(REMIND_FA, "").replace(REMIND_FA_TAIL, "");
		t = t.replace(LEAD_EN, "").replace(TRAIL_EN, "").replace(LEAD_FA, "").replace(TRAIL_FA, "");
		t = t.replace(/^(?:remind\s+me|remind|reminder|یادم\s+بنداز|یادآوری)$/i, "");
		if (t === before) break;
	}
	// Parentheses or quotes left empty by a cut.
	t = t.replace(/\(\s*\)|«\s*»|"\s*"/g, "").replace(/ {2,}/g, " ").trim();
	if (capital) t = t.charAt(0).toUpperCase() + t.slice(1);
	return t;
}
