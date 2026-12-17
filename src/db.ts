// Queries. Every time is Unix milliseconds.

import type { Lang } from "./format.ts";
import type { Rule } from "./recur.ts";

export interface Chat {
	id: number;
	type: string;
	lang: Lang;
	zone: string;
	zone_set: number;
	date_order: "mdy" | "dmy";
	default_time: number;
	h12: number;
	/** 1 once the clock style was chosen (in settings, or by writing am or pm). */
	h12_set: number;
	snooze: string;
	pending: string | null;
	blocked: number;
}

export interface Reminder {
	id: number;
	chat_id: number;
	user_id: number | null;
	text: string;
	rule: string | null;
	next_at: number | null;
	snooze_at: number | null;
	due_at: number | null;
	status: "active" | "paused" | "stalled" | "done" | "deleted";
	source_msg: number | null;
	confirm_msg: number | null;
	/** The last message that fired it. */
	fired_msg: number | null;
	sent_count: number;
	last_sent_at: number | null;
	created_at: number;
}

/**
 * What the chat's next message answers. `q` is the question's message, so
 * /cancel can close it. `tries` counts answers that didn't fit: after one,
 * the next message is treated as a message of its own.
 */
export type Pending =
	| { k: "when"; text: string; src?: number; nonce: string; at: number; q?: number }
	| { k: "snooze" | "time"; id: number; at: number; q?: number; tries?: number }
	| { k: "rename"; id: number; at: number; q?: number }
	| { k: "tz"; at: number; q?: number; tries?: number }
	/** An answer to "new time?" that also had words in it: move the reminder, or make a new one? */
	| { k: "fork"; id: number; text: string; mode: "snooze" | "time"; src: number; nonce: string; at: number; q?: number }
	| { k: "dt" | "snz"; at: number; q?: number; tries?: number };

/** Snooze buttons for new chats, in minutes. */
export const DEFAULT_SNOOZE = "15,60,180";

export function ruleOf(r: Reminder): Rule | null {
	return r.rule ? (JSON.parse(r.rule) as Rule) : null;
}

export function dueOf(next: number | null, snooze: number | null): number | null {
	if (next === null) return snooze;
	if (snooze === null) return next;
	return Math.min(next, snooze);
}

export async function getChat(db: D1Database, id: number): Promise<Chat | null> {
	return db.prepare("SELECT * FROM chats WHERE id = ?").bind(id).first<Chat>();
}

export async function createChat(db: D1Database, c: Pick<Chat, "id" | "type" | "lang" | "zone" | "date_order">, now: number): Promise<Chat> {
	await db
		.prepare("INSERT INTO chats (id, type, lang, zone, date_order, snooze, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING")
		.bind(c.id, c.type, c.lang, c.zone, c.date_order, DEFAULT_SNOOZE, now, now)
		.run();
	return (await getChat(db, c.id))!;
}

const CHAT_FIELDS = new Set(["lang", "zone", "zone_set", "date_order", "default_time", "h12", "h12_set", "snooze", "pending", "blocked", "type"]);

export async function updateChat(db: D1Database, id: number, fields: Partial<Chat>, now: number): Promise<void> {
	const keys = Object.keys(fields).filter((k) => CHAT_FIELDS.has(k));
	if (!keys.length) return;
	const values = keys.map((k) => (fields as Record<string, unknown>)[k] ?? null);
	await db
		.prepare(`UPDATE chats SET ${keys.map((k) => `${k} = ?`).join(", ")}, updated_at = ? WHERE id = ?`)
		.bind(...(values as (string | number | null)[]), now, id)
		.run();
}

export function pendingOf(chat: Chat, now: number): Pending | null {
	if (!chat.pending) return null;
	try {
		const p = JSON.parse(chat.pending) as Pending;
		// A question left unanswered for a day is forgotten.
		return now - p.at < 86_400_000 ? p : null;
	} catch {
		return null;
	}
}

export async function setPending(db: D1Database, chatId: number, p: Pending | null, now: number): Promise<void> {
	await db.prepare("UPDATE chats SET pending = ?, updated_at = ? WHERE id = ?").bind(p ? JSON.stringify(p) : null, now, chatId).run();
}

