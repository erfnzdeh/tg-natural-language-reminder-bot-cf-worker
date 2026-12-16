// Wall-clock math in a user's time zone, with nothing but Intl.
//
// A zone is an IANA name ("Asia/Tehran") or a fixed offset ("+03:30").
// Times are stored as Unix milliseconds (UTC); everything the user sees or
// types is a wall-clock time in their zone.

export interface Wall {
	y: number;
	/** 1-12 */
	m: number;
	d: number;
	h: number;
	mi: number;
	s: number;
	/** 0 = Sunday */
	wd: number;
}

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

const FIXED = /^([+-])(\d{1,2})(?::?(\d{2}))?$/;
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(zone: string): Intl.DateTimeFormat {
	let f = formatters.get(zone);
	if (!f) {
		f = new Intl.DateTimeFormat("en-US", {
			timeZone: zone,
			hourCycle: "h23",
			year: "numeric",
			month: "numeric",
			day: "numeric",
			hour: "numeric",
			minute: "numeric",
			second: "numeric",
		});
		formatters.set(zone, f);
	}
	return f;
}

/** Normalizes a zone the user typed, or returns null if it isn't one. */
export function normalizeZone(input: string): string | null {
	const s = input.trim();
	const fixed = FIXED.exec(s.replace(/^(utc|gmt)\s*/i, ""));
	if (fixed && /^(utc|gmt)?\s*[+-]/i.test(s)) {
		const h = Number(fixed[2]);
		const m = Number(fixed[3] ?? 0);
		if (h > 14 || m > 59) return null;
		return `${fixed[1]}${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
	}
	if (/^(utc|gmt|z)$/i.test(s)) return "UTC";
	try {
		// Throws RangeError for unknown zones; resolvedOptions gives the canonical spelling.
		return new Intl.DateTimeFormat("en-US", { timeZone: s }).resolvedOptions().timeZone;
	} catch {
		return null;
	}
}

/** Minutes the zone is ahead of UTC at that instant (Tehran: 210). */
export function offsetMinutes(zone: string, utc: number): number {
	const fixed = FIXED.exec(zone);
	if (fixed) return (fixed[1] === "-" ? -1 : 1) * (Number(fixed[2]) * 60 + Number(fixed[3] ?? 0));
	if (zone === "UTC") return 0;
	const p: Record<string, number> = {};
	for (const part of formatter(zone).formatToParts(utc)) if (part.type !== "literal") p[part.type] = Number(part.value);
	const asUtc = Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!);
	return Math.round((asUtc - Math.floor(utc / 1000) * 1000) / MINUTE);
}

export function toWall(utc: number, zone: string): Wall {
	const t = new Date(utc + offsetMinutes(zone, utc) * MINUTE);
	return {
		y: t.getUTCFullYear(),
		m: t.getUTCMonth() + 1,
		d: t.getUTCDate(),
		h: t.getUTCHours(),
		mi: t.getUTCMinutes(),
		s: t.getUTCSeconds(),
		wd: t.getUTCDay(),
	};
}

/**
 * The instant a wall-clock time happens in the zone. Out-of-range parts roll
 * over (day 32 is the 1st of next month). A time skipped by a DST jump lands
 * just after the jump.
 */
export function fromWall(zone: string, y: number, m: number, d: number, h = 0, mi = 0): number {
	const guess = Date.UTC(y, m - 1, d, h, mi);
	const off1 = offsetMinutes(zone, guess - offsetMinutes(zone, guess) * MINUTE);
	const t = guess - off1 * MINUTE;
	const off2 = offsetMinutes(zone, t);
	return off2 === off1 ? t : guess - off2 * MINUTE;
}

/** Days in a month (m is 1-12). */
export function daysIn(y: number, m: number): number {
	return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** The calendar date d days after (y, m, day), as a Wall at midnight. */
export function addDays(y: number, m: number, day: number, d: number): { y: number; m: number; d: number; wd: number } {
	const t = new Date(Date.UTC(y, m - 1, day + d));
	return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate(), wd: t.getUTCDay() };
}

/** Whole days between two calendar dates (b - a). */
export function dayDiff(a: { y: number; m: number; d: number }, b: { y: number; m: number; d: number }): number {
	return Math.round((Date.UTC(b.y, b.m - 1, b.d) - Date.UTC(a.y, a.m - 1, a.d)) / DAY);
}
