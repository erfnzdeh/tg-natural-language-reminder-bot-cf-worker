// Sending reminders when they are due.
//
// The cron trigger runs once a minute. Each run picks the reminders due
// before the next run, claims them (moving each to its next time in one
// batch, so no other run can send them too), then waits for each one's exact
// second and sends it. Waiting costs no CPU time, so a reminder for 09:00:00
// arrives at 09:00:00 rather than whenever the minute's run starts.

import type { Chat, Reminder } from "./db.ts";
import { dueOf, ruleOf } from "./db.ts";
import { nextAfter } from "./recur.ts";
import { confirmKeyboard, details, firedKeyboard, firedText } from "./render.ts";
import { TelegramError, type TgApi, type TgMessage } from "./telegram.ts";

export type Row = Reminder & Pick<Chat, "zone" | "lang" | "h12" | "snooze" | "type" | "default_time"> & { chat_blocked: number };

/**
 * Reminders per invocation: the free plan allows 50 subrequests, and each
 * reminder takes up to two (the send, and on its first send an edit of its
 * confirmation).
 */
export const PER_JOB = 24;
/** How far ahead a run looks: up to the next run. */
export const WINDOW = 60_000;

export interface Claimed {
	row: Row;
	/** When to send it. */
	at: number;
	/** The schedule after this send, already saved. */
	next_at: number | null;
	snooze_at: number | null;
}

export async function dueRows(db: D1Database, until: number, limit = 400): Promise<Row[]> {
	return (
		await db
			.prepare(
				`SELECT r.*, c.zone, c.lang, c.h12, c.snooze, c.type, c.default_time, c.blocked AS chat_blocked
				 FROM reminders r JOIN chats c ON c.id = r.chat_id
				 WHERE r.status = 'active' AND r.due_at IS NOT NULL AND r.due_at <= ?
				 ORDER BY r.due_at LIMIT ?`,
			)
			.bind(until, limit)
			.all<Row>()
	).results;
}

/** What a reminder's schedule becomes once the due time has been sent. */
export function afterSend(r: Row, now: number): { next_at: number | null; snooze_at: number | null } {
	const due = r.due_at!;
	let next = r.next_at;
	let snooze = r.snooze_at;
	if (snooze !== null && snooze <= due) snooze = null;
	if (next !== null && next <= due) {
		const rule = ruleOf(r);
		// Times missed while the bot was down are skipped, not sent in a burst.
		next = rule ? nextAfter(rule, r.zone, Math.max(next, now)) : null;
	}
	return { next_at: next, snooze_at: snooze };
}

/**
 * Moves each row to its next time, but only if nothing changed it since it
 * was read (the same due_at). Returns the rows this caller now owns.
 */
export async function claim(db: D1Database, rows: Row[], now: number): Promise<Claimed[]> {
	if (!rows.length) return [];
	const plans = rows.map((row) => ({ row, at: row.due_at!, ...afterSend(row, now) }));
	const res = await db.batch(
		plans.map((p) => {
			const due = dueOf(p.next_at, p.snooze_at);
			return db
				.prepare("UPDATE reminders SET next_at = ?, snooze_at = ?, due_at = ?, status = ?, updated_at = ? WHERE id = ? AND due_at = ? AND status = 'active'")
				.bind(p.next_at, p.snooze_at, due, due === null ? "done" : "active", now, p.row.id, p.row.due_at);
		}),
	);
	return plans.filter((_, i) => (res[i]?.meta?.changes ?? 0) > 0);
}