export async function insertReminder(
	db: D1Database,
	r: { chat_id: number; user_id: number | null; text: string; rule: Rule | null; next_at: number; source_msg: number | null },
	now: number,
): Promise<number> {
	const row = await db
		.prepare(
			"INSERT INTO reminders (chat_id, user_id, text, rule, next_at, due_at, source_msg, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id",
		)
		.bind(r.chat_id, r.user_id, r.text, r.rule ? JSON.stringify(r.rule) : null, r.next_at, r.next_at, r.source_msg, now, now)
		.first<{ id: number }>();
	return row!.id;
}

export async function getReminder(db: D1Database, chatId: number, id: number): Promise<Reminder | null> {
	return db.prepare("SELECT * FROM reminders WHERE id = ? AND chat_id = ?").bind(id, chatId).first<Reminder>();
}

export async function reminderBySource(db: D1Database, chatId: number, msgId: number): Promise<Reminder | null> {
	return db
		.prepare("SELECT * FROM reminders WHERE chat_id = ? AND source_msg = ? AND status != 'deleted' ORDER BY id DESC LIMIT 1")
		.bind(chatId, msgId)
		.first<Reminder>();
}

/** Sets the schedule and keeps due_at and status in step with it. */
export async function reschedule(
	db: D1Database,
	r: Pick<Reminder, "id">,
	s: { rule?: Rule | null; next_at: number | null; snooze_at: number | null; text?: string; status?: Reminder["status"] },
	now: number,
): Promise<void> {
	const due = dueOf(s.next_at, s.snooze_at);
	const status = s.status ?? (due === null ? "done" : "active");
	const sets = ["next_at = ?", "snooze_at = ?", "due_at = ?", "status = ?", "updated_at = ?"];
	const vals: (string | number | null)[] = [s.next_at, s.snooze_at, due, status, now];
	if (s.rule !== undefined) {
		sets.push("rule = ?");
		vals.push(s.rule ? JSON.stringify(s.rule) : null);
	}
	if (s.text !== undefined) {
		sets.push("text = ?");
		vals.push(s.text);
	}
	await db
		.prepare(`UPDATE reminders SET ${sets.join(", ")} WHERE id = ?`)
		.bind(...vals, r.id)
		.run();
}

export async function setStatus(db: D1Database, id: number, status: Reminder["status"], now: number): Promise<void> {
	await db.prepare("UPDATE reminders SET status = ?, updated_at = ? WHERE id = ?").bind(status, now, id).run();
}

export async function setText(db: D1Database, id: number, text: string, now: number): Promise<void> {
	await db.prepare("UPDATE reminders SET text = ?, updated_at = ? WHERE id = ?").bind(text, now, id).run();
}

export async function setConfirm(db: D1Database, id: number, msg: number): Promise<void> {
	await db.prepare("UPDATE reminders SET confirm_msg = ? WHERE id = ?").bind(msg, id).run();
}

export const PAGE = 8;

/** Upcoming first; paused ones at the end. */
export async function listReminders(db: D1Database, chatId: number, page: number): Promise<{ rows: Reminder[]; total: number }> {
	const total = (await db.prepare("SELECT COUNT(*) AS n FROM reminders WHERE chat_id = ? AND status IN ('active', 'paused', 'stalled')").bind(chatId).first<{ n: number }>())!.n;
	const rows = (
		await db
			.prepare(
				"SELECT * FROM reminders WHERE chat_id = ? AND status IN ('active', 'paused', 'stalled') ORDER BY status = 'paused', COALESCE(due_at, next_at, 9e15), id LIMIT ? OFFSET ?",
			)
			.bind(chatId, PAGE, page * PAGE)
			.all<Reminder>()
	).results;
	return { rows, total };
}

/** The chat came back (unblocked the bot, or wrote again): its stalled reminders run again. */
export async function wake(db: D1Database, chatId: number, now: number): Promise<void> {
	await db.batch([
		db.prepare("UPDATE chats SET blocked = 0, updated_at = ? WHERE id = ?").bind(now, chatId),
		db.prepare("UPDATE reminders SET status = 'active', updated_at = ? WHERE chat_id = ? AND status = 'stalled'").bind(now, chatId),
	]);
}
