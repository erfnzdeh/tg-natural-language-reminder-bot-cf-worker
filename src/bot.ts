// What the bot does with each update: messages, edits and button presses.

import {
	type Chat,
	createChat,
	getChat,
	getReminder,
	insertReminder,
	listReminders,
	PAGE,
	type Pending,
	pendingOf,
	type Reminder,
	reminderBySource,
	reschedule,
	ruleOf,
	setConfirm,
	setPending,
	setStatus,
	setText,
	updateChat,
	wake,
} from "./db.ts";
import { clock as fmtClock, faDigits, relative, when as fmtWhen } from "./format.ts";
import { t } from "./i18n.ts";
import { parse, type Parsed, type When } from "./parse.ts";
import { nextAfter } from "./recur.ts";
import { cb, confirmKeyboard, details, fmtOf, viewKeyboard, zoneClock } from "./render.ts";
import { escapeHtml, TelegramError, type TgApi, type TgButton, type TgCallback, type TgMarkup, type TgMessage, type TgUpdate, type TgUser } from "./telegram.ts";
import { MINUTE } from "./time.ts";
import { findZone, guessZone, POPULAR, zoneLabel } from "./zones.ts";

export interface BotConfig {
	username: string;
	defaultZone: string;
}

const MAX_TEXT = 1000;
/** New reminders per chat in 24 hours: keeps one runaway chat from using up the free D1 writes. */
export const DAILY_LIMIT = 300;

function nonce(): string {
	return Math.random().toString(36).slice(2, 8);
}

export class Bot {
	constructor(
		private readonly db: D1Database,
		private readonly api: TgApi,
		private readonly cfg: BotConfig,
		private readonly clock: () => number = Date.now,
	) {}

	async handle(u: TgUpdate): Promise<void> {
		if (u.message) return this.onMessage(u.message);
		if (u.edited_message) return this.onEdit(u.edited_message);
		if (u.callback_query) return this.onCallback(u.callback_query);
		if (u.my_chat_member) {
			const st = u.my_chat_member.new_chat_member.status;
			if (st === "kicked" || st === "left") await updateChat(this.db, u.my_chat_member.chat.id, { blocked: 1 }, this.clock());
		}
	}

	// ---- helpers -----------------------------------------------------------

	private async send(chatId: number, text: string, extra: Record<string, unknown> = {}): Promise<TgMessage | null> {
		try {
			return await this.api.call<TgMessage>("sendMessage", { chat_id: chatId, text, parse_mode: "HTML", link_preview_options: { is_disabled: true }, ...extra });
		} catch (e) {
			if (e instanceof TelegramError && e.unreachable) {
				await updateChat(this.db, chatId, { blocked: 1 }, this.clock());
				return null;
			}
			throw e;
		}
	}

	private async edit(chatId: number, msgId: number, text: string, markup?: TgMarkup): Promise<void> {
		try {
			await this.api.call("editMessageText", {
				chat_id: chatId,
				message_id: msgId,
				text,
				parse_mode: "HTML",
				link_preview_options: { is_disabled: true },
				reply_markup: markup ?? { inline_keyboard: [] },
			});
		} catch (e) {
			// Pressing the same button twice edits to the same text.
			if (e instanceof TelegramError && /not modified/i.test(e.description)) return;
			if (e instanceof TelegramError && e.code === 400) {
				// Too old to edit, or gone: say it in a new message instead.
				await this.send(chatId, text, markup ? { reply_markup: markup } : {});
				return;
			}
			throw e;
		}
	}

	private async chatFor(c: { id: number; type: string }, from: TgUser | undefined): Promise<Chat> {
		const now = this.clock();
		let chat = await getChat(this.db, c.id);
		if (!chat) {
			const lang = (from?.language_code ?? "").startsWith("fa") ? "fa" : "en";
			chat = await createChat(
				this.db,
				{ id: c.id, type: c.type, lang, zone: guessZone(from?.language_code, this.cfg.defaultZone), date_order: lang === "fa" ? "dmy" : "mdy" },
				now,
			);
		} else if (chat.blocked) {
			await wake(this.db, chat.id, now);
			chat.blocked = 0;
		}
		return chat;
	}

	private parseFor(chat: Chat, text: string, timeOnly = false): Parsed {
		return parse(text, { now: this.clock(), zone: chat.zone, dateOrder: chat.date_order, defaultTime: chat.default_time, timeOnly });
	}

