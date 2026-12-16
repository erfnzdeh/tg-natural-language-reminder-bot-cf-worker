import { beforeEach, describe, expect, it } from "vitest";
import { Bot } from "../src/bot.ts";
import { claim, dueRows, sendClaimed, WINDOW } from "../src/deliver.ts";
import { TelegramError, type TgMessage, type TgUpdate } from "../src/telegram.ts";
import { fakeTelegram, openDb } from "./d1.ts";

const USER = 42;
const GROUP = -100777;
const START = Date.parse("2026-12-16T06:30:00Z"); // Wed 10:00 in Tehran

let clock = START;
let db: D1Database;
let sqlite: ReturnType<typeof openDb>["sqlite"];
let tg: ReturnType<typeof fakeTelegram>;
let bot: Bot;
let msgId = 1;
let upd = 1;

function from(lang = "fa") {
	return { id: USER, is_bot: false, first_name: "P", language_code: lang };
}

function message(text: string, extra: Partial<TgMessage> = {}): TgMessage {
	return { message_id: msgId++, chat: { id: USER, type: "private" }, from: from(), date: Math.floor(clock / 1000), text, ...extra };
}

async function say(text: string, extra: Partial<TgMessage> = {}) {
	const m = message(text, extra);
	await bot.handle({ update_id: upd++, message: m });
	return m;
}

async function press(data: string, msg?: Partial<TgMessage>) {
	const m = { message_id: 900, chat: { id: USER, type: "private" as const }, date: 0, text: "", ...msg } as TgMessage;
	await bot.handle({ update_id: upd++, callback_query: { id: String(upd), from: from(), message: m, data } } as TgUpdate);
}

function reminders() {
	return sqlite.prepare("SELECT * FROM reminders ORDER BY id").all() as any[];
}

/** One delivery run at the current clock, without real waiting. */
async function run() {
	const rows = await dueRows(db, clock + WINDOW);
	const claimed = await claim(db, rows, clock);
	return sendClaimed(db, tg.api, claimed, () => clock, async (ms) => {
		clock += ms;
	});
}

beforeEach(() => {
	clock = START;
	({ d1: db, sqlite } = openDb());
	tg = fakeTelegram();
	bot = new Bot(db, tg.api, { username: "TestRemindBot", defaultZone: "UTC" }, () => clock);
});

describe("creating", () => {
	it("makes a reminder from one sentence and confirms it", async () => {
		await say("call John in 20 minutes");
		const [r] = reminders();
		expect(r.text).toBe("call John");
		expect(r.next_at).toBe(START + 20 * 60_000);
		const conf = tg.sent(USER).at(-1)!.params;
		expect(conf.text).toContain("call John");
		// A Persian-language user gets Tehran time and Persian replies.
		expect(conf.text).toContain("یادآوری ثبت شد");
		expect(conf.text).toContain("Tehran");
		expect(r.confirm_msg).not.toBeNull();
	});

	it("asks when, then takes the answer", async () => {
		await say("buy milk");
		expect(reminders()).toHaveLength(0);
		expect(tg.sent(USER).at(-1)!.params.text).toContain("buy milk");
		await say("6pm");
		const [r] = reminders();
		expect(r.text).toBe("buy milk");
		expect(new Date(r.next_at).toISOString()).toBe("2026-12-16T14:30:00.000Z");
	});

	it("takes a quick button under the question", async () => {
		await say("buy milk");
		const nonce = /w\|(\w+)\|/.exec(JSON.stringify(tg.sent(USER).at(-1)!.params.reply_markup))![1];
		await press(`w|${nonce}|30`);
		expect(reminders()[0].next_at).toBe(START + 30 * 60_000);
	});

	it("starts over when the answer is a whole new reminder", async () => {
		await say("buy milk");
		await say("call mom at 5pm");
		const rows = reminders();
		expect(rows).toHaveLength(1);
		expect(rows[0].text).toBe("call mom");
	});

	it("refuses a time in the past", async () => {
		await say("gym today at 1am");
		expect(reminders()).toHaveLength(0);
	});

	it("makes repeating reminders", async () => {
		await say("water the plants every Sunday at 1pm");
		const [r] = reminders();
		expect(JSON.parse(r.rule)).toMatchObject({ unit: "week", weekdays: [0], times: [780] });
	});
});

