import { WorkerEntrypoint } from "cloudflare:workers";
import { Bot } from "./bot.ts";
import { chunk, type Claimed, claim, dueRows, lock, PER_JOB, sendClaimed, unlock, WINDOW } from "./deliver.ts";
import { parse } from "./parse.ts";
import { type TgUpdate, telegramApi } from "./telegram.ts";

// Compile the parser's patterns (for Latin and for Persian text) and load the
// time zone data now, at startup, instead of inside the first request's CPU budget.
for (const text of ["call mom tomorrow at 5pm every day", "فردا ساعت ۵ عصر هر روز"]) parse(text, { now: Date.now(), zone: "Asia/Tehran" });

export interface Env {
	DB: D1Database;
	BOT_TOKEN: string;
	WEBHOOK_SECRET: string;
	BOT_USERNAME: string;
	DEFAULT_TZ: string;
}

const COMMANDS = {
	en: [
		{ command: "list", description: "Your reminders" },
		{ command: "remind", description: "New reminder (for groups)" },
		{ command: "formats", description: "What times and dates I understand" },
		{ command: "timezone", description: "Change your time zone" },
		{ command: "settings", description: "Language, clock and defaults" },
		{ command: "cancel", description: "Stop what I'm asking" },
		{ command: "help", description: "How to use me" },
	],
	fa: [
		{ command: "list", description: "یادآوری‌ها" },
		{ command: "remind", description: "یادآوری جدید (برای گروه‌ها)" },
		{ command: "formats", description: "چه زمان‌ها و تاریخ‌هایی رو می‌فهمم" },
		{ command: "timezone", description: "منطقهٔ زمانی" },
		{ command: "settings", description: "زبان، ساعت و پیش‌فرض‌ها" },
		{ command: "cancel", description: "لغو سؤالی که پرسیدم" },
		{ command: "help", description: "راهنما" },
	],
};

function safeEqual(a: string, b: string): boolean {
	if (a.length !== b.length) return false;
	let diff = 0;
	for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
	return diff === 0;
}

/**
 * Sends one share of a busy minute. Called through ctx.exports, so each call
 * is its own invocation with its own subrequest budget.
 */
export class Jobs extends WorkerEntrypoint<Env> {
	async deliver(items: Claimed[]): Promise<{ sent: number; failed: number }> {
		return sendClaimed(this.env.DB, telegramApi(this.env.BOT_TOKEN), items);
	}
}

interface JobsService {
	deliver(items: Claimed[]): Promise<{ sent: number; failed: number }>;
}

/** One minute's run: claim what is due before the next run and send it. */
export async function tick(env: Env, ctx: ExecutionContext | null, now = Date.now()) {
	if (!(await lock(env.DB, now))) return { skipped: true };
	try {
		const rows = await dueRows(env.DB, now + WINDOW);
		const claimed = await claim(env.DB, rows, now);
		const [mine = [], ...rest] = chunk(claimed, PER_JOB);
		const jobs = (ctx as unknown as { exports?: { Jobs?: JobsService } } | null)?.exports?.Jobs;
		const results = await Promise.allSettled([
			sendClaimed(env.DB, telegramApi(env.BOT_TOKEN), mine),
			...rest.map((part) => (jobs ? jobs.deliver(part) : sendClaimed(env.DB, telegramApi(env.BOT_TOKEN), part))),
		]);
		let sent = 0;
		let failed = 0;
		for (const r of results) {
			if (r.status === "fulfilled") {
				sent += r.value.sent;
				failed += r.value.failed;
			} else console.error("delivery job failed", r.reason);
		}
		return { due: rows.length, claimed: claimed.length, sent, failed };
	} finally {
		await unlock(env.DB);
	}
}

export default {
	async fetch(request, env, ctx): Promise<Response> {
		const url = new URL(request.url);

		if (request.method === "POST" && url.pathname === "/webhook") {
			const secret = request.headers.get("x-telegram-bot-api-secret-token") ?? "";
			if (!safeEqual(secret, env.WEBHOOK_SECRET)) return new Response("forbidden", { status: 403 });
			let update: TgUpdate;
			try {
				update = (await request.json()) as TgUpdate;
			} catch {
				return new Response("ok");
			}
			try {
				const bot = new Bot(env.DB, telegramApi(env.BOT_TOKEN), { username: env.BOT_USERNAME, defaultZone: env.DEFAULT_TZ });
				await bot.handle(update);
			} catch (err) {
				// Answer 200 anyway, or Telegram keeps redelivering a broken update.
				console.error("update failed", update.update_id, err);
			}
			return new Response("ok");
		}

		// Points the bot's webhook here and registers its commands. Same secret as the webhook.
		if (request.method === "POST" && url.pathname === "/setup") {
			if (!safeEqual(request.headers.get("x-setup-key") ?? "", env.WEBHOOK_SECRET)) return new Response("forbidden", { status: 403 });
			const api = telegramApi(env.BOT_TOKEN);
			const result = {
				webhook: await api.call("setWebhook", {
					url: `${url.origin}/webhook`,
					secret_token: env.WEBHOOK_SECRET,
					allowed_updates: ["message", "edited_message", "callback_query", "my_chat_member"],
					drop_pending_updates: true,
				}),
				commands: await api.call("setMyCommands", { commands: COMMANDS.en }),
				commandsFa: await api.call("setMyCommands", { commands: COMMANDS.fa, language_code: "fa" }),
				info: await api.call("getWebhookInfo", {}),
			};
			return Response.json(result);
		}

		// Runs delivery once, now, for testing. Same secret as the webhook.
		if (request.method === "POST" && url.pathname === "/tick") {
			if (!safeEqual(request.headers.get("x-setup-key") ?? "", env.WEBHOOK_SECRET)) return new Response("forbidden", { status: 403 });
			return Response.json(await tick(env, ctx));
		}

		if (url.pathname === "/") return new Response("tg reminder bot is running\n");
		return new Response("not found", { status: 404 });
	},

	async scheduled(_controller, env, ctx) {
		ctx.waitUntil(
			tick(env, ctx).then(
				(r) => {
					if ("sent" in r && (r.sent || r.failed)) console.log(`tick: ${JSON.stringify(r)}`);
				},
				(e) => console.error("tick failed", e),
			),
		);
	},
} satisfies ExportedHandler<Env>;
