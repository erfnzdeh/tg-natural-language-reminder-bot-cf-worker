import { beforeEach, describe, expect, it } from "vitest";
import { Bot } from "../src/bot.ts";
import { claim, dueRows, sendClaimed, WINDOW } from "../src/deliver.ts";
import { t } from "../src/i18n.ts";
import { TelegramError, type TgMessage, type TgUpdate } from "../src/telegram.ts";
import { type Call, fakeTelegram, openDb } from "./d1.ts";

const fa = t("fa");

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

/** A message the bot sent, as Telegram hands it back: plain text, with its formatting as entities. */
function seen(call: Call, extra: Partial<TgMessage> = {}): TgMessage {
	let text = "";
	const entities: { type: string; offset: number; length: number }[] = [];
	const open: { type: string; offset: number }[] = [];
	const kinds: Record<string, string> = { b: "bold", i: "italic", s: "strikethrough" };
	const chars: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"' };
	for (const m of String(call.params.text).matchAll(/<(\/?)([bis])>|&(amp|lt|gt|quot);|([^<&]+|[<&])/g)) {
		if (m[2] && !m[1]) open.push({ type: kinds[m[2]]!, offset: text.length });
		else if (m[2]) {
			const o = open.pop()!;
			entities.push({ ...o, length: text.length - o.offset });
		} else if (m[3]) text += chars[m[3]];
		else text += m[4];
	}
	const chat = { id: USER, type: "private" as const };
	const reply = call.params.reply_parameters?.message_id;
	return {
		message_id: call.id!,
		chat,
		from: { id: 1, is_bot: true, first_name: "Bot", username: "TestRemindBot" },
		date: 0,
		text,
		entities,
		reply_markup: call.params.reply_markup,
		...(reply ? { reply_to_message: { message_id: reply, chat, date: 0 } } : {}),
		...extra,
	};
}

/** The callback data of a message's buttons, in order. */
function buttons(call: Call): string[] {
	return (call.params.reply_markup?.inline_keyboard ?? []).flat().map((b: { callback_data: string }) => b.callback_data);
}

function edits(id?: number) {
	return tg.calls.filter((c) => c.method === "editMessageText" && (id === undefined || c.params.message_id === id));
}