	/** First reminder in a chat whose zone is only a guess: say which zone it used. */
	private zoneNote(chat: Chat): string {
		if (chat.zone_set) return "";
		const { zone, clock } = zoneClock(chat, this.clock());
		return `\n\n${t(chat.lang).tzGuessed(zone, clock)}`;
	}

	private async markZoneSeen(chat: Chat) {
		if (!chat.zone_set) await updateChat(this.db, chat.id, { zone_set: 1 }, this.clock());
	}

	// ---- messages ------------------------------------------------------------

	private async onMessage(msg: TgMessage): Promise<void> {
		if (msg.from?.is_bot) return;
		const group = msg.chat.type !== "private";
		const raw = (msg.text ?? msg.caption ?? "").trim();
		if (!raw) return;

		const cmd = /^\/([a-z_]+)(?:@(\w+))?(?:\s+([\s\S]*))?$/i.exec(raw);
		if (cmd && cmd[2] && cmd[2].toLowerCase() !== this.cfg.username.toLowerCase()) return;
		const replyToBot = msg.reply_to_message?.from?.is_bot && msg.reply_to_message.from.username?.toLowerCase() === this.cfg.username.toLowerCase();
		// In groups: only commands and replies to the bot.
		if (group && !cmd && !replyToBot) return;

		const chat = await this.chatFor(msg.chat, msg.from);
		const s = t(chat.lang);
		const now = this.clock();

		if (cmd) {
			const name = cmd[1]!.toLowerCase();
			const arg = (cmd[3] ?? "").trim();
			if (!["remind", "r", "add", "new"].includes(name)) await setPending(this.db, chat.id, null, now);
			switch (name) {
				case "start": {
					const { zone, clock } = zoneClock(chat, now);
					await this.send(chat.id, s.welcome(zone, clock));
					return;
				}
				case "help":
					await this.send(chat.id, group ? `${s.help}\n\n${s.groupHint}` : s.help);
					return;
				case "formats":
				case "examples":
					await this.send(chat.id, s.formats);
					return;
				case "list":
					return this.showList(chat, 0);
				case "timezone":
				case "tz":
					if (arg) return this.setZoneFromText(chat, arg);
					return this.askZone(chat);
				case "settings":
					return this.showSettings(chat);
				case "language":
				case "lang": {
					const lang = chat.lang === "fa" ? "en" : "fa";
					await updateChat(this.db, chat.id, { lang }, now);
					chat.lang = lang;
					await this.send(chat.id, t(lang).saved);
					return;
				}
				case "cancel": {
					const p = pendingOf(chat, now);
					await this.send(chat.id, p ? s.cancelled : s.nothingToCancel);
					return;
				}
				case "remind":
				case "r":
				case "add":
				case "new":
					if (!arg) {
						await this.send(chat.id, group ? s.groupHint : s.askWhat);
						return;
					}
					return this.onText(chat, msg, arg);
				default:
					// Unknown commands in private chats: try them as text, minus the slash.
					if (group) return;
					return this.onText(chat, msg, raw.slice(1));
			}
		}

		if (replyToBot && msg.reply_to_message) {
			const id = reminderIdIn(msg.reply_to_message);
			const p = pendingOf(chat, now);
			// A reply to a reminder (not to a question the bot is waiting on): move that reminder.
			if (id !== null && !(p && (p.k === "rename" || p.k === "tz" || p.k === "when"))) return this.rescheduleFromText(chat, id, raw, "reply");
		}
		return this.onText(chat, msg, raw);
	}

	/** A message that may answer a question, or is a new reminder. */
	private async onText(chat: Chat, msg: TgMessage, text: string): Promise<void> {
		const now = this.clock();
		const s = t(chat.lang);
		const p = pendingOf(chat, now);
		if (p) {
			const done = await this.answer(chat, msg, text, p);
			if (done) return;
		}
		const parsed = this.parseFor(chat, text);
		if (!parsed.when) {
			// No time: keep the text and ask when.
			const title = (parsed.title || text).slice(0, MAX_TEXT);
			const draft: Pending = { k: "when", text: title, src: msg.message_id, nonce: nonce(), at: now };
			await setPending(this.db, chat.id, draft, now);
			await this.send(chat.id, s.askWhen(escapeHtml(title)), { reply_markup: this.whenKeyboard(chat, draft.nonce), reply_parameters: { message_id: msg.message_id, allow_sending_without_reply: true } });
			return;
		}
		await setPending(this.db, chat.id, null, now);
		await this.create(chat, msg, parsed.title || s.defaultTitle, parsed.when, msg.message_id);
	}