describe("delivering", () => {
	it("sends a reminder on time, with snooze buttons, and finishes a one-off", async () => {
		await say("tea in 90 seconds");
		tg.clear();
		clock += 30_000;
		const res = await run();
		expect(res.sent).toBe(1);
		const m = tg.sent(USER)[0]!;
		expect(m.params.text).toContain("tea");
		expect(JSON.stringify(m.params.reply_markup)).toContain("sz|1|15");
		expect(clock).toBe(START + 90_000);
		expect(reminders()[0].status).toBe("done");
		// Nothing goes out twice.
		expect((await run()).sent).toBe(0);
	});

	it("moves a repeat to its next time", async () => {
		await say("stretch every 10 minutes");
		clock += 10 * 60_000;
		await run();
		const [r] = reminders();
		expect(r.status).toBe("active");
		expect(r.next_at).toBe(START + 20 * 60_000);
		expect(r.sent_count).toBe(1);
	});

	it("skips times missed while down instead of sending a burst", async () => {
		await say("stretch every 10 minutes");
		clock += 65 * 60_000;
		await run();
		expect(tg.sent(USER).filter((c) => String(c.params.text).includes("stretch") && c.params.reply_markup?.inline_keyboard?.[0]?.[0]?.callback_data?.startsWith("sz"))).toHaveLength(1);
		expect(reminders()[0].next_at).toBeGreaterThan(clock);
	});

	it("snoozes, and a snoozed one-off comes back", async () => {
		await say("tea in 1 minute");
		clock += 60_000;
		await run();
		await press("sz|1|15", { text: "🔔 tea" });
		const [r] = reminders();
		expect(r.status).toBe("active");
		expect(r.snooze_at).toBe(clock + 15 * 60_000);
		tg.clear();
		clock += 15 * 60_000;
		expect((await run()).sent).toBe(1);
		expect(reminders()[0].status).toBe("done");
	});

	it("snoozing a repeat keeps its schedule", async () => {
		await say("pills every day at 21");
		const first = reminders()[0].next_at;
		clock = first;
		await run();
		await press("sz|1|60", { text: "🔁 pills" });
		const r = reminders()[0];
		expect(r.snooze_at).toBe(first + 3_600_000);
		expect(r.next_at).toBe(first + 86_400_000);
		expect(r.due_at).toBe(r.snooze_at);
	});

	it("snoozes to a typed time with Other time", async () => {
		await say("tea in 1 minute");
		clock += 60_000;
		await run();
		await press("so|1");
		await say("in 2 hours");
		expect(reminders()[0].snooze_at).toBe(clock + 2 * 3_600_000);
	});

	it("stops sending to a chat that blocked the bot, and resumes when it comes back", async () => {
		await say("tea in 1 minute");
		tg.fail.set(USER, new TelegramError("sendMessage", 403, "Forbidden: bot was blocked by the user"));
		clock += 60_000;
		await run();
		expect(reminders()[0].status).toBe("stalled");
		tg.fail.clear();
		await say("/start");
		expect(reminders()[0].status).toBe("active");
		expect((await run()).sent).toBe(1);
	});

	it("tries again next minute when Telegram fails", async () => {
		await say("tea in 1 minute");
		tg.fail.set(USER, new TelegramError("sendMessage", 500, "Internal"));
		clock += 60_000;
		expect((await run()).failed).toBe(1);
		tg.fail.clear();
		clock += 60_000;
		expect((await run()).sent).toBe(1);
	});
});

