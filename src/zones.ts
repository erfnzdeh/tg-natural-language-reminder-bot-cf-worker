// Finding a time zone from what someone types.

import { normalize } from "./parse.ts";
import { normalizeZone, offsetMinutes, toWall } from "./time.ts";

/** The buttons under /timezone. */
export const POPULAR = [
	"Asia/Tehran",
	"Europe/London",
	"Europe/Berlin",
	"Europe/Istanbul",
	"Europe/Moscow",
	"Asia/Dubai",
	"Asia/Kolkata",
	"Asia/Shanghai",
	"Asia/Tokyo",
	"America/New_York",
	"America/Chicago",
	"America/Los_Angeles",
	"America/Toronto",
	"Australia/Sydney",
	"UTC",
];

/** Names people type that aren't the city in the zone's name. */
const ALIASES: Record<string, string> = {
	iran: "Asia/Tehran",
	tehran: "Asia/Tehran",
	تهران: "Asia/Tehran",
	ایران: "Asia/Tehran",
	mashhad: "Asia/Tehran",
	isfahan: "Asia/Tehran",
	shiraz: "Asia/Tehran",
	tabriz: "Asia/Tehran",
	karaj: "Asia/Tehran",
	uk: "Europe/London",
	england: "Europe/London",
	britain: "Europe/London",
	germany: "Europe/Berlin",
	france: "Europe/Paris",
	turkey: "Europe/Istanbul",
	türkiye: "Europe/Istanbul",
	ترکیه: "Europe/Istanbul",
	استانبول: "Europe/Istanbul",
	russia: "Europe/Moscow",
	uae: "Asia/Dubai",
	دبی: "Asia/Dubai",
	india: "Asia/Kolkata",
	delhi: "Asia/Kolkata",
	"new delhi": "Asia/Kolkata",
	mumbai: "Asia/Kolkata",
	bangalore: "Asia/Kolkata",
	china: "Asia/Shanghai",
	beijing: "Asia/Shanghai",
	japan: "Asia/Tokyo",
	afghanistan: "Asia/Kabul",
	کابل: "Asia/Kabul",
	pakistan: "Asia/Karachi",
	iraq: "Asia/Baghdad",
	"saudi arabia": "Asia/Riyadh",
	canada: "America/Toronto",
	usa: "America/New_York",
	us: "America/New_York",
	"new york": "America/New_York",
	nyc: "America/New_York",
	"los angeles": "America/Los_Angeles",
	la: "America/Los_Angeles",
	"san francisco": "America/Los_Angeles",
	seattle: "America/Los_Angeles",
	boston: "America/New_York",
	washington: "America/New_York",
	miami: "America/New_York",
	texas: "America/Chicago",
	dallas: "America/Chicago",
	houston: "America/Chicago",
	california: "America/Los_Angeles",
	australia: "Australia/Sydney",
	melbourne: "Australia/Melbourne",
	netherlands: "Europe/Amsterdam",
	sweden: "Europe/Stockholm",
	italy: "Europe/Rome",
	spain: "Europe/Madrid",
	armenia: "Asia/Yerevan",
	georgia: "Asia/Tbilisi",
	brazil: "America/Sao_Paulo",
	"sao paulo": "America/Sao_Paulo",
	"são paulo": "America/Sao_Paulo",
	"hong kong": "Asia/Hong_Kong",
	singapore: "Asia/Singapore",
	utc: "UTC",
	gmt: "UTC",
};

let cities: Map<string, string> | null = null;

function cityIndex(): Map<string, string> {
	if (cities) return cities;
	cities = new Map();
	const all = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? POPULAR;
	for (const z of all) {
		const city = z.split("/").at(-1)!.replace(/_/g, " ").toLowerCase();
		if (!cities.has(city)) cities.set(city, z);
	}
	return cities;
}

/** A short name for a zone: "Tehran", "New York", "+03:30". */
export function zoneLabel(zone: string): string {
	if (/^[+-]/.test(zone)) return `UTC${zone}`;
	return zone.split("/").at(-1)!.replace(/_/g, " ");
}

/**
 * Reads a city, a country, an IANA name, an offset ("+3:30", "UTC-5"), or the
 * person's current wall-clock time ("14:05").
 */
export function findZone(input: string, now: number): string | null {
	const raw = normalize(input).trim().replace(/\s+/g, " ");
	if (!raw) return null;
	if (raw in ALIASES) return ALIASES[raw]!;
	const direct = normalizeZone(input.trim());
	if (direct && (/\//.test(input) || /^[+-]|^(utc|gmt)/i.test(input.trim()))) return direct;
	const c = cityIndex();
	if (c.has(raw)) return c.get(raw)!;
	for (const [city, z] of c) if (raw.length >= 4 && city.startsWith(raw)) return z;

	// Their clock: work out the offset, rounded to a quarter hour.
	const m = /^(\d{1,2})[:.](\d{2})\s*(am|pm)?$/.exec(raw);
	if (m) {
		let h = Number(m[1]);
		const mi = Number(m[2]);
		if (m[3] === "pm" && h < 12) h += 12;
		if (m[3] === "am" && h === 12) h = 0;
		if (h > 23 || mi > 59) return null;
		const u = toWall(now, "UTC");
		let diff = h * 60 + mi - (u.h * 60 + u.mi);
		if (diff > 14 * 60) diff -= 1440;
		if (diff < -12 * 60) diff += 1440;
		const q = Math.round(diff / 15) * 15;
		// Prefer a real zone with that offset right now, so daylight saving follows.
		for (const z of POPULAR) if (offsetMinutes(z, now) === q) return z;
		const sign = q < 0 ? "-" : "+";
		const a = Math.abs(q);
		return `${sign}${String(Math.floor(a / 60)).padStart(2, "0")}:${String(a % 60).padStart(2, "0")}`;
	}
	return direct;
}

/** The zone to start with, from the person's Telegram language. */
export function guessZone(languageCode: string | undefined, fallback: string): string {
	const l = (languageCode ?? "").toLowerCase();
	if (l.startsWith("fa")) return "Asia/Tehran";
	if (l === "ru") return "Europe/Moscow";
	if (l === "tr") return "Europe/Istanbul";
	if (l === "de") return "Europe/Berlin";
	if (l === "uk") return "Europe/Kyiv";
	return normalizeZone(fallback) ?? "UTC";
}