	/** Answers to a pending question. Returns false when the message is something else. */
	private async answer(chat: Chat, msg: TgMessage, text: string, p: Pending): Promise<boolean> {
		const now = this.clock();
		const s = t(chat.lang);
		switch (p.k) {
			case "tz":
				await this.setZoneFromText(chat, text);
				return true;
			case "rename": {
				const r = await getReminder(this.db, chat.id, p.id);
				await setPending(this.db, chat.id, null, now);
				if (!r) {
					await this.send(chat.id, s.gone);
					return true;
				}
				await setText(this.db, r.id, text.slice(0, MAX_TEXT), now);
				r.text = text.slice(0, MAX_TEXT);
				await this.send(chat.id, details(r, chat, now, s.renamed), { reply_markup: confirmKeyboard(r, chat) });
				return true;
			}
			case "snooze":
			case "time": {
				const parsed = this.parseFor(chat, text, true);
				if (parsed.when && !parsed.title) {
					await setPending(this.db, chat.id, null, now);
					await this.rescheduleFromText(chat, p.id, text, p.k === "snooze" ? "snooze" : "time");
					return true;
				}
				if (parsed.when) {
					// A whole new reminder: forget the question.
					await setPending(this.db, chat.id, null, now);
					return false;
				}
				await this.send(chat.id, s.badTime);
				return true;
			}
			case "when": {
				const parsed = this.parseFor(chat, text, true);
				if (parsed.when && !parsed.title) {
					await setPending(this.db, chat.id, null, now);
					await this.create(chat, msg, p.text, parsed.when, p.src ?? null);
					return true;
				}
				// Anything else starts over: a reminder with its own time, or a new text to ask about.
				await setPending(this.db, chat.id, null, now);
				return false;
			}
		}
	}

	private whenKeyboard(chat: Chat, n: string): TgMarkup {
		const s = t(chat.lang);
		const quick = [15, 30, 60, 180].map((m) => cb(s.dur(m), `w|${n}|${m}`));
		return {
			inline_keyboard: [quick, [cb(s.tomorrowAt(fmtClock(chat.default_time, fmtOf(chat))), `wt|${n}`), cb(s.b.cancel, `wx|${n}`)]],
		};
	}

	private async create(chat: Chat, msg: TgMessage | null, title: string, w: When, src: number | null): Promise<void> {
		const now = this.clock();
		const s = t(chat.lang);
		if (w.at <= now - MINUTE) {
			await this.send(chat.id, s.past(fmtWhen(w.at, fmtOf(chat), now)));
			return;
		}
		const recent = await this.db.prepare("SELECT COUNT(*) AS n FROM reminders WHERE chat_id = ? AND created_at > ?").bind(chat.id, now - 86_400_000).first<{ n: number }>();
		if ((recent?.n ?? 0) >= DAILY_LIMIT) {
			await this.send(chat.id, s.tooMany);
			return;
		}
		const text = title.slice(0, MAX_TEXT);
		const id = await insertReminder(
			this.db,
			{ chat_id: chat.id, user_id: msg?.from?.id ?? null, text, rule: w.kind === "repeat" ? w.rule : null, next_at: Math.max(w.at, now), source_msg: src },
			now,
		);
		const r = (await getReminder(this.db, chat.id, id))!;
		const sent = await this.send(chat.id, details(r, chat, now, s.created) + this.zoneNote(chat), {
			reply_markup: confirmKeyboard(r, chat, true),
			...(src ? { reply_parameters: { message_id: src, allow_sending_without_reply: true } } : {}),
		});
		if (sent) await setConfirm(this.db, id, sent.message_id);
		await this.markZoneSeen(chat);
	}

