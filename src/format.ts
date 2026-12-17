// Dates, times and schedules as the user reads them, in English or Persian.

import { JALALI_MONTHS_FA, toJalali } from "./jalali.ts";
import type { Rule } from "./recur.ts";
import { dayDiff, toWall } from "./time.ts";

export type Lang = "en" | "fa";

export interface Fmt {
	lang: Lang;
	zone: string;
	/** 12-hour clock with AM/PM (English only). */
	h12?: boolean;
}

const WD_EN = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const WD_EN_LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const WD_FA = ["یکشنبه", "دوشنبه", "سه‌شنبه", "چهارشنبه", "پنجشنبه", "جمعه", "شنبه"];
const MON_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function faDigits(s: string | number): string {
	return String(s).replace(/\d/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[Number(d)]!);
}

function ordinal(n: number): string {
	const s = n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th");
	return `${n}${s}`;
}

/** "19:30", "7:30 PM", "۱۹:۳۰" from minutes after midnight. */
export function clock(min: number, f: Pick<Fmt, "lang" | "h12">): string {
	const h = Math.floor(min / 60);
	const m = String(min % 60).padStart(2, "0");
	if (f.lang === "fa") return faDigits(`${String(h).padStart(2, "0")}:${m}`);
	if (f.h12) return `${h % 12 === 0 ? 12 : h % 12}:${m} ${h < 12 ? "AM" : "PM"}`;
	return `${String(h).padStart(2, "0")}:${m}`;
}

/** "Fri, Dec 18" or "جمعه ۲۷ آذر", with the year when it isn't this year. */
export function date(t: number, f: Fmt, now: number): string {
	const w = toWall(t, f.zone);
	const n = toWall(now, f.zone);
	if (f.lang === "fa") {
		const j = toJalali(w.y, w.m, w.d);
		const jn = toJalali(n.y, n.m, n.d);
		return `${WD_FA[w.wd]} ${faDigits(j.d)} ${JALALI_MONTHS_FA[j.m - 1]}${j.y !== jn.y ? ` ${faDigits(j.y)}` : ""}`;
	}
	return `${WD_EN[w.wd]}, ${MON_EN[w.m - 1]} ${w.d}${w.y !== n.y ? `, ${w.y}` : ""}`;
}

/** "today", "tomorrow", "Friday", "Fri, Dec 25": the day part of `when`. */
export function day(t: number, f: Fmt, now: number): string {
	const w = toWall(t, f.zone);
	const n = toWall(now, f.zone);
	const days = dayDiff(n, w);
	// Before 4 AM "tomorrow" reads as the coming morning (as the parser takes it), so name the day instead.
	const late = n.h < 4 && days >= 1;
	if (f.lang === "fa") return days === 0 ? "امروز" : days === 1 && !late ? "فردا" : days === 2 && !late ? "پس‌فردا" : days === -1 ? "دیروز" : date(t, f, now);
	return days === 0 ? "today" : days === 1 && !late ? "tomorrow" : days === -1 ? "yesterday" : days >= 1 && days < 7 ? WD_EN_LONG[w.wd]! : date(t, f, now);
}

/** The time of day of an instant, as the user reads it. */
export function clockAt(t: number, f: Fmt): string {
	const w = toWall(t, f.zone);
	return clock(w.h * 60 + w.mi, f);
}

/** "today at 19:30", "tomorrow at 09:00", "Fri, Dec 18 at 12:00" */
export function when(t: number, f: Fmt, now: number): string {
	const d = day(t, f, now);
	return f.lang === "fa" ? `${d} ساعت ${clockAt(t, f)}` : `${d} at ${clockAt(t, f)}`;
}

/** "in 20 min", "in 2 h 5 min", "in 3 days" */
export function relative(t: number, f: Pick<Fmt, "lang">, now: number): string {
	let s = Math.round((t - now) / 1000);
	const past = s < 0;
	s = Math.abs(s);
	const fa = f.lang === "fa";
	let out: string;
	if (s < 60) out = fa ? `${faDigits(s)} ثانیه` : `${s} s`;
	else if (s < 3600) {
		const m = Math.round(s / 60);
		out = fa ? `${faDigits(m)} دقیقه` : `${m} min`;
	} else if (s < 86400) {
		const h = Math.floor(s / 3600);
		const m = Math.round((s % 3600) / 60);
		out = fa ? `${faDigits(h)} ساعت${m ? ` و ${faDigits(m)} دقیقه` : ""}` : `${h} h${m ? ` ${m} min` : ""}`;
	} else if (s < 2 * 86400) {
		// "in 26 h" says more than "in 1 day" for anything under two days.
		const h = Math.round(s / 3600);
		out = fa ? `${faDigits(h)} ساعت` : `${h} h`;
	} else {
		const d = Math.round(s / 86400);
		out = fa ? `${faDigits(d)} روز` : `${d} day${d === 1 ? "" : "s"}`;
	}
	if (fa) return past ? `${out} پیش` : `${out} دیگر`;
	return past ? `${out} ago` : `in ${out}`;
}