export type Wait = (ms: number) => Promise<void>;
export const sleep: Wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Sends claimed reminders in time order, waiting for each one's second. */
export async function sendClaimed(db: D1Database, api: TgApi, items: Claimed[], clock: () => number = Date.now, wait: Wait = sleep): Promise<{ sent: number; failed: number }> {
	const sorted = [...items].sort((a, b) => a.at - b.at);
	const done: { id: number; at: number; msg: number | null }[] = [];
	const retry: Claimed[] = [];
	const stalled = new Set<number>();
	let blockedUntil = 0;

	for (const c of sorted) {
		const r = c.row;
		if (stalled.has(r.chat_id) || r.chat_blocked) {
			stalled.add(r.chat_id);
			retry.push(c);
			continue;
		}
		const delay = c.at - clock();
		if (delay > 0) await wait(delay);
		if (clock() < blockedUntil) {
			retry.push(c);
			continue;
		}
		const chat = { zone: r.zone, lang: r.lang, h12: r.h12, snooze: r.snooze, default_time: r.default_time } as Chat;
		try {
			const sent = await api.call<TgMessage>("sendMessage", {
				chat_id: r.chat_id,
				text: firedText(r, chat, clock(), c.next_at),
				parse_mode: "HTML",
				link_preview_options: { is_disabled: true },
				reply_markup: firedKeyboard(r, chat, clock()),
				// Quote what the person wrote, so the reminder comes with its context.
				...(r.source_msg ? { reply_parameters: { message_id: r.source_msg, allow_sending_without_reply: true } } : {}),
			});
			done.push({ id: r.id, at: clock(), msg: sent?.message_id ?? null });
			if (r.confirm_msg && !r.sent_count) await refreshConfirmation(api, c, chat, clock());
		} catch (e) {
			if (e instanceof TelegramError && e.unreachable) {
				stalled.add(r.chat_id);
				retry.push(c);
			} else {
				if (e instanceof TelegramError && e.retryAfter) blockedUntil = clock() + e.retryAfter * 1000;
				console.error("send failed", r.id, e);
				retry.push(c);
			}
		}
	}

	const now = clock();
	const stmts: D1PreparedStatement[] = [];
	for (const d of done) stmts.push(db.prepare("UPDATE reminders SET sent_count = sent_count + 1, last_sent_at = ?, fired_msg = COALESCE(?, fired_msg) WHERE id = ?").bind(d.at, d.msg, d.id));
	for (const c of retry) {
		if (stalled.has(c.row.chat_id)) continue;
		// Not sent: put the time back as a snooze so the next run tries again.
		const snooze = c.snooze_at === null ? c.at : Math.min(c.snooze_at, c.at);
		stmts.push(
			db
				.prepare("UPDATE reminders SET snooze_at = ?, due_at = ?, status = 'active', updated_at = ? WHERE id = ? AND status IN ('active', 'done')")
				.bind(snooze, dueOf(c.next_at, snooze), now, c.row.id),
		);
	}
	for (const chatId of stalled) {
		stmts.push(db.prepare("UPDATE chats SET blocked = 1, updated_at = ? WHERE id = ?").bind(now, chatId));
		// Keep each reminder's missed time, so it goes out once the chat is back.
		for (const c of retry.filter((x) => x.row.chat_id === chatId)) {
			const snooze = c.snooze_at === null ? c.at : Math.min(c.snooze_at, c.at);
			stmts.push(db.prepare("UPDATE reminders SET snooze_at = ?, due_at = ?, updated_at = ? WHERE id = ?").bind(snooze, dueOf(c.next_at, snooze), now, c.row.id));
		}
		stmts.push(db.prepare("UPDATE reminders SET status = 'stalled', updated_at = ? WHERE chat_id = ? AND status IN ('active', 'done') AND due_at IS NOT NULL").bind(now, chatId));
	}
	if (stmts.length) await db.batch(stmts);
	return { sent: done.length, failed: retry.length };
}

/**
 * After a reminder's first send, its confirmation still shows the time that
 * just passed and an Undo button. Show the state after this send instead.
 */
async function refreshConfirmation(api: TgApi, c: Claimed, chat: Chat, now: number): Promise<void> {
	const r = c.row;
	const after: Reminder = { ...r, next_at: c.next_at, snooze_at: c.snooze_at, status: dueOf(c.next_at, c.snooze_at) === null ? "done" : "active", sent_count: r.sent_count + 1 };
	await api
		.call("editMessageText", {
			chat_id: r.chat_id,
			message_id: r.confirm_msg,
			text: details(after, chat, now),
			parse_mode: "HTML",
			link_preview_options: { is_disabled: true },
			reply_markup: confirmKeyboard(after, chat),
		})
		.catch(() => {});
}

export function chunk<T>(xs: T[], n: number): T[][] {
	const out: T[][] = [];
	for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
	return out;
}

/** Only one run at a time: a lock that expires on its own. */
export async function lock(db: D1Database, now: number, ttl = 90_000): Promise<boolean> {
	const r = await db
		.prepare("INSERT INTO kv (key, value) VALUES ('tick', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value WHERE CAST(kv.value AS INTEGER) < ? RETURNING value")
		.bind(String(now + ttl), now)
		.first();
	return !!r;
}

export async function unlock(db: D1Database): Promise<void> {
	await db.prepare("DELETE FROM kv WHERE key = 'tick'").run();
}