	/**
	 * A new time for an existing reminder. "snooze" and "reply" to a fired
	 * reminder add a one-off time and keep any repeat; "time" replaces the schedule.
	 */
	private async rescheduleFromText(chat: Chat, id: number, text: string, mode: "snooze" | "time" | "reply"): Promise<void> {
		const now = this.clock();
		const s = t(chat.lang);
		const r = await getReminder(this.db, chat.id, id);
		if (!r || r.status === "deleted") {
			await this.send(chat.id, s.gone);
			return;
		}
		const parsed = this.parseFor(chat, text, true);
		if (!parsed.when) {
			await this.send(chat.id, s.badTime);
			return;
		}
		const w = parsed.when;
		if (w.at <= now - MINUTE) {
			await this.send(chat.id, s.past(fmtWhen(w.at, fmtOf(chat), now)));
			return;
		}
		const rule = ruleOf(r);
		if (w.kind === "repeat" || mode === "time" || (!rule && r.next_at !== null)) {
			// A new schedule: a repeat the user typed, "change time", or a one-off that hasn't gone off yet.
			const newRule = w.kind === "repeat" ? w.rule : mode === "time" ? null : rule;
			await reschedule(this.db, r, { rule: newRule, next_at: Math.max(w.at, now), snooze_at: null, status: "active" }, now);
		} else {
			// A snooze: a repeat keeps its schedule, a finished one-off comes back once.
			await reschedule(this.db, r, { next_at: r.next_at, snooze_at: Math.max(w.at, now), status: r.status === "paused" ? "paused" : "active" }, now);
		}
		const fresh = (await getReminder(this.db, chat.id, id))!;
		await this.send(chat.id, details(fresh, chat, now, s.updated), { reply_markup: confirmKeyboard(fresh, chat) });
	}

	private async onEdit(msg: TgMessage): Promise<void> {
		const raw = (msg.text ?? msg.caption ?? "").trim();
		if (!raw) return;
		const chat = await getChat(this.db, msg.chat.id);
		if (!chat) return;
		const r = await reminderBySource(this.db, chat.id, msg.message_id);
		if (!r) return;
		const now = this.clock();
		const s = t(chat.lang);
		const text = raw.replace(/^\/(?:remind|r|new)(?:@\w+)?\s+/i, "");
		const parsed = this.parseFor(chat, text);
		const title = (parsed.title || s.defaultTitle).slice(0, MAX_TEXT);
		if (parsed.when && parsed.when.at > now - MINUTE) {
			await reschedule(this.db, r, { rule: parsed.when.kind === "repeat" ? parsed.when.rule : null, next_at: Math.max(parsed.when.at, now), snooze_at: null, text: title, status: r.status === "paused" ? "paused" : "active" }, now);
		} else {
			await setText(this.db, r.id, title, now);
		}
		const fresh = (await getReminder(this.db, chat.id, r.id))!;
		const body = details(fresh, chat, now, s.updated);
		if (r.confirm_msg) await this.edit(chat.id, r.confirm_msg, body, confirmKeyboard(fresh, chat, true));
		else await this.send(chat.id, body, { reply_markup: confirmKeyboard(fresh, chat, true) });
	}

	// ---- list, view, settings -------------------------------------------------

	private async listBody(chat: Chat, page: number): Promise<{ text: string; markup: TgMarkup }> {
		const now = this.clock();
		const s = t(chat.lang);
		const { rows, total } = await listReminders(this.db, chat.id, page);
		if (!total) return { text: s.listEmpty, markup: { inline_keyboard: [] } };
		const f = fmtOf(chat);
		const lines = rows.map((r, i) => {
			const n = page * PAGE + i + 1;
			const at = r.due_at ?? r.next_at;
			const icon = r.status === "paused" ? "⏸" : r.rule ? "🔁" : r.snooze_at ? "💤" : "🔔";
			const time = at !== null ? fmtWhen(at, f, now) : "";
			const label = chat.lang === "fa" ? faDigits(n) : String(n);
			return `${label}. ${icon} ${escapeHtml(r.text.split("\n")[0]!.slice(0, 60))}${time ? ` · <i>${time}</i>` : ""}`;
		});
		const nums: TgButton[] = rows.map((r, i) => cb(chat.lang === "fa" ? faDigits(page * PAGE + i + 1) : String(page * PAGE + i + 1), `o|${r.id}|${page}`));
		const kb: TgButton[][] = [];
		for (let i = 0; i < nums.length; i += 4) kb.push(nums.slice(i, i + 4));
		const nav: TgButton[] = [];
		if (page > 0) nav.push(cb(s.b.prev, `ls|${page - 1}`));
		if ((page + 1) * PAGE < total) nav.push(cb(s.b.next, `ls|${page + 1}`));
		if (nav.length) kb.push(nav);
		return { text: `${s.listTitle(total)}\n\n${lines.join("\n")}\n\n${s.listPick}`, markup: { inline_keyboard: kb } };
	}