function chatRow() {
	return sqlite.prepare("SELECT * FROM chats").get() as any;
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

	it("offers the same time tomorrow for a time in the past", async () => {
		await say("gym today at 1am");
		expect(reminders()).toHaveLength(0);
		const q = tg.sent(USER).at(-1)!;
		const again = buttons(q)[0]!;
		expect(again).toMatch(/^wa\|/);
		await press(again, seen(q));
		const [r] = reminders();
		expect(r.text).toBe("gym");
		// 01:00 Thursday in Tehran.
		expect(new Date(r.next_at).toISOString()).toBe("2026-12-16T21:30:00.000Z");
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
		expect(tg.sent(USER).filter((c) => buttons(c).includes("dn|1"))).toHaveLength(1);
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

describe("answering questions", () => {
	it("makes a reminder typed while it was asking for a zone, and keeps the zone", async () => {
		await say("/timezone");
		await say("call John in 20 minutes");
		const [r] = reminders();
		expect(r?.text).toBe("call John");
		expect(tg.sent(USER).at(-1)!.params.text).toContain(fa.tzKept("Tehran"));
		expect(chatRow().zone).toBe("Asia/Tehran");
	});

	it("asks once more after an answer it can't read, then lets the next message through", async () => {
		await say("/timezone");
		await say("hmm");
		expect(tg.sent(USER).at(-1)!.params.text).toBe(fa.tzUnknown);
		await say("buy milk");
		expect(tg.sent(USER).at(-1)!.params.text).toContain(fa.askWhen("buy milk"));
	});

	it("keeps a repeat when only its time changes", async () => {
		await say("pills every day at 21");
		await press("ct|1");
		await say("9am");
		const [r] = reminders();
		expect(JSON.parse(r.rule)).toMatchObject({ unit: "day", every: 1, times: [540] });
		// 09:00 Thursday in Tehran.
		expect(new Date(r.next_at).toISOString()).toBe("2026-12-17T05:30:00.000Z");
	});

	it("asks whether a time with other words moves the reminder or makes a new one", async () => {
		await say("tea in 1 hour");
		await press("ct|1");
		await say("call mom at 5pm");
		expect(reminders()).toHaveLength(1);
		const q = tg.sent(USER).at(-1)!;
		const [move, add] = buttons(q);
		expect(move).toMatch(/^fk\|\w+\|m$/);
		await press(add!, seen(q));
		const rows = reminders();
		expect(rows.map((r) => r.text)).toEqual(["tea", "call mom"]);
		expect(rows[0].next_at).toBe(START + 3_600_000);
	});

	it("moves the reminder when that's the answer to the fork", async () => {
		await say("tea in 1 hour");
		await press("ct|1");
		await say("call mom at 5pm");
		const q = tg.sent(USER).at(-1)!;
		await press(buttons(q)[0]!, seen(q));
		const rows = reminders();
		expect(rows).toHaveLength(1);
		// 17:00 in Tehran.
		expect(new Date(rows[0].next_at).toISOString()).toBe("2026-12-16T13:30:00.000Z");
	});

	it("keeps a draft whose question another one replaced", async () => {
		const m = await say("buy milk");
		const q1 = tg.sent(USER).at(-1)!;
		await say("call the bank");
		await press(buttons(q1).find((b) => b.endsWith("|30"))!, seen(q1));
		const [r] = reminders();
		expect(r.text).toBe("buy milk");
		expect(r.next_at).toBe(START + 30 * 60_000);
		expect(r.source_msg).toBe(m.message_id);
	});

	it("takes a time sent in reply to an older question", async () => {
		await say("buy milk");
		const q1 = tg.sent(USER).at(-1)!;
		await say("call the bank");
		await say("6pm", { reply_to_message: seen(q1) });
		const rows = reminders();
		expect(rows.map((r) => r.text)).toEqual(["buy milk"]);
		// The bank question is still open.
		await say("7pm");
		expect(reminders().map((r) => r.text)).toEqual(["buy milk", "call the bank"]);
	});
});

describe("guesses", () => {
	it("offer the other reading of a day, and switch to it", async () => {
		await say("dentist next friday at 6pm");
		const conf = tg.sent(USER).at(-1)!;
		const [alt] = buttons(conf);
		expect(alt).toMatch(/^al\|1\|/);
		await press(alt!, seen(conf));
		// The coming Friday, 18:00 in Tehran.
		expect(new Date(reminders()[0].next_at).toISOString()).toBe("2026-12-18T14:30:00.000Z");
		expect(buttons(edits(conf.id).at(-1)!).some((b) => b.startsWith("al|"))).toBe(false);
	});

	it("offer the other half of the day for a repeat", async () => {
		await say("pills every day at 7");
		const conf = tg.sent(USER).at(-1)!;
		expect(buttons(conf)[0]).toBe("ah|1|1140");
		await press("ah|1|1140", seen(conf));
		expect(JSON.parse(reminders()[0].rule)).toMatchObject({ unit: "day", times: [1140] });
	});

	it("say when the time of day was the default", async () => {
		await say("dentist friday");
		expect(tg.sent(USER).at(-1)!.params.text).toContain(fa.usedDefault("۰۹:۰۰"));
	});

	it("read a new time for a repeat as the one closer to its own", async () => {
		await say("standup every day at 9:30");
		await press("ct|1");
		await say("8");
		expect(JSON.parse(reminders()[0].rule)).toMatchObject({ times: [480] });
	});
});

describe("keeping messages current", () => {
	it("retires the old confirmation when a newer message shows the reminder", async () => {
		await say("tea in 1 hour");
		const conf = tg.sent(USER).at(-1)!;
		await press("rn|1");
		await say("green tea");
		const [edit] = edits(conf.id);
		expect(edit!.params.text).toContain(fa.changedBelow);
		expect(edit!.params.reply_markup.inline_keyboard).toEqual([]);
		expect(reminders()[0].confirm_msg).toBe(tg.sent(USER).at(-1)!.id);
	});

	it("turns Undo into Delete once the reminder has gone off", async () => {
		await say("stretch every hour");
		const conf = tg.sent(USER).at(-1)!;
		expect(JSON.stringify(conf.params.reply_markup)).toContain(fa.b.undo);
		clock += 3_600_000;
		await run();
		const markup = JSON.stringify(edits(conf.id).at(-1)!.params.reply_markup);
		expect(markup).toContain(fa.b.delete);
		expect(markup).not.toContain(fa.b.undo);
	});

	it("takes the buttons off the fired message when the reminder is deleted", async () => {
		await say("stretch every hour");
		clock += 3_600_000;
		await run();
		const fired = tg.sent(USER).at(-1)!;
		await press("dl|1");
		expect(edits(fired.id).at(-1)!.params.reply_markup.inline_keyboard).toEqual([]);
	});
});

describe("fired reminders", () => {
	it("quote the original message, and a repeat offers Skip and Pause with snoozes that fit", async () => {
		const m = await say("stretch every hour");
		clock += 3_600_000;
		await run();
		const fired = tg.sent(USER).at(-1)!;
		expect(fired.params.reply_parameters.message_id).toBe(m.message_id);
		const bs = buttons(fired);
		expect(bs).toContain("sz|1|15");
		expect(bs).not.toContain("sz|1|60");
		expect(bs).toEqual(expect.arrayContaining(["sk|1", "fp|1", "dn|1"]));
	});

	it("skip the next time of a repeat", async () => {
		await say("pills every day at 21");
		const first = reminders()[0].next_at;
		clock = first;
		await run();
		await press("sk|1", { text: "🔔 pills" });
		expect(reminders()[0].next_at).toBe(first + 2 * 86_400_000);
	});

	it("pause and resume a repeat", async () => {
		await say("stretch every hour");
		clock += 3_600_000;
		await run();
		await press("fp|1", { text: "🔔 stretch" });
		expect(reminders()[0].status).toBe("paused");
		await press("fr|1", { text: "🔔 stretch" });
		expect(reminders()[0].status).toBe("active");
	});

	it("offer this evening when a one-off goes off in the day", async () => {
		await say("tea in 1 minute");
		clock += 60_000;
		await run();
		const evening = buttons(tg.sent(USER).at(-1)!).find((b) => b.startsWith("sa|"))!;
		await press(evening, { text: "🔔 tea" });
		// 19:00 in Tehran.
		expect(new Date(reminders()[0].snooze_at).toISOString()).toBe("2026-12-16T15:30:00.000Z");
	});
});

describe("views and settings", () => {
	it("say what Resume would do on a paused repeat, and offer it first", async () => {
		await say("pills every day at 21");
		await press("ps|1|0");
		const view = edits(900).at(-1)!;
		expect(view.params.text).toContain(fa.pausedLong);
		expect(buttons(view)[0]).toBe("rm|1|0");
		// The confirmation further up says so too.
		const conf = edits(reminders()[0].confirm_msg).at(-1)!;
		expect(conf.params.text).toContain(fa.pausedLong);
		expect(buttons(conf)[0]).toBe("rm|1|0");
	});

	it("group the list by day, with a named button for each reminder", async () => {
		await say("tea in 1 hour");
		await say("pills every day at 21");
		await say("dentist in 3 days");
		await say("/list");
		const list = tg.sent(USER).at(-1)!;
		expect(list.params.text).toContain(fa.lToday);
		expect(list.params.text).toContain(fa.lLater);
		expect(list.params.reply_markup.inline_keyboard[0][0].text).toContain("tea");
	});

	it("pick a default time from a menu, or take a typed one", async () => {
		await say("/settings");
		await press("st|dt");
		expect(buttons(edits().at(-1)!)).toContain("st|dt|600");
		await press("st|dt|600");
		expect(chatRow().default_time).toBe(600);
		await press("st|dtx");
		await say("7:15");
		expect(chatRow().default_time).toBe(435);
	});

	it("take typed snooze buttons", async () => {
		await say("/settings");
		await press("st|snzx");
		await say("10m 45m 2h");
		expect(chatRow().snooze).toBe("10,45,120");
	});

	it("ask about the guessed zone on /start, and not again", async () => {
		await say("/start");
		expect(buttons(tg.sent(USER).at(-1)!)).toEqual(["zy", "zc"]);
		await say("tea in 1 hour");
		expect(tg.sent(USER).at(-1)!.params.text).not.toContain("/timezone");
	});

	it("switch to a 12-hour clock for someone who writes 5pm", async () => {
		await say("call mom at 5pm", { from: from("en") });
		expect(tg.sent(USER).at(-1)!.params.text).toContain("5:00 PM");
		expect(chatRow()).toMatchObject({ h12: 1, h12_set: 1 });
	});
});