describe("changing", () => {
	it("updates the reminder when its message is edited", async () => {
		const m = await say("call John in 20 minutes");
		await bot.handle({ update_id: upd++, edited_message: { ...m, text: "call Jane tomorrow at 9" } });
		const [r] = reminders();
		expect(r.text).toBe("call Jane");
		expect(new Date(r.next_at).toISOString()).toBe("2026-12-17T05:30:00.000Z");
		expect(tg.calls.some((c) => c.method === "editMessageText" && c.params.message_id === r.confirm_msg)).toBe(true);
	});

	it("moves a reminder when you reply to it with a time", async () => {
		await say("tea in 1 minute");
		const conf = tg.sent(USER).at(-1)!;
		await say("in 3 hours", {
			reply_to_message: {
				message_id: 1001,
				chat: { id: USER, type: "private" },
				date: 0,
				from: { id: 1, is_bot: true, username: "TestRemindBot" },
				reply_markup: conf.params.reply_markup,
			},
		});
		expect(reminders()).toHaveLength(1);
		expect(reminders()[0].next_at).toBe(clock + 3 * 3_600_000);
	});

	it("deletes and restores", async () => {
		await say("tea in 1 hour");
		await press("dl|1");
		expect(reminders()[0].status).toBe("deleted");
		expect((await run()).sent).toBe(0);
		await press("rs|1");
		expect(reminders()[0].status).toBe("active");
	});

	it("renames", async () => {
		await say("tea in 1 hour");
		await press("rn|1");
		await say("green tea");
		expect(reminders()[0].text).toBe("green tea");
	});

	it("changes the time to a repeat", async () => {
		await say("tea in 1 hour");
		await press("ct|1");
		await say("every day at 8");
		expect(JSON.parse(reminders()[0].rule)).toMatchObject({ unit: "day", times: [480] });
	});

	it("pauses and resumes a repeat", async () => {
		await say("stretch every hour");
		await press("ps|1|0");
		expect(reminders()[0].status).toBe("paused");
		clock += 2 * 3_600_000;
		expect((await run()).sent).toBe(0);
		await press("rm|1|0");
		const r = reminders()[0];
		expect(r.status).toBe("active");
		expect(r.next_at).toBeGreaterThan(clock);
	});

	it("keeps repeat times on the wall clock when the zone changes", async () => {
		await say("pills every day at 21");
		await say("/timezone Berlin");
		const r = reminders()[0];
		const w = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Berlin", hour: "2-digit", minute: "2-digit" }).format(r.next_at);
		expect(w).toBe("21:00");
	});

	it("lists reminders", async () => {
		await say("tea in 1 hour");
		await say("pills every day at 21");
		await say("/list");
		const text = tg.sent(USER).at(-1)!.params.text as string;
		expect(text).toContain("tea");
		expect(text).toContain("pills");
	});
});

describe("time zones", () => {
	it("finds a zone from a city, an offset or the current time", async () => {
		const { findZone } = await import("../src/zones.ts");
		expect(findZone("berlin", START)).toBe("Europe/Berlin");
		expect(findZone("New York", START)).toBe("America/New_York");
		expect(findZone("تهران", START)).toBe("Asia/Tehran");
		expect(findZone("+03:30", START)).toBe("+03:30");
		expect(findZone("UTC-5", START)).toBe("-05:00");
		expect(findZone("Europe/Paris", START)).toBe("Europe/Paris");
		// It's 06:30 UTC; someone typing 10:00 is 3.5 hours ahead.
		expect(findZone("10:00", START)).toBe("Asia/Tehran");
		expect(findZone("nowhere land", START)).toBeNull();
	});
});

describe("groups", () => {
	it("ignores chatter and answers /remind", async () => {
		const chat = { id: GROUP, type: "supergroup" as const };
		await bot.handle({ update_id: upd++, message: { message_id: msgId++, chat, from: from("en"), date: 0, text: "lunch at 1pm" } });
		expect(reminders()).toHaveLength(0);
		await bot.handle({ update_id: upd++, message: { message_id: msgId++, chat, from: from("en"), date: 0, text: "/remind@TestRemindBot standup every weekday at 10" } });
		const [r] = reminders();
		expect(r.chat_id).toBe(GROUP);
		expect(r.text).toBe("standup");
	});
});