	private async showList(chat: Chat, page: number, editMsg?: number): Promise<void> {
		const { text, markup } = await this.listBody(chat, page);
		if (editMsg) await this.edit(chat.id, editMsg, text, markup);
		else await this.send(chat.id, text, { reply_markup: markup });
	}

	private async askZone(chat: Chat, editMsg?: number): Promise<void> {
		const now = this.clock();
		const s = t(chat.lang);
		await setPending(this.db, chat.id, { k: "tz", at: now }, now);
		const buttons = POPULAR.map((z) => {
			const { clock } = zoneClock({ ...chat, zone: z }, now);
			return cb(`${z === chat.zone ? "✅ " : ""}${zoneLabel(z)} ${clock}`, `tz|${z}`);
		});
		const kb: TgButton[][] = [];
		for (let i = 0; i < buttons.length; i += 3) kb.push(buttons.slice(i, i + 3));
		const { zone, clock } = zoneClock(chat, now);
		if (editMsg) await this.edit(chat.id, editMsg, s.tzAsk(zone, clock), { inline_keyboard: kb });
		else await this.send(chat.id, s.tzAsk(zone, clock), { reply_markup: { inline_keyboard: kb } });
	}

	private async setZone(chat: Chat, zone: string, editMsg?: number): Promise<void> {
		const now = this.clock();
		await updateChat(this.db, chat.id, { zone, zone_set: 1, pending: null }, now);
		chat.zone = zone;
		chat.zone_set = 1;
		await this.refreshSchedules(chat);
		const { clock } = zoneClock(chat, now);
		const text = t(chat.lang).tzSet(zoneLabel(zone), clock);
		if (editMsg) await this.edit(chat.id, editMsg, text);
		else await this.send(chat.id, text);
	}

	private async setZoneFromText(chat: Chat, text: string): Promise<void> {
		const zone = findZone(text, this.clock());
		if (!zone) {
			await this.send(chat.id, t(chat.lang).tzUnknown);
			return;
		}
		await this.setZone(chat, zone);
	}

	/**
	 * After a zone change, repeating reminders keep their wall-clock times (9:00
	 * stays 9:00 in the new zone). One-off reminders keep their instant.
	 */
	private async refreshSchedules(chat: Chat): Promise<void> {
		const now = this.clock();
		const rows = (await this.db.prepare("SELECT * FROM reminders WHERE chat_id = ? AND rule IS NOT NULL AND status IN ('active', 'paused')").bind(chat.id).all<Reminder>()).results;
		for (const r of rows) {
			const rule = ruleOf(r)!;
			const next = nextAfter(rule, chat.zone, now);
			await reschedule(this.db, r, { next_at: next, snooze_at: r.snooze_at, status: r.status === "paused" ? "paused" : undefined }, now);
		}
	}

	private settingsBody(chat: Chat): { text: string; markup: TgMarkup } {
		const s = t(chat.lang);
		const f = fmtOf(chat);
		const snooze = chat.snooze.split(",").map((m) => s.dur(Number(m))).join(" ");
		const rows: TgButton[][] = [
			[cb(s.sLang, "st|lang")],
			[cb(s.sZone(zoneLabel(chat.zone)), "st|tz")],
			...(chat.lang === "en" ? [[cb(s.sClock(!!chat.h12), "st|h12")]] : []),
			[cb(s.sOrder(chat.date_order), "st|order")],
			[cb(s.sDefault(fmtClock(chat.default_time, f)), "st|dt")],
			[cb(s.sSnooze(snooze), "st|snz")],
		];
		return { text: s.settingsTitle, markup: { inline_keyboard: rows } };
	}

	private async showSettings(chat: Chat, editMsg?: number): Promise<void> {
		const { text, markup } = this.settingsBody(chat);
		if (editMsg) await this.edit(chat.id, editMsg, text, markup);
		else await this.send(chat.id, text, { reply_markup: markup });
	}

	// ---- buttons -------------------------------------------------------------

