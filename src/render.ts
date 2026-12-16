// Messages and buttons for a reminder, shared by the bot and delivery.

import type { Chat, Reminder } from "./db.ts";
import { ruleOf } from "./db.ts";
import { describeRule, type Fmt, relative, when } from "./format.ts";
import { t } from "./i18n.ts";
import { escapeHtml, type TgButton, type TgMarkup } from "./telegram.ts";
import { zoneLabel } from "./zones.ts";

export function fmtOf(chat: Chat): Fmt {
	return { lang: chat.lang, zone: chat.zone, h12: chat.lang === "en" && !!chat.h12 };
}

export function cb(text: string, data: string): TgButton {
	return { text, callback_data: data };
}

/** "tomorrow at 09:00 · in 9 h 12 min" */
export function whenLine(at: number, chat: Chat, now: number): string {
	const f = fmtOf(chat);
	return `${when(at, f, now)} · ${relative(at, f, now)}`;
}

/** The text of a reminder with its schedule, for confirmations and the detail view. */
export function details(r: Reminder, chat: Chat, now: number, head?: string): string {
	const s = t(chat.lang);
	const rule = ruleOf(r);
	const lines: string[] = [];
	if (head) lines.push(head);
	lines.push(`${rule ? "🔁" : "🔔"} <b>${escapeHtml(r.text)}</b>`);
	if (r.status === "paused") lines.push(s.paused);
	else if (r.status === "stalled") lines.push(s.stalled);
	if (r.next_at !== null && r.status !== "deleted") lines.push(`⏰ ${whenLine(r.next_at, chat, now)}`);
	else if (r.snooze_at === null && r.status !== "deleted") lines.push(s.finished);
	if (rule) lines.push(`🔁 ${describeRule(rule, chat.zone, chat.lang, fmtOf(chat).h12)}`);
	if (r.snooze_at !== null && r.status !== "deleted") lines.push(s.snoozedUntil(when(r.snooze_at, fmtOf(chat), now), relative(r.snooze_at, fmtOf(chat), now)));
	return lines.join("\n");
}

/** Buttons under a confirmation. Right after creating it, deleting reads as "Undo". */
export function confirmKeyboard(r: Reminder, chat: Chat, created = false): TgMarkup {
	const b = t(chat.lang).b;
	return { inline_keyboard: [[cb(b.changeTime, `ct|${r.id}`), cb(b.rename, `rn|${r.id}`), cb(created ? b.undo : b.delete, `dl|${r.id}`)]] };
}

/** Buttons under the detail view opened from /list. */
export function viewKeyboard(r: Reminder, chat: Chat, page = 0): TgMarkup {
	const b = t(chat.lang).b;
	const rows: TgButton[][] = [[cb(b.changeTime, `ct|${r.id}`), cb(b.rename, `rn|${r.id}`)]];
	const second: TgButton[] = [];
	if (r.status === "paused") second.push(cb(b.resume, `rm|${r.id}|${page}`));
	else if (r.rule) second.push(cb(b.pause, `ps|${r.id}|${page}`));
	second.push(cb(b.delete, `dl|${r.id}`));
	rows.push(second);
	rows.push([cb(b.back, `ls|${page}`)]);
	return { inline_keyboard: rows };
}

export function snoozeMinutes(chat: Chat): number[] {
	return chat.snooze
		.split(",")
		.map(Number)
		.filter((n) => Number.isInteger(n) && n > 0)
		.slice(0, 6);
}

/** The message that goes out when a reminder is due. */
export function firedText(r: Reminder, chat: Chat, now: number, nextAt: number | null): string {
	const rule = ruleOf(r);
	const lines = [`🔔 <b>${escapeHtml(r.text)}</b>`];
	if (rule) {
		const f = fmtOf(chat);
		lines.push(`🔁 ${describeRule(rule, chat.zone, chat.lang, f.h12)}${nextAt !== null ? `\n⏭ ${t(chat.lang).next}: ${when(nextAt, f, now)}` : ""}`);
	}
	return lines.join("\n");
}

export function firedKeyboard(r: Pick<Reminder, "id">, chat: Chat): TgMarkup {
	const s = t(chat.lang);
	const presets = snoozeMinutes(chat).map((m) => cb(`💤 ${s.dur(m)}`, `sz|${r.id}|${m}`));
	const rows: TgButton[][] = [];
	if (presets.length > 3) rows.push(presets.slice(0, Math.ceil(presets.length / 2)), presets.slice(Math.ceil(presets.length / 2)));
	else if (presets.length) rows.push(presets);
	rows.push([cb(s.b.other, `so|${r.id}`), cb(s.b.done, `dn|${r.id}`)]);
	return { inline_keyboard: rows };
}

export function zoneClock(chat: Pick<Chat, "zone" | "lang" | "h12">, now: number): { zone: string; clock: string } {
	const f = { lang: chat.lang, zone: chat.zone, h12: chat.lang === "en" && !!chat.h12 };
	const w = when(now, f, now);
	// "today at 14:05" -> "14:05"
	const clock = w.replace(/^(today at |امروز ساعت )/, "");
	return { zone: zoneLabel(chat.zone), clock };
}
