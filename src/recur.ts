// Repeating schedules and their next occurrence.

import { jalaliMonthDays, toGregorian, toJalali } from "./jalali.ts";
import { addDays, dayDiff, daysIn, fromWall, toWall } from "./time.ts";

export type Unit = "minute" | "hour" | "day" | "week" | "month" | "year";

export interface Rule {
	unit: Unit;
	/** Every `every` units: 2 with "week" is every other week. */
	every: number;
	/** Times of day, in minutes after midnight, for day units and longer. */
	times?: number[];
	/** 0 = Sunday. For "week": the days it happens on. */
	weekdays?: number[];
	/** For "month": days of the month, -1 being the last day. */
	monthDays?: number[];
	/** For "year": month (1-12) and day. */
	month?: number;
	day?: number;
	/** Month and year units count in this calendar: "jalali" for the Persian one. */
	cal?: "jalali";
	/** For minute and hour units: only between these times of day (minutes after midnight). */
	window?: [number, number];
	/**
	 * The first occurrence (Unix ms). Minute and hour steps count from it, and
	 * day, week and month steps count from its date.
	 */
	start: number;
	/** No occurrences after this instant. */
	until?: number;
}

const STEP = { minute: 60_000, hour: 3_600_000 } as const;

function timesOf(rule: Rule, zone: string): number[] {
	if (rule.times?.length) return [...rule.times].sort((a, b) => a - b);
	const w = toWall(rule.start, zone);
	return [w.h * 60 + w.mi];
}

/** Monday-based week number of a date, counted from 1970. */
function weekNo(y: number, m: number, d: number): number {
	// 1970-01-05 was a Monday.
	return Math.floor((Date.UTC(y, m - 1, d) - Date.UTC(1970, 0, 5)) / (7 * 86_400_000));
}

function inWindow(rule: Rule, zone: string, t: number): boolean {
	if (!rule.window) return true;
	const w = toWall(t, zone);
	const min = w.h * 60 + w.mi;
	const [a, b] = rule.window;
	return a <= b ? min >= a && min <= b : min >= a || min <= b;
}

/** The first occurrence strictly after `after`, or null when the rule has ended. */
export function nextAfter(rule: Rule, zone: string, after: number): number | null {
	const t = next(rule, zone, after);
	if (t === null || (rule.until !== undefined && t > rule.until)) return null;
	return t;
}

function next(rule: Rule, zone: string, after: number): number | null {
	const every = Math.max(1, Math.floor(rule.every));
	if (rule.unit === "minute" || rule.unit === "hour") {
		const step = STEP[rule.unit] * every;
		let t = rule.start > after ? rule.start : rule.start + (Math.floor((after - rule.start) / step) + 1) * step;
		// With a window, skip ahead to the next step inside it (at most two days of steps).
		for (let i = 0; i < 2 * 1440 && !inWindow(rule, zone, t); i++) t += step;
		return inWindow(rule, zone, t) ? t : null;
	}

	const times = timesOf(rule, zone);
	const s = toWall(rule.start, zone);
	const from = after < rule.start ? rule.start - 1 : after;
	const f = toWall(from, zone);
	const ok = (t: number) => t > from && t >= rule.start;

	/** First time on that date that counts, if any. */
	const onDate = (y: number, m: number, d: number): number | null => {
		for (const min of times) {
			const t = fromWall(zone, y, m, d, Math.floor(min / 60), min % 60);
			if (ok(t)) return t;
		}
		return null;
	};

	if (rule.unit === "day") {
		const diff = Math.max(0, dayDiff(s, f));
		let k = Math.ceil(diff / every) * every;
		for (let i = 0; i < 3; i++, k += every) {
			const d = addDays(s.y, s.m, s.d, k);
			const t = onDate(d.y, d.m, d.d);
			if (t !== null) return t;
		}
		return null;
	}

	if (rule.unit === "week") {
		const days = rule.weekdays?.length ? rule.weekdays : [s.wd];
		const w0 = weekNo(s.y, s.m, s.d);
		const begin = dayDiff(s, f) > 0 ? f : s;
		for (let i = 0; i < 7 * every + 8; i++) {
			const d = addDays(begin.y, begin.m, begin.d, i);
			if (!days.includes(d.wd)) continue;
			if ((weekNo(d.y, d.m, d.d) - w0) % every !== 0) continue;
			const t = onDate(d.y, d.m, d.d);
			if (t !== null) return t;
		}
		return null;
	}

	// Months and years, in the rule's calendar.
	const J = rule.cal === "jalali";
	const cs = J ? toJalali(s.y, s.m, s.d) : s;
	const cf = J ? toJalali(f.y, f.m, f.d) : f;
	const monthLen = (y: number, m: number) => (J ? jalaliMonthDays(y, m) : daysIn(y, m));
	const at = (y: number, m: number, d: number) => {
		const g = J ? toGregorian(y, m, d) : { y, m, d };
		return onDate(g.y, g.m, g.d);
	};

	if (rule.unit === "month") {
		const mdays = rule.monthDays?.length ? rule.monthDays : [cs.d];
		let y = cf.y;
		let m = cf.m;
		if (y * 12 + m < cs.y * 12 + cs.m) {
			y = cs.y;
			m = cs.m;
		}
		for (let i = 0; i < 12 * every + 2; i++) {
			const months = y * 12 + m - (cs.y * 12 + cs.m);
			if (months % every === 0) {
				const last = monthLen(y, m);
				// A day past the end of a short month falls on its last day.
				const ds = [...new Set(mdays.map((d) => (d === -1 ? last : Math.min(d, last))))].sort((a, b) => a - b);
				for (const d of ds) {
					const t = at(y, m, d);
					if (t !== null) return t;
				}
			}
			m++;
			if (m > 12) {
				m = 1;
				y++;
			}
		}
		return null;
	}

	// year
	const month = rule.month ?? cs.m;
	const day = rule.day ?? cs.d;
	const y0 = Math.max(cf.y, cs.y);
	for (let y = y0; y < y0 + 4 * every + 2; y++) {
		if ((y - cs.y) % every !== 0) continue;
		const t = at(y, month, Math.min(day, monthLen(y, month)));
		if (t !== null) return t;
	}
	return null;
}