	private async onCallback(q: TgCallback): Promise<void> {
		const data = q.data ?? "";
		const msg = q.message;
		let toast = "";
		try {
			if (!msg) return;
			const chat = await this.chatFor(msg.chat, q.from);
			toast = await this.press(chat, msg, data, q.from);
		} finally {
			await this.api.call("answerCallbackQuery", { callback_query_id: q.id, ...(toast ? { text: toast } : {}) }).catch(() => {});
		}
	}

	/** Handles a button; returns a short toast, if any. */
	private async press(chat: Chat, msg: TgMessage, data: string, from: TgUser): Promise<string> {
		const now = this.clock();
		const s = t(chat.lang);
		const [kind, a, b] = data.split("|");
		const id = Number(a);

		// Draft buttons, under "When should I remind you?"
		if (kind === "w" || kind === "wt" || kind === "wx") {
			const p = pendingOf(chat, now);
			if (!p || p.k !== "when" || p.nonce !== a) {
				await this.edit(chat.id, msg.message_id, s.cancelled);
				return "";
			}
			await setPending(this.db, chat.id, null, now);
			if (kind === "wx") {
				await this.edit(chat.id, msg.message_id, s.cancelled);
				return "";
			}
			let at: number;
			if (kind === "w") at = now + Number(b) * MINUTE;
			else {
				const parsed = this.parseFor(chat, "tomorrow");
				at = parsed.when!.at;
			}
			await this.api.call("deleteMessage", { chat_id: chat.id, message_id: msg.message_id }).catch(() => {});
			await this.create(chat, { ...msg, from }, p.text, { kind: "once", at }, p.src ?? null);
			return "";
		}

		if (kind === "ls") {
			await this.showList(chat, Number(a) || 0, msg.message_id);
			return "";
		}
		if (kind === "tz") {
			const z = a && findZone(a, now);
			if (z) await this.setZone(chat, z, msg.message_id);
			return "";
		}
		if (kind === "st") return this.pressSetting(chat, msg, a!);

		const r = Number.isInteger(id) ? await getReminder(this.db, chat.id, id) : null;
		if (!r) {
			await this.edit(chat.id, msg.message_id, s.gone);
			return "";
		}
		const rule = ruleOf(r);
		const page = Number(b) || 0;

		switch (kind) {
			case "o":
				await this.edit(chat.id, msg.message_id, details(r, chat, now), viewKeyboard(r, chat, page));
				return "";
			case "sz": {
				// Snooze by a preset, from a fired reminder.
				const mins = Math.max(1, Math.min(Number(b) || 15, 60 * 24 * 30));
				const at = now + mins * MINUTE;
				if (r.status === "deleted") return s.gone;
				await reschedule(this.db, r, { next_at: rule ? r.next_at : null, snooze_at: at, status: r.status === "paused" ? "paused" : "active" }, now);
				const note = s.snoozedUntil(fmtWhen(at, fmtOf(chat), now), relative(at, fmtOf(chat), now));
				await this.edit(chat.id, msg.message_id, `${stripNotes(msg)}\n\n${note}`, { inline_keyboard: [[cb(s.b.other, `so|${r.id}`), cb(s.b.done, `dn|${r.id}`)]] });
				return "";
			}
			case "so":
				await setPending(this.db, chat.id, { k: "snooze", id: r.id, at: now }, now);
				await this.send(chat.id, s.askSnooze(escapeHtml(r.text)), chat.type === "private" ? {} : { reply_markup: { force_reply: true, selective: true } });
				return "";
			case "dn": {
				// Done: no more snoozes; a one-off is finished.
				if (r.snooze_at !== null) await reschedule(this.db, r, { next_at: rule ? r.next_at : null, snooze_at: null, status: r.status === "paused" ? "paused" : undefined }, now);
				await this.edit(chat.id, msg.message_id, `${stripNotes(msg)}\n\n${s.doneNote}`);
				return "";
			}
			case "ct":
				await setPending(this.db, chat.id, { k: "time", id: r.id, at: now }, now);
				await this.send(chat.id, s.askNewTime(escapeHtml(r.text)), chat.type === "private" ? {} : { reply_markup: { force_reply: true, selective: true } });
				return "";
			case "rn":
				await setPending(this.db, chat.id, { k: "rename", id: r.id, at: now }, now);
				await this.send(chat.id, s.askRename(escapeHtml(r.text)), chat.type === "private" ? {} : { reply_markup: { force_reply: true, selective: true } });
				return "";
			case "dl":
				await setStatus(this.db, r.id, "deleted", now);
				await this.edit(chat.id, msg.message_id, `<s>${escapeHtml(r.text)}</s>\n${s.deleted}`, { inline_keyboard: [[cb(s.b.restore, `rs|${r.id}`)]] });
				return "";
			case "rs": {
				let next = r.next_at;
				if (rule && (next === null || next < now)) next = nextAfter(rule, chat.zone, now);
				await reschedule(this.db, r, { next_at: next, snooze_at: r.snooze_at, status: next === null && r.snooze_at === null ? "done" : "active" }, now);
				const fresh = (await getReminder(this.db, chat.id, r.id))!;
				await this.edit(chat.id, msg.message_id, details(fresh, chat, now, s.restored), confirmKeyboard(fresh, chat));
				return "";
			}
			case "ps": {
				await setStatus(this.db, r.id, "paused", now);
				const fresh = (await getReminder(this.db, chat.id, r.id))!;
				await this.edit(chat.id, msg.message_id, details(fresh, chat, now), viewKeyboard(fresh, chat, page));
				return s.paused;
			}
			case "rm": {
				const next = rule ? nextAfter(rule, chat.zone, now) : r.next_at;
				await reschedule(this.db, r, { next_at: next, snooze_at: r.snooze_at && r.snooze_at > now ? r.snooze_at : null, status: "active" }, now);
				const fresh = (await getReminder(this.db, chat.id, r.id))!;
				await this.edit(chat.id, msg.message_id, details(fresh, chat, now), viewKeyboard(fresh, chat, page));
				return s.resumedNote;
			}
		}
		return "";
	}