function list(items: string[], lang: Lang): string {
	if (items.length <= 1) return items.join("");
	const and = lang === "fa" ? " و " : " and ";
	return `${items.slice(0, -1).join(lang === "fa" ? "، " : ", ")}${and}${items.at(-1)}`;
}

/** "every day at 09:00", "every 2 weeks on Mon and Thu at 18:30", "هر ماه روز ۱ ساعت ۰۹:۰۰" */
export function describeRule(rule: Rule, zone: string, lang: Lang, h12 = false): string {
	const f = { lang, h12 };
	const fa = lang === "fa";
	const n = rule.every;
	const times = rule.times?.length ? list(rule.times.map((m) => clock(m, f)), lang) : "";
	const at = times ? (fa ? ` ساعت ${times}` : ` at ${times}`) : "";
	let s: string;
	const unitEn = { minute: "minute", hour: "hour", day: "day", week: "week", month: "month", year: "year" }[rule.unit];
	const unitFa = { minute: "دقیقه", hour: "ساعت", day: "روز", week: "هفته", month: "ماه", year: "سال" }[rule.unit];
	const every = fa ? (n === 1 ? `هر ${unitFa}` : `هر ${faDigits(n)} ${unitFa}`) : n === 1 ? `every ${unitEn}` : n === 2 && rule.unit !== "minute" && rule.unit !== "hour" ? `every other ${unitEn}` : `every ${n} ${unitEn}s`;

	switch (rule.unit) {
		case "minute":
		case "hour": {
			s = every;
			if (rule.window) {
				const [a, b] = rule.window;
				s += fa ? ` از ${clock(a, f)} تا ${clock(b, f)}` : ` from ${clock(a, f)} to ${clock(b, f)}`;
			}
			break;
		}
		case "day":
			s = `${every}${at}`;
			break;
		case "week": {
			const days = rule.weekdays ?? [];
			const key = [...days].sort().join(",");
			if (n === 1 && key === "1,2,3,4,5") s = fa ? "هر روز کاری (دوشنبه تا جمعه)" : "every weekday";
			else if (n === 1 && key === "0,1,2,3,6") s = fa ? "شنبه تا چهارشنبه" : "Sat to Wed";
			else if (n === 1 && key === "0,6") s = fa ? "آخر هفته‌ها" : "every weekend";
			else if (n === 1 && days.length === 7) s = fa ? "هر روز" : "every day";
			else {
				// Persian weeks start on Saturday.
				const ordered = fa ? [...days].sort((a, b) => ((a + 1) % 7) - ((b + 1) % 7)) : [...days].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
				const names = list(ordered.map((d) => (fa ? WD_FA[d]! : WD_EN[d]!)), lang);
				s = fa ? (n === 1 ? `هر ${names}` : `${every}، ${names}`) : n === 1 ? `every ${names}` : `${every} on ${names}`;
			}
			s += at;
			break;
		}
		case "month": {
			const days = (rule.monthDays ?? []).map((d) => (d === -1 ? (fa ? "آخر ماه" : "the last day") : fa ? `روز ${faDigits(d)}` : `the ${ordinal(d)}`));
			const cal = rule.cal === "jalali" ? (fa ? " (شمسی)" : " (Persian calendar)") : "";
			s = fa ? `${every}${cal} ${list(days, lang)}${at}` : `${every}${cal} on ${list(days, lang)}${at}`;
			break;
		}
		case "year": {
			const w = toWall(rule.start, zone);
			const m = rule.month ?? w.m;
			const d = rule.day ?? w.d;
			const day = rule.cal === "jalali" ? `${fa ? faDigits(d) : d} ${JALALI_MONTHS_FA[m - 1]}` : fa ? `${faDigits(d)} ${MON_EN[m - 1]}` : `${MON_EN[m - 1]} ${d}`;
			s = fa ? `${every} ${day}${at}` : `${every} on ${day}${at}`;
			break;
		}
	}
	if (rule.until !== undefined) {
		const u = toWall(rule.until, zone);
		const until = fa ? (() => {
			const j = toJalali(u.y, u.m, u.d);
			return `${faDigits(j.d)} ${JALALI_MONTHS_FA[j.m - 1]}`;
		})() : `${MON_EN[u.m - 1]} ${u.d}`;
		s += fa ? ` تا ${until}` : ` until ${until}`;
	}
	return s;
}
