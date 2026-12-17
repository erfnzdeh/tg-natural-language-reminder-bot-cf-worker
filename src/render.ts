// Messages and buttons for a reminder, shared by the bot and delivery.

import type { Chat, Reminder } from "./db.ts";
import { ruleOf } from "./db.ts";
import { clock, day, describeRule, type Fmt, relative, when } from "./format.ts";
import { t } from "./i18n.ts";
import { nextAfter, type Rule } from "./recur.ts";
import { escapeHtml, type TgButton, type TgMarkup } from "./telegram.ts";
import { fromWall, MINUTE, toWall } from "./time.ts";
import { zoneLabel } from "./zones.ts";

export function fmtOf(chat: Pick<Chat, "lang" | "zone" | "h12">): Fmt {
	return { lang: chat.lang, zone: chat.zone, h12: chat.lang === "en" && !!chat.h12 };
}

export function cb(text: string, data: string): TgButton {
	return { text, callback_data: data };
}

/** "tomorrow at 09:00 · in 9 h 12 min" */
export function whenLine(at: number, chat: Pick<Chat, "lang" | "zone" | "h12">, now: number): string {
	const f = fmtOf(chat);
	return `${when(at, f, now)} · ${relative(at, f, now)}`;
}

/** Minutes between repeats of a minute or hour rule; Infinity for longer ones. */
export function stepMinutes(rule: Rule | null): number {
	if (!rule) return Infinity;
	if (rule.unit === "minute") return rule.every;
	if (rule.unit === "hour") return rule.every * 60;
	return Infinity;
}

/** "every weekday at 09:30 · next: tomorrow (in 18 h)": the schedule in one line. */
function scheduleLine(rule: Rule, next: number, chat: Pick<Chat, "lang" | "zone" | "h12">, now: number): string {
	const f = fmtOf(chat);
	const s = t(chat.lang);
	const w = toWall(next, chat.zone);
	// When the time is already in the rule ("at 09:30"), the day says enough.
	const onTime = rule.times?.includes(w.h * 60 + w.mi);
	return `${describeRule(rule, chat.zone, chat.lang, f.h12)} · ${s.nextShort(onTime ? day(next, f, now) : when(next, f, now), relative(next, f, now))}`;
}

/** The text of a reminder with its schedule, for confirmations and the detail view. */
export function details(r: Reminder, chat: Pick<Chat, "lang" | "zone" | "h12">, now: number, head?: string): string {
	const s = t(chat.lang);
	const f = fmtOf(chat);
	const rule = ruleOf(r);
	const lines: string[] = [];
	if (head) lines.push(head);
	lines.push(`${rule ? "🔁" : "🔔"} <b>${escapeHtml(r.text)}</b>`);
	if (r.status === "paused") {
		// No countdown while paused: say what Resume would do instead.
		lines.push(s.pausedLong);
		if (rule) {
			lines.push(`⏰ ${describeRule(rule, chat.zone, chat.lang, f.h12)}`);
			const next = nextAfter(rule, chat.zone, now);
			if (next !== null) lines.push(s.resumeNext(when(next, f, now)));
		}
		return lines.join("\n");
	}
	if (r.status === "stalled") lines.push(s.stalled);
	if (r.status !== "deleted") {
		if (r.next_at !== null) lines.push(`⏰ ${rule ? scheduleLine(rule, r.next_at, chat, now) : whenLine(r.next_at, chat, now)}`);
		else if (r.snooze_at === null) lines.push(s.finished);
		if (r.snooze_at !== null) lines.push(s.snoozedUntil(when(r.snooze_at, f, now), relative(r.snooze_at, f, now)));
	}
	return lines.join("\n");
}

/** A deleted reminder, struck through. */
export function deletedText(r: Pick<Reminder, "text">, chat: Pick<Chat, "lang">): string {
	return `<s>${escapeHtml(r.text)}</s>\n${t(chat.lang).deleted}`;
}

/** An older message about a reminder that has a newer one below it. */
export function retiredText(r: Reminder, chat: Pick<Chat, "lang" | "zone" | "h12">, now: number): string {
	const at = r.status === "deleted" ? null : (r.due_at ?? r.next_at);
	const was = at !== null ? ` · ${when(at, fmtOf(chat), now)}` : "";
	return `${r.rule ? "🔁" : "🔔"} <s>${escapeHtml(r.text)}${was}</s>\n${t(chat.lang).changedBelow}`;
}

/**
 * Buttons under a confirmation. Deleting reads as "Undo" until the reminder
 * first goes off. `alt` is the other reading of the time, offered first.
 */