	private async pressSetting(chat: Chat, msg: TgMessage, key: string): Promise<string> {
		const now = this.clock();
		switch (key) {
			case "lang":
				chat.lang = chat.lang === "fa" ? "en" : "fa";
				await updateChat(this.db, chat.id, { lang: chat.lang }, now);
				break;
			case "h12":
				chat.h12 = chat.h12 ? 0 : 1;
				await updateChat(this.db, chat.id, { h12: chat.h12 }, now);
				break;
			case "order":
				chat.date_order = chat.date_order === "dmy" ? "mdy" : "dmy";
				await updateChat(this.db, chat.id, { date_order: chat.date_order }, now);
				break;
			case "tz":
				await this.askZone(chat, msg.message_id);
				return "";
			case "dt": {
				// Cycle through common choices; simpler than asking.
				const opts = [8 * 60, 9 * 60, 10 * 60, 12 * 60, 18 * 60, 20 * 60];
				const i = opts.indexOf(chat.default_time);
				chat.default_time = opts[(i + 1) % opts.length]!;
				await updateChat(this.db, chat.id, { default_time: chat.default_time }, now);
				break;
			}
			case "snz": {
				const sets = ["15,30,60,180,1440", "5,10,15,30,60", "10,30,60,120", "60,180,1440,10080"];
				const i = sets.indexOf(chat.snooze);
				chat.snooze = sets[(i + 1) % sets.length]!;
				await updateChat(this.db, chat.id, { snooze: chat.snooze }, now);
				break;
			}
		}
		await this.showSettings(chat, msg.message_id);
		return "";
	}
}

/** The reminder a bot message is about, read from its buttons. */
export function reminderIdIn(m: TgMessage): number | null {
	for (const row of m.reply_markup?.inline_keyboard ?? []) {
		for (const b of row) {
			const x = /^(?:sz|so|dn|o|ct|rn|dl|rs|ps|rm)\|(\d+)/.exec(b.callback_data ?? "");
			if (x) return Number(x[1]);
		}
	}
	return null;
}

/** The fired message's text without notes added by earlier presses. */
function stripNotes(m: TgMessage): string {
	const text = m.text ?? "";
	// Telegram gives plain text back: rebuild the bold first line.
	const lines = text.split("\n");
	const cut = lines.findIndex((l) => /^(💤|✅)/.test(l));
	const keep = (cut === -1 ? lines : lines.slice(0, cut)).join("\n").trimEnd();
	const [first, ...rest] = keep.split("\n");
	const m1 = /^(🔔|🔁) (.*)$/.exec(first ?? "");
	const head = m1 ? `${m1[1]} <b>${escapeHtml(m1[2]!)}</b>` : escapeHtml(first ?? "");
	return [head, ...rest.map(escapeHtml)].join("\n");
}

