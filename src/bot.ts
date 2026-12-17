// What the bot does with each update: messages, edits and button presses.

import {
	type Chat,
	createChat,
	DEFAULT_SNOOZE,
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
import { clockAt, clock as fmtClock, day as fmtDay, relative, when as fmtWhen } from "./format.ts";
import { t } from "./i18n.ts";
import { normalize, parse, type Parsed, type When } from "./parse.ts";
import { nextAfter, type Rule } from "./recur.ts";
import { cb, confirmKeyboard, deletedText, details, firedText, fmtOf, retiredText, snoozeMinutes, viewKeyboard, zoneClock } from "./render.ts";
import { escapeHtml, TelegramError, type TgApi, type TgButton, type TgCallback, type TgMarkup, type TgMessage, type TgUpdate, type TgUser } from "./telegram.ts";
import { dayDiff, fromWall, MINUTE, toWall } from "./time.ts";
import { findZone, guessZone, POPULAR, zoneLabel } from "./zones.ts";

export interface BotConfig {
	username: string;
	defaultZone: string;
}

const MAX_TEXT = 1000;
/** New reminders per chat in 24 hours: keeps one runaway chat from using up the free D1 writes. */
export const DAILY_LIMIT = 300;
/** An answer to "new time?" that has other words in it asks what was meant, if the question is this fresh. */
const FORK_WINDOW = 10 * MINUTE;
/** Choices in /settings. */
const DEFAULT_TIMES = [8 * 60, 9 * 60, 10 * 60, 12 * 60, 18 * 60, 20 * 60];
const SNOOZE_SETS = [DEFAULT_SNOOZE, "5,10,15,30", "10,30,60,120", "15,30,60,180,1440", "60,180,1440,10080"];
/** A time written with am or pm, like "5pm" or "7:30 a.m.". */
const AMPM = /\d\s*(?:a\.?\s?m\.?|p\.?\s?m\.?)(?![a-z])/i;

function nonce(): string {
	return Math.random().toString(36).slice(2, 8);
}

/** Things to show along with a new reminder's confirmation. */
interface CreateOpts {
	/** The other reading of the time, offered as a button. */
	alt?: When;
	/** The time of day came from the chat's default. */
	defaulted?: boolean;
	/** A line to add at the end. */
	note?: string;
}

function minutesOf(at: number, zone: string): number {
	const w = toWall(at, zone);
	return w.h * 60 + w.mi;
}

/** How far apart two times of day are, going round midnight. */
function clockGap(a: number, b: number): number {
	const d = Math.abs(a - b) % 1440;
	return Math.min(d, 1440 - d);
}

function short(text: string, n: number): string {
	const line = text.split("\n")[0]!;
	return line.length > n ? `${line.slice(0, n - 1)}…` : line;
}

function capitalize(s: string): string {
	return s.charAt(0).toUpperCase() + s.slice(1);
}

function replyTo(id: number | null | undefined): Record<string, unknown> {
	return id ? { reply_parameters: { message_id: id, allow_sending_without_reply: true } } : {};
}

/** "9", "9:30", "18.30", "7pm" as minutes after midnight. */
function clockOfText(text: string): number | null {
	const m = /^(\d{1,2})(?:[:.](\d{2}))?\s*(a\.?\s?m\.?|p\.?\s?m\.?)?$/i.exec(normalize(text).trim());
	if (!m) return null;
	let h = Number(m[1]);
	const mi = Number(m[2] ?? 0);
	const mer = m[3]?.[0]?.toLowerCase();
	if (mer === "p" && h < 12) h += 12;
	if (mer === "a" && h === 12) h = 0;
	return h <= 23 && mi <= 59 ? h * 60 + mi : null;
}

/** "10m 30m 1h 3h" as minutes, or null when any part isn't a duration. */
function snoozeOfText(text: string): number[] | null {
	const parts = normalize(text).trim().split(/[\s,]+/).filter(Boolean);
	if (!parts.length) return null;
	const mins: number[] = [];
	for (const p of parts) {
		const m = /^(\d+)\s*(m|min|mins|h|hr|hrs|d|w)?$/.exec(p);
		if (!m) return null;
		const n = Number(m[1]) * ({ h: 60, hr: 60, hrs: 60, d: 1440, w: 10080 }[m[2] ?? ""] ?? 1);
		if (n < 1 || n > 30 * 1440) return null;
		mins.push(n);
	}
	return [...new Set(mins)].sort((a, b) => a - b).slice(0, 6);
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

	/**
	 * Edits a message. When it can't be edited (too old, or gone), the text goes
	 * out as a new message instead, unless `quiet`: then nothing happens.
	 */
	private async edit(chatId: number, msgId: number, text: string, markup?: TgMarkup, quiet = false): Promise<void> {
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
			if (quiet && e instanceof TelegramError) return;
			if (e instanceof TelegramError && e.code === 400) {
				await this.send(chatId, text, markup ? { reply_markup: markup } : {});
				return;
			}
			throw e;
		}
	}

	/** Takes the buttons off a message, keeping its text. */
	private async unbutton(chatId: number, msgId: number): Promise<void> {
		await this.api.call("editMessageReplyMarkup", { chat_id: chatId, message_id: msgId, reply_markup: { inline_keyboard: [] } }).catch(() => {});
	}

	private async remove(chatId: number, msgId: number): Promise<void> {
		await this.api.call("deleteMessage", { chat_id: chatId, message_id: msgId }).catch(() => {});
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
		chat.zone_set = 1;
	}

	/** Someone who writes "5pm" reads a 12-hour clock: switch to it, once, unless they chose in settings. */
	private async noteClock(chat: Chat, text: string): Promise<void> {
		if (chat.lang !== "en" || chat.h12_set || chat.h12 || !AMPM.test(text)) return;
		chat.h12 = 1;
		chat.h12_set = 1;
		await updateChat(this.db, chat.id, { h12: 1, h12_set: 1 }, this.clock());
	}

	/**
	 * A new message speaks for the reminder now: it becomes the one that's kept
	 * up to date, and the old confirmation says so and loses its buttons.
	 */
	private async moveLive(chat: Chat, old: Reminder, sent: TgMessage | null): Promise<void> {
		if (old.confirm_msg && old.confirm_msg !== sent?.message_id) await this.edit(chat.id, old.confirm_msg, retiredText(old, chat, this.clock()), undefined, true);
		if (sent) await setConfirm(this.db, old.id, sent.message_id);
	}

	/** Brings the confirmation in line after a change made from another message. */
	private async refreshConfirm(chat: Chat, r: Reminder, except: number): Promise<void> {
		if (!r.confirm_msg || r.confirm_msg === except) return;
		const s = t(chat.lang);
		if (r.status === "deleted") await this.edit(chat.id, r.confirm_msg, deletedText(r, chat), { inline_keyboard: [[cb(s.b.restore, `rs|${r.id}`)]] }, true);
		else await this.edit(chat.id, r.confirm_msg, details(r, chat, this.clock()), confirmKeyboard(r, chat), true);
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
					// Ask about the guessed zone once, with buttons, instead of again on the first reminder.
					const { zone, clock } = zoneClock(chat, now);
					const asking = !chat.zone_set;
					await this.send(chat.id, s.welcome(zone, clock, asking), asking ? { reply_markup: { inline_keyboard: [[cb(s.b.yes, "zy"), cb(s.b.changeZone, "zc")]] } } : {});
					await this.markZoneSeen(chat);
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
					if (p?.q) await this.unbutton(chat.id, p.q);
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
			const reply = msg.reply_to_message;
			const id = reminderIdIn(reply);
			const p = pendingOf(chat, now);
			// A reply to a reminder (not to a question the bot is waiting on): move that reminder.
			if (id !== null && !(p && ["rename", "tz", "when", "dt", "snz"].includes(p.k))) return this.rescheduleFromText(chat, id, raw, "reply", msg.message_id);
			// A time sent in reply to an earlier "when?" question answers that one.
			const draft = draftIn(reply);
			if (draft) {
				const parsed = this.parseFor(chat, raw, true);
				if (parsed.when && !parsed.title) {
					if (p?.k === "when" && p.q === reply.message_id) await setPending(this.db, chat.id, null, now);
					await this.noteClock(chat, raw);
					await this.remove(chat.id, reply.message_id);
					return this.create(chat, msg, draft.title, parsed.when, draft.src, { alt: parsed.alt, defaulted: parsed.defaulted });
				}
			}
		}
		return this.onText(chat, msg, raw);
	}

	/** A message that may answer a question, or is a new reminder. */
	private async onText(chat: Chat, msg: TgMessage, text: string): Promise<void> {
		const now = this.clock();
		const s = t(chat.lang);
		await this.noteClock(chat, text);
		const p = pendingOf(chat, now);
		if (p) {
			const done = await this.answer(chat, msg, text, p);
			if (done) return;
		}
		const parsed = this.parseFor(chat, text);
		if (!parsed.when) {
			// No time: keep the text and ask when.
			await this.askWhen(chat, (parsed.title || text).slice(0, MAX_TEXT), msg.message_id);
			return;
		}
		await setPending(this.db, chat.id, null, now);
		await this.create(chat, msg, parsed.title || s.defaultTitle, parsed.when, msg.message_id, { alt: parsed.alt, defaulted: parsed.defaulted });
	}

	/**
	 * Answers to a pending question. Returns false when the message is
	 * something else: a reminder of its own, or a second answer that didn't fit.
	 */
	private async answer(chat: Chat, msg: TgMessage, text: string, p: Pending): Promise<boolean> {
		const now = this.clock();
		const s = t(chat.lang);
		const clear = () => setPending(this.db, chat.id, null, now);
		/** An answer that didn't fit: ask once more, then let the next one through. */
		const retry = async (again: string) => {
			if ("tries" in p && p.tries) {
				await clear();
				return false;
			}
			await setPending(this.db, chat.id, { ...p, tries: 1 } as Pending, now);
			await this.send(chat.id, again);
			return true;
		};
		switch (p.k) {
			case "tz": {
				const zone = findZone(text, now);
				if (zone) {
					await this.setZone(chat, zone);
					return true;
				}
				// Not a zone, but a reminder: make it, and keep the zone.
				const parsed = this.parseFor(chat, text);
				if (parsed.when) {
					await clear();
					await this.create(chat, msg, parsed.title || s.defaultTitle, parsed.when, msg.message_id, {
						alt: parsed.alt,
						defaulted: parsed.defaulted,
						note: s.tzKept(zoneLabel(chat.zone)),
					});
					return true;
				}
				return retry(s.tzUnknown);
			}
			case "rename": {
				const r = await getReminder(this.db, chat.id, p.id);
				await clear();
				if (!r) {
					await this.send(chat.id, s.gone);
					return true;
				}
				const title = text.slice(0, MAX_TEXT);
				await setText(this.db, r.id, title, now);
				const fresh = { ...r, text: title };
				const sent = await this.send(chat.id, details(fresh, chat, now, s.renamed), { reply_markup: confirmKeyboard(fresh, chat), ...replyTo(msg.message_id) });
				await this.moveLive(chat, r, sent);
				return true;
			}
			case "snooze":
			case "time": {
				const parsed = this.parseFor(chat, text, true);
				if (parsed.when && !parsed.title) {
					await clear();
					await this.rescheduleFromText(chat, p.id, text, p.k, msg.message_id);
					return true;
				}
				if (parsed.when) {
					// A time with words: maybe a new reminder, maybe this one's new time. Ask, while the question is fresh.
					if (now - p.at < FORK_WINDOW) return this.askFork(chat, msg, text, parsed, p.id, p.k);
					await clear();
					return false;
				}
				return retry(s.badTime);
			}
			case "when": {
				const parsed = this.parseFor(chat, text, true);
				if (parsed.when && !parsed.title) {
					await clear();
					if (p.q) await this.remove(chat.id, p.q);
					await this.create(chat, msg, p.text, parsed.when, p.src ?? null, { alt: parsed.alt, defaulted: parsed.defaulted });
					return true;
				}
				// Anything else starts over: a reminder with its own time, or a new text to ask about.
				// The question keeps its buttons, and they still work.
				await clear();
				return false;
			}
			case "fork":
				// Typed instead of tapping: take it as a new message.
				await clear();
				if (p.q) await this.unbutton(chat.id, p.q);
				return false;
			case "dt": {
				const m = clockOfText(text);
				if (m === null) return retry(s.askDefault);
				await clear();
				await updateChat(this.db, chat.id, { default_time: m }, now);
				chat.default_time = m;
				await this.showSettings(chat);
				return true;
			}
			case "snz": {
				const mins = snoozeOfText(text);
				if (!mins) return retry(s.badSnoozeSet);
				await clear();
				chat.snooze = mins.join(",");
				await updateChat(this.db, chat.id, { snooze: chat.snooze }, now);
				await this.showSettings(chat);
				return true;
			}
		}
	}

	/** "Move standup to 10:00, or make a new reminder?" */
	private async askFork(chat: Chat, msg: TgMessage, text: string, parsed: Parsed, id: number, mode: "snooze" | "time"): Promise<boolean> {
		const now = this.clock();
		const s = t(chat.lang);
		const r = await getReminder(this.db, chat.id, id);
		if (!r || r.status === "deleted") {
			await setPending(this.db, chat.id, null, now);
			return false;
		}
		const n = nonce();
		const sent = await this.send(chat.id, s.fork(escapeHtml(r.text), fmtWhen(this.closer(parsed, r, chat).at, fmtOf(chat), now)), {
			reply_markup: { inline_keyboard: [[cb(s.b.moveIt(short(r.text, 24)), `fk|${n}|m`)], [cb(s.b.newOne(short(parsed.title, 24)), `fk|${n}|n`)]] },
			...replyTo(msg.message_id),
		});
		await setPending(this.db, chat.id, { k: "fork", id, text, mode, src: msg.message_id, nonce: n, at: now, q: sent?.message_id }, now);
		return true;
	}

	/** "When should I remind you about …?", with quick choices. After a time in the past, its next occurrence comes first. */
	private async askWhen(chat: Chat, title: string, src: number | null, past?: number): Promise<void> {
		const now = this.clock();
		const s = t(chat.lang);
		const n = nonce();
		const f = fmtOf(chat);
		const text = past === undefined ? s.askWhen(escapeHtml(title)) : s.askPast(fmtWhen(past, f, now), escapeHtml(title));
		const sent = await this.send(chat.id, text, { reply_markup: this.whenKeyboard(chat, n, past), ...replyTo(src) });
		await setPending(this.db, chat.id, { k: "when", text: title, ...(src ? { src } : {}), nonce: n, at: now, q: sent?.message_id }, now);
	}

	private whenKeyboard(chat: Chat, n: string, past?: number): TgMarkup {
		const now = this.clock();
		const s = t(chat.lang);
		if (past !== undefined) {
			// Same time of day, the next time it comes round.
			const p = toWall(past, chat.zone);
			const d = toWall(now, chat.zone);
			let again = fromWall(chat.zone, d.y, d.m, d.d, p.h, p.mi);
			if (again <= now) again = fromWall(chat.zone, d.y, d.m, d.d + 1, p.h, p.mi);
			const label = capitalize(fmtWhen(again, fmtOf(chat), now));
			return {
				inline_keyboard: [[cb(label, `wa|${n}|${Math.round(again / MINUTE)}`)], [cb(s.dur(60), `w|${n}|60`), cb(s.dur(180), `w|${n}|180`), cb(s.b.cancel, `wx|${n}`)]],
			};
		}
		const quick = [15, 30, 60, 180].map((m) => cb(s.dur(m), `w|${n}|${m}`));
		return {
			inline_keyboard: [quick, [cb(s.tomorrowAt(fmtClock(chat.default_time, fmtOf(chat))), `wt|${n}`), cb(s.b.cancel, `wx|${n}`)]],
		};
	}

	/** The button for the other reading of a new reminder's time. */
	private altButton(chat: Chat, r: Reminder, alt: When | undefined): TgButton | undefined {
		if (!alt) return undefined;
		const s = t(chat.lang);
		const f = fmtOf(chat);
		if (alt.kind === "once") return r.rule ? undefined : cb(s.b.instead(fmtWhen(alt.at, f, this.clock())), `al|${r.id}|${Math.round(alt.at / MINUTE)}`);
		const times = alt.rule.times;
		if (!r.rule || times?.length !== 1) return undefined;
		return cb(s.b.instead(fmtClock(times[0]!, f)), `ah|${r.id}|${times[0]}`);
	}

	private async create(chat: Chat, msg: TgMessage | null, title: string, w: When, src: number | null, opts: CreateOpts = {}): Promise<void> {
		const now = this.clock();
		const s = t(chat.lang);
		if (w.at <= now - MINUTE) {
			// In the past: keep the text, and offer the same time tomorrow.
			await this.askWhen(chat, title.slice(0, MAX_TEXT), src, w.at);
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
		let body = details(r, chat, now, s.created);
		if (opts.defaulted) body += `\n${s.usedDefault(fmtClock(chat.default_time, fmtOf(chat)))}`;
		body += opts.note ? `\n\n${opts.note}` : this.zoneNote(chat);
		const sent = await this.send(chat.id, body, {
			reply_markup: confirmKeyboard(r, chat, { created: true, alt: this.altButton(chat, r, opts.alt) }),
			...replyTo(src),
		});
		if (sent) await setConfirm(this.db, id, sent.message_id);
		await this.markZoneSeen(chat);
	}

	/** Of two readings of a new time, the one closer to the reminder's own time of day: 10 for a 09:30 standup means 10:00, not 22:00. */
	private closer(parsed: Parsed, r: Reminder, chat: Chat): When {
		const w = parsed.when!;
		const alt = parsed.alt;
		if (!alt) return w;
		const rule = ruleOf(r);
		const ref = r.next_at ?? r.snooze_at ?? r.last_sent_at;
		const own = rule?.times?.length ? rule.times[0]! : ref !== null ? minutesOf(ref, chat.zone) : null;
		if (own === null) return w;
		return clockGap(minutesOf(alt.at, chat.zone), own) < clockGap(minutesOf(w.at, chat.zone), own) ? alt : w;
	}

	/**
	 * A new time for an existing reminder. "snooze" and "reply" to a fired
	 * reminder add a one-off time and keep any repeat; "time" replaces the
	 * schedule, except that a time of day for a repeat keeps its days.
	 */
	private async rescheduleFromText(chat: Chat, id: number, text: string, mode: "snooze" | "time" | "reply", reply?: number): Promise<void> {
		const now = this.clock();
		const s = t(chat.lang);
		const r = await getReminder(this.db, chat.id, id);
		if (!r || r.status === "deleted") {
			await this.send(chat.id, s.gone);
			return;
		}
		await this.noteClock(chat, text);
		const parsed = this.parseFor(chat, text, true);
		if (!parsed.when) {
			await this.send(chat.id, s.badTime);
			return;
		}
		const w = this.closer(parsed, r, chat);
		if (w.at <= now - MINUTE) {
			await this.send(chat.id, s.past(fmtWhen(w.at, fmtOf(chat), now)));
			return;
		}
		const rule = ruleOf(r);
		const paused = r.status === "paused";
		if (mode === "time" && rule && w.kind === "once") {
			// A repeat keeps its days. A time of day moves its hour; a date alone moves where it picks up.
			let next: number | null;
			let newRule: Rule;
			if (rule.unit === "minute" || rule.unit === "hour") {
				newRule = { ...rule, start: w.at };
				next = w.at;
			} else {
				newRule = parsed.defaulted ? rule : { ...rule, times: [minutesOf(w.at, chat.zone)] };
				const d = toWall(w.at, chat.zone);
				next = nextAfter(newRule, chat.zone, Math.max(now, fromWall(chat.zone, d.y, d.m, d.d) - 1));
			}
			await reschedule(this.db, r, { rule: newRule, next_at: next, snooze_at: null, ...(paused ? { status: "paused" as const } : {}) }, now);
		} else if (w.kind === "repeat" || mode === "time" || (!rule && r.next_at !== null)) {
			// A new schedule: a repeat the user typed, "change time", or a one-off that hasn't gone off yet.
			const newRule = w.kind === "repeat" ? w.rule : mode === "time" ? null : rule;
			await reschedule(this.db, r, { rule: newRule, next_at: Math.max(w.at, now), snooze_at: null, status: paused && newRule ? "paused" : "active" }, now);
		} else {
			// A snooze: a repeat keeps its schedule, a finished one-off comes back once.
			await reschedule(this.db, r, { next_at: r.next_at, snooze_at: Math.max(w.at, now), status: paused ? "paused" : "active" }, now);
		}
		const fresh = (await getReminder(this.db, chat.id, id))!;
		const sent = await this.send(chat.id, details(fresh, chat, now, s.updated), { reply_markup: confirmKeyboard(fresh, chat), ...replyTo(reply) });
		await this.moveLive(chat, r, sent);
		// Snoozed by typing a time under "Other time": the fired message says until when, like a snooze button would.
		if (mode === "snooze" && fresh.fired_msg && fresh.snooze_at !== null) {
			const f = fmtOf(chat);
			await this.edit(
				chat.id,
				fresh.fired_msg,
				`${firedText(fresh, chat, now, null)}\n\n${s.snoozedUntil(fmtWhen(fresh.snooze_at, f, now), relative(fresh.snooze_at, f, now))}`,
				{ inline_keyboard: [[cb(s.b.other, `so|${r.id}`), cb(s.b.done, `dn|${r.id}`)]] },
				true,
			);
		}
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
		if (r.confirm_msg) await this.edit(chat.id, r.confirm_msg, body, confirmKeyboard(fresh, chat, { created: true }));
		else await this.send(chat.id, body, { reply_markup: confirmKeyboard(fresh, chat, { created: true }) });
	}

	// ---- list, view, settings -------------------------------------------------

	/** Grouped by day (today, tomorrow, later, paused), with a named button for each. */
	private async listBody(chat: Chat, page: number): Promise<{ text: string; markup: TgMarkup }> {
		const now = this.clock();
		const s = t(chat.lang);
		const { rows, total } = await listReminders(this.db, chat.id, page);
		if (!total) return { text: s.listEmpty, markup: { inline_keyboard: [] } };
		const f = fmtOf(chat);
		const today = toWall(now, chat.zone);
		const groups: [string, string[]][] = [];
		const add = (head: string, line: string) => {
			const last = groups.at(-1);
			if (last && last[0] === head) last[1].push(line);
			else groups.push([head, [line]]);
		};
		const iconOf = (r: Reminder) => (r.status === "paused" ? "⏸" : r.rule ? "🔁" : r.snooze_at ? "💤" : "🔔");
		for (const r of rows) {
			const title = `${iconOf(r)} ${escapeHtml(short(r.text, 60))}`;
			const at = r.due_at ?? r.next_at;
			if (r.status === "paused") add(s.lPaused, title);
			else if (at === null) add(s.lLater, title);
			else {
				const days = dayDiff(today, toWall(at, chat.zone));
				// Before 4 AM, "tomorrow" means the coming morning, so the next day is just "later".
				if (days <= 0) add(s.lToday, `${title} · ${clockAt(at, f)}`);
				else if (days === 1 && today.h >= 4) add(s.lTomorrow, `${title} · ${clockAt(at, f)}`);
				else add(s.lLater, `${title} · ${fmtDay(at, f, now)} · ${clockAt(at, f)}`);
			}
		}
		const buttons = rows.map((r) => cb(`${iconOf(r)} ${short(r.text, 18)}`, `o|${r.id}|${page}`));
		const kb: TgButton[][] = [];
		for (let i = 0; i < buttons.length; i += 2) kb.push(buttons.slice(i, i + 2));
		const nav: TgButton[] = [];
		if (page > 0) nav.push(cb(s.b.prev, `ls|${page - 1}`));
		if ((page + 1) * PAGE < total) nav.push(cb(s.b.next, `ls|${page + 1}`));
		if (nav.length) kb.push(nav);
		const body = groups.map(([head, lines]) => `<b>${head}</b>\n${lines.join("\n")}`).join("\n\n");
		return { text: `${s.listTitle(total)}\n\n${body}\n\n${s.listPick}`, markup: { inline_keyboard: kb } };
	}

	private async showList(chat: Chat, page: number, editMsg?: number): Promise<void> {
		const { text, markup } = await this.listBody(chat, page);
		if (editMsg) await this.edit(chat.id, editMsg, text, markup);
		else await this.send(chat.id, text, { reply_markup: markup });
	}

	private async askZone(chat: Chat, editMsg?: number): Promise<void> {
		const now = this.clock();
		const s = t(chat.lang);
		const buttons = POPULAR.map((z) => {
			const { clock } = zoneClock({ ...chat, zone: z }, now);
			return cb(`${z === chat.zone ? "✅ " : ""}${zoneLabel(z)} ${clock}`, `tz|${z}`);
		});
		const kb: TgButton[][] = [];
		for (let i = 0; i < buttons.length; i += 3) kb.push(buttons.slice(i, i + 3));
		const { zone, clock } = zoneClock(chat, now);
		let q = editMsg;
		if (editMsg) await this.edit(chat.id, editMsg, s.tzAsk(zone, clock), { inline_keyboard: kb });
		else q = (await this.send(chat.id, s.tzAsk(zone, clock), { reply_markup: { inline_keyboard: kb } }))?.message_id;
		await setPending(this.db, chat.id, { k: "tz", at: now, ...(q ? { q } : {}) }, now);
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
		const snooze = snoozeMinutes(chat).map((m) => s.dur(m)).join(" ");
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
		const f = fmtOf(chat);
		const [kind, a, b] = data.split("|");
		const id = Number(a);

		// Draft buttons, under "When should I remind you?". The draft lives in the
		// pending question, or in the question message itself once another one replaced it.
		if (kind === "w" || kind === "wt" || kind === "wx" || kind === "wa") {
			const p = pendingOf(chat, now);
			const live = p && p.k === "when" && p.nonce === a ? p : null;
			const draft = live ? { title: live.text, src: live.src ?? null } : draftIn(msg);
			if (live) await setPending(this.db, chat.id, null, now);
			if (kind === "wx" || !draft) {
				await this.edit(chat.id, msg.message_id, s.cancelled);
				return "";
			}
			let at: number;
			if (kind === "w") at = now + Number(b) * MINUTE;
			else if (kind === "wa") at = Number(b) * MINUTE;
			else at = this.parseFor(chat, "tomorrow").when!.at;
			if (at <= now) return s.passed;
			await this.remove(chat.id, msg.message_id);
			await this.create(chat, { ...msg, from }, draft.title, { kind: "once", at }, draft.src);
			return "";
		}

		// "Move it, or a new reminder?"
		if (kind === "fk") {
			const p = pendingOf(chat, now);
			if (!p || p.k !== "fork" || p.nonce !== a) {
				await this.edit(chat.id, msg.message_id, s.cancelled);
				return "";
			}
			await setPending(this.db, chat.id, null, now);
			await this.remove(chat.id, msg.message_id);
			if (b === "m") {
				await this.rescheduleFromText(chat, p.id, p.text, p.mode, p.src);
				return "";
			}
			const parsed = this.parseFor(chat, p.text);
			if (parsed.when) await this.create(chat, { ...msg, from }, parsed.title || s.defaultTitle, parsed.when, p.src, { alt: parsed.alt, defaulted: parsed.defaulted });
			return "";
		}

		// The time zone question under /start.
		if (kind === "zy" || kind === "zc") {
			await this.markZoneSeen(chat);
			const { zone, clock } = zoneClock(chat, now);
			await this.edit(chat.id, msg.message_id, s.welcome(zone, clock, false), undefined, true);
			if (kind === "zc") await this.askZone(chat);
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
		if (kind === "st") return this.pressSetting(chat, msg, a!, b);

		const r = Number.isInteger(id) ? await getReminder(this.db, chat.id, id) : null;
		if (!r) {
			await this.edit(chat.id, msg.message_id, s.gone);
			return "";
		}
		const rule = ruleOf(r);
		const page = Number(b) || 0;
		const ask = async (pending: Pending, text: string) => {
			const sent = await this.send(chat.id, text, chat.type === "private" ? {} : { reply_markup: { force_reply: true, selective: true } });
			await setPending(this.db, chat.id, { ...pending, ...(sent ? { q: sent.message_id } : {}) } as Pending, now);
		};

		switch (kind) {
			case "o":
				await this.edit(chat.id, msg.message_id, details(r, chat, now), viewKeyboard(r, chat, page));
				return "";
			case "sz":
				// Snooze by a preset, from a fired reminder.
				return this.snoozeFired(chat, msg, r, now + Math.max(1, Math.min(Number(b) || 15, 60 * 24 * 30)) * MINUTE);
			case "sa": {
				// Snooze to a set time: "this evening", "tomorrow 09:00".
				const at = Number(b) * MINUTE;
				if (!(at > now)) return s.passed;
				return this.snoozeFired(chat, msg, r, at);
			}
			case "so":
				await ask({ k: "snooze", id: r.id, at: now }, s.askSnooze(escapeHtml(r.text)));
				return "";
			case "dn": {
				// Done: no more snoozes; a one-off is finished.
				if (r.snooze_at !== null) await reschedule(this.db, r, { next_at: rule ? r.next_at : null, snooze_at: null, status: r.status === "paused" ? "paused" : undefined }, now);
				await this.edit(chat.id, msg.message_id, `${stripNotes(msg)}\n\n${s.doneNote}`);
				return "";
			}
			case "sk": {
				// Skip the next time of a repeat.
				if (!rule || r.next_at === null || r.status === "deleted") return s.gone;
				const skipped = r.next_at;
				const next = nextAfter(rule, chat.zone, skipped);
				await reschedule(this.db, r, { next_at: next, snooze_at: r.snooze_at, status: r.status === "paused" ? "paused" : undefined }, now);
				const note = next !== null ? s.skipped(fmtWhen(skipped, f, now), fmtWhen(next, f, now)) : s.finished;
				await this.edit(chat.id, msg.message_id, `${firedText(r, chat, now, null)}\n\n${note}`, { inline_keyboard: [[cb(s.b.pause, `fp|${r.id}`), cb(s.b.done, `dn|${r.id}`)]] });
				await this.refreshConfirm(chat, (await getReminder(this.db, chat.id, r.id))!, msg.message_id);
				return "";
			}
			case "fp": {
				// Pause, from the fired message.
				if (!rule || r.status === "deleted") return s.gone;
				await setStatus(this.db, r.id, "paused", now);
				await this.edit(chat.id, msg.message_id, `${firedText(r, chat, now, null)}\n\n${s.pausedHere}`, { inline_keyboard: [[cb(s.b.resume, `fr|${r.id}`), cb(s.b.done, `dn|${r.id}`)]] });
				await this.refreshConfirm(chat, { ...r, status: "paused" }, msg.message_id);
				return s.paused;
			}
			case "fr": {
				// Resume, from the fired message.
				if (!rule || r.status === "deleted") return s.gone;
				const next = nextAfter(rule, chat.zone, now);
				await reschedule(this.db, r, { next_at: next, snooze_at: r.snooze_at && r.snooze_at > now ? r.snooze_at : null, status: "active" }, now);
				const note = next !== null ? s.resumedNext(fmtWhen(next, f, now)) : s.finished;
				await this.edit(chat.id, msg.message_id, `${firedText(r, chat, now, null)}\n\n${note}`, { inline_keyboard: [[cb(s.b.pause, `fp|${r.id}`), cb(s.b.done, `dn|${r.id}`)]] });
				await this.refreshConfirm(chat, (await getReminder(this.db, chat.id, r.id))!, msg.message_id);
				return s.resumedNote;
			}
			case "ct":
				await ask({ k: "time", id: r.id, at: now }, s.askNewTime(escapeHtml(r.text)));
				return "";
			case "rn":
				await ask({ k: "rename", id: r.id, at: now }, s.askRename(escapeHtml(r.text)));
				return "";
			case "dl": {
				await setStatus(this.db, r.id, "deleted", now);
				const gone = { ...r, status: "deleted" as const };
				await this.edit(chat.id, msg.message_id, deletedText(r, chat), { inline_keyboard: [[cb(s.b.restore, `rs|${r.id}`)]] });
				await this.refreshConfirm(chat, gone, msg.message_id);
				// Its last fired message would still offer snoozes.
				if (r.fired_msg && r.fired_msg !== msg.message_id) await this.edit(chat.id, r.fired_msg, `🔔 ${deletedText(r, chat)}`, undefined, true);
				return "";
			}
			case "rs": {
				let next = r.next_at;
				if (rule && (next === null || next < now)) next = nextAfter(rule, chat.zone, now);
				await reschedule(this.db, r, { next_at: next, snooze_at: r.snooze_at, status: next === null && r.snooze_at === null ? "done" : "active" }, now);
				const fresh = (await getReminder(this.db, chat.id, r.id))!;
				await this.edit(chat.id, msg.message_id, details(fresh, chat, now, s.restored), confirmKeyboard(fresh, chat));
				await this.refreshConfirm(chat, fresh, msg.message_id);
				return "";
			}
			case "ps": {
				await setStatus(this.db, r.id, "paused", now);
				const fresh = (await getReminder(this.db, chat.id, r.id))!;
				await this.edit(chat.id, msg.message_id, details(fresh, chat, now), this.keyboardFor(fresh, chat, msg, page));
				await this.refreshConfirm(chat, fresh, msg.message_id);
				return s.paused;
			}
			case "rm": {
				const next = rule ? nextAfter(rule, chat.zone, now) : r.next_at;
				await reschedule(this.db, r, { next_at: next, snooze_at: r.snooze_at && r.snooze_at > now ? r.snooze_at : null, status: "active" }, now);
				const fresh = (await getReminder(this.db, chat.id, r.id))!;
				await this.edit(chat.id, msg.message_id, details(fresh, chat, now), this.keyboardFor(fresh, chat, msg, page));
				await this.refreshConfirm(chat, fresh, msg.message_id);
				return s.resumedNote;
			}
			case "al": {
				// The other reading of a one-off's time.
				const at = Number(b) * MINUTE;
				if (!(at > now)) return s.passed;
				await reschedule(this.db, r, { rule: null, next_at: at, snooze_at: null, status: "active" }, now);
				const fresh = (await getReminder(this.db, chat.id, r.id))!;
				await this.edit(chat.id, msg.message_id, details(fresh, chat, now, s.updated), confirmKeyboard(fresh, chat, { created: true }));
				return "";
			}
			case "ah": {
				// The other half of the day for a repeat: 07:00 instead of 19:00.
				const m = Number(b);
				if (!rule || !Number.isInteger(m) || m < 0 || m >= 1440) return "";
				const newRule = { ...rule, times: [m] };
				await reschedule(this.db, r, { rule: newRule, next_at: nextAfter(newRule, chat.zone, now), snooze_at: r.snooze_at, ...(r.status === "paused" ? { status: "paused" as const } : {}) }, now);
				const fresh = (await getReminder(this.db, chat.id, r.id))!;
				await this.edit(chat.id, msg.message_id, details(fresh, chat, now, s.updated), confirmKeyboard(fresh, chat, { created: true }));
				return "";
			}
		}
		return "";
	}

	/** The confirmation keeps its own buttons; the view opened from /list keeps its way back. */
	private keyboardFor(r: Reminder, chat: Chat, msg: TgMessage, page: number): TgMarkup {
		return msg.message_id === r.confirm_msg ? confirmKeyboard(r, chat) : viewKeyboard(r, chat, page);
	}

	/** Snoozes from a fired message, and notes it there. */
	private async snoozeFired(chat: Chat, msg: TgMessage, r: Reminder, at: number): Promise<string> {
		const now = this.clock();
		const s = t(chat.lang);
		if (r.status === "deleted") return s.gone;
		const rule = ruleOf(r);
		await reschedule(this.db, r, { next_at: rule ? r.next_at : null, snooze_at: at, status: r.status === "paused" ? "paused" : "active" }, now);
		const f = fmtOf(chat);
		const note = s.snoozedUntil(fmtWhen(at, f, now), relative(at, f, now));
		await this.edit(chat.id, msg.message_id, `${stripNotes(msg)}\n\n${note}`, { inline_keyboard: [[cb(s.b.other, `so|${r.id}`), cb(s.b.done, `dn|${r.id}`)]] });
		return "";
	}

	/**
	 * Settings. Two-way choices switch on a tap; the default time and the
	 * snooze buttons open their choices, with the current one ticked.
	 */
	private async pressSetting(chat: Chat, msg: TgMessage, key: string, value?: string): Promise<string> {
		const now = this.clock();
		const s = t(chat.lang);
		const f = fmtOf(chat);
		const back = [cb(s.b.settings, "st|back")];
		switch (key) {
			case "lang":
				chat.lang = chat.lang === "fa" ? "en" : "fa";
				await updateChat(this.db, chat.id, { lang: chat.lang }, now);
				break;
			case "h12":
				chat.h12 = chat.h12 ? 0 : 1;
				chat.h12_set = 1;
				await updateChat(this.db, chat.id, { h12: chat.h12, h12_set: 1 }, now);
				break;
			case "order":
				chat.date_order = chat.date_order === "dmy" ? "mdy" : "dmy";
				await updateChat(this.db, chat.id, { date_order: chat.date_order }, now);
				break;
			case "tz":
				await this.askZone(chat, msg.message_id);
				return "";
			case "dt": {
				const m = Number(value);
				if (value !== undefined && Number.isInteger(m) && m >= 0 && m < 1440) {
					chat.default_time = m;
					await updateChat(this.db, chat.id, { default_time: m }, now);
					break;
				}
				const opts = DEFAULT_TIMES.map((x) => cb(`${x === chat.default_time ? "✅ " : ""}${fmtClock(x, f)}`, `st|dt|${x}`));
				await this.edit(chat.id, msg.message_id, s.dtTitle, { inline_keyboard: [opts.slice(0, 3), opts.slice(3), [cb(s.b.typeOther, "st|dtx")], back] });
				return "";
			}
			case "dtx": {
				const sent = await this.send(chat.id, s.askDefault);
				await setPending(this.db, chat.id, { k: "dt", at: now, ...(sent ? { q: sent.message_id } : {}) }, now);
				return "";
			}
			case "snz": {
				const i = Number(value);
				if (value !== undefined && SNOOZE_SETS[i]) {
					chat.snooze = SNOOZE_SETS[i]!;
					await updateChat(this.db, chat.id, { snooze: chat.snooze }, now);
					break;
				}
				const opts = SNOOZE_SETS.map((set, j) => {
					const label = snoozeMinutes({ snooze: set }).map((m) => s.dur(m)).join(" ");
					return [cb(`${set === chat.snooze ? "✅ " : ""}${label}`, `st|snz|${j}`)];
				});
				await this.edit(chat.id, msg.message_id, s.snzTitle, { inline_keyboard: [...opts, [cb(s.b.typeOther, "st|snzx")], back] });
				return "";
			}
			case "snzx": {
				const sent = await this.send(chat.id, s.askSnoozeSet);
				await setPending(this.db, chat.id, { k: "snz", at: now, ...(sent ? { q: sent.message_id } : {}) }, now);
				return "";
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
			const x = /^(?:sz|sa|so|dn|sk|fp|fr|o|ct|rn|dl|rs|ps|rm|al|ah)\|(\d+)/.exec(b.callback_data ?? "");
			if (x) return Number(x[1]);
		}
	}
	return null;
}

/** The draft a "when?" question is about: its bold title, and the message it answers. */
export function draftIn(m: TgMessage): { title: string; src: number | null } | null {
	const isQuestion = m.reply_markup?.inline_keyboard.some((row) => row.some((b) => /^w[tax]?\|/.test(b.callback_data ?? "")));
	const bold = m.entities?.find((e) => e.type === "bold");
	if (!isQuestion || !bold || !m.text) return null;
	const title = m.text.slice(bold.offset, bold.offset + bold.length).trim();
	return title ? { title, src: m.reply_to_message?.message_id ?? null } : null;
}

/** The fired message's text without notes added by earlier presses. */
function stripNotes(m: TgMessage): string {
	const text = m.text ?? "";
	// Telegram gives plain text back: rebuild the bold first line.
	const lines = text.split("\n");
	const cut = lines.findIndex((l) => /^(💤|✅|⏩|⏸|▶️)/u.test(l));
	const keep = (cut === -1 ? lines : lines.slice(0, cut)).join("\n").trimEnd();
	const [first, ...rest] = keep.split("\n");
	const m1 = /^(🔔|🔁) (.*)$/u.exec(first ?? "");
	const head = m1 ? `${m1[1]} <b>${escapeHtml(m1[2]!)}</b>` : escapeHtml(first ?? "");
	return [head, ...rest.map(escapeHtml)].join("\n");
}