export function confirmKeyboard(r: Pick<Reminder, "id" | "sent_count" | "status">, chat: Pick<Chat, "lang">, opts: { created?: boolean; alt?: TgButton } = {}): TgMarkup {
	const b = t(chat.lang).b;
	const undo = opts.created && !r.sent_count;
	const rows: TgButton[][] = [];
	if (opts.alt) rows.push([opts.alt]);
	if (r.status === "paused") rows.push([cb(b.resume, `rm|${r.id}|0`)]);
	rows.push([cb(b.changeTime, `ct|${r.id}`), cb(b.rename, `rn|${r.id}`), cb(undo ? b.undo : b.delete, `dl|${r.id}`)]);
	return { inline_keyboard: rows };
}

/** Buttons under the detail view opened from /list. Resume comes first on a paused one. */
export function viewKeyboard(r: Reminder, chat: Pick<Chat, "lang">, page = 0): TgMarkup {
	const b = t(chat.lang).b;
	const rows: TgButton[][] = [];
	if (r.status === "paused") {
		rows.push([cb(b.resume, `rm|${r.id}|${page}`)]);
		rows.push([cb(b.changeTime, `ct|${r.id}`), cb(b.rename, `rn|${r.id}`), cb(b.delete, `dl|${r.id}`)]);
	} else {
		rows.push([cb(b.changeTime, `ct|${r.id}`), cb(b.rename, `rn|${r.id}`)]);
		rows.push(r.rule ? [cb(b.pause, `ps|${r.id}|${page}`), cb(b.delete, `dl|${r.id}`)] : [cb(b.delete, `dl|${r.id}`)]);
	}
	rows.push([cb(b.back, `ls|${page}`)]);
	return { inline_keyboard: rows };
}

export function snoozeMinutes(chat: Pick<Chat, "snooze">): number[] {
	return chat.snooze
		.split(",")
		.map(Number)
		.filter((n) => Number.isInteger(n) && n > 0)
		.slice(0, 6);
}

/** The message that goes out when a reminder is due. */
export function firedText(r: Pick<Reminder, "text" | "rule">, chat: Pick<Chat, "lang" | "zone" | "h12">, now: number, nextAt: number | null): string {
	const rule = r.rule ? (JSON.parse(r.rule) as Rule) : null;
	const lines = [`🔔 <b>${escapeHtml(r.text)}</b>`];
	if (rule) {
		const f = fmtOf(chat);
		lines.push(`🔁 ${describeRule(rule, chat.zone, chat.lang, f.h12)}${nextAt !== null ? `\n⏭ ${t(chat.lang).next}: ${when(nextAt, f, now)}` : ""}`);
	}
	return lines.join("\n");
}

function rowsOf<T>(xs: T[], n: number): T[][] {
	const out: T[][] = [];
	for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
	return out;
}

/**
 * Snooze buttons that fit: none longer than the repeat itself, plus "this
 * evening" (before 17:00) or, for a one-off, "tomorrow" at the default time.
 */
function snoozeChips(r: Pick<Reminder, "id" | "rule">, chat: Pick<Chat, "lang" | "zone" | "h12" | "snooze" | "default_time">, now: number): TgButton[] {
	const s = t(chat.lang);
	const rule = r.rule ? (JSON.parse(r.rule) as Rule) : null;
	const step = stepMinutes(rule);
	const chips = snoozeMinutes(chat)
		.filter((m) => m < step)
		.map((m) => cb(s.dur(m), `sz|${r.id}|${m}`));
	if (step <= 6 * 60) return chips;
	const w = toWall(now, chat.zone);
	if (w.h < 17) {
		const at = fromWall(chat.zone, w.y, w.m, w.d, 19, 0);
		chips.push(cb(s.b.evening, `sa|${r.id}|${Math.round(at / MINUTE)}`));
	} else if (!rule) {
		const at = fromWall(chat.zone, w.y, w.m, w.d + 1, Math.floor(chat.default_time / 60), chat.default_time % 60);
		chips.push(cb(s.tomorrowAt(clock(chat.default_time, fmtOf(chat))), `sa|${r.id}|${Math.round(at / MINUTE)}`));
	}
	return chips;
}

/** One-offs: snoozes, then Other time and Done. Repeats: snoozes that fit, then Skip next, Pause and Done. */
export function firedKeyboard(r: Pick<Reminder, "id" | "rule">, chat: Pick<Chat, "lang" | "zone" | "h12" | "snooze" | "default_time">, now: number): TgMarkup {
	const s = t(chat.lang);
	const rows = rowsOf(snoozeChips(r, chat, now), 4);
	if (r.rule) rows.push([cb(s.b.skip, `sk|${r.id}`), cb(s.b.pause, `fp|${r.id}`), cb(s.b.done, `dn|${r.id}`)]);
	else rows.push([cb(s.b.other, `so|${r.id}`), cb(s.b.done, `dn|${r.id}`)]);
	return { inline_keyboard: rows };
}

export function zoneClock(chat: Pick<Chat, "zone" | "lang" | "h12">, now: number): { zone: string; clock: string } {
	const f = fmtOf(chat);
	const w = toWall(now, chat.zone);
	return { zone: zoneLabel(chat.zone), clock: clock(w.h * 60 + w.mi, f) };
}
