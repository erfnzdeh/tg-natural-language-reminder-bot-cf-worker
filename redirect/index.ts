// Answers every private message with a pointer to the real bot. The reply goes back in the
// webhook response itself, so a message costs no subrequest at all.

interface Env {
	BOT_TOKEN: string;
	WEBHOOK_SECRET: string;
	TARGET: string;
}

interface Update {
	message?: { chat: { id: number; type: string }; from?: { language_code?: string } };
}

const TEXT = {
	en: (t: string) => ({
		text: `Please use @${t} instead. That's where your reminders live.`,
		button: `Open @${t}`,
		description: `This is a spare name. The reminder bot is @${t}.`,
	}),
	fa: (t: string) => ({
		text: `لطفاً از @${t} استفاده کن. یادآوری‌هات اونجان.`,
		button: `باز کردن @${t}`,
		description: `این یک نام یدک است. ربات یادآوری @${t} است.`,
	}),
};

function same(a: string, b: string): boolean {
	if (a.length !== b.length) return false;
	let diff = 0;
	for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
	return diff === 0;
}

async function call(env: Env, method: string, body: object): Promise<unknown> {
	const res = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});
	return ((await res.json()) as { ok: boolean }).ok;
}

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		const url = new URL(request.url);

		if (request.method === "POST" && url.pathname === "/webhook") {
			if (!same(request.headers.get("x-telegram-bot-api-secret-token") ?? "", env.WEBHOOK_SECRET)) {
				return new Response("forbidden", { status: 403 });
			}
			const update = (await request.json().catch(() => ({}))) as Update;
			const msg = update.message;
			if (!msg || msg.chat.type !== "private") return new Response("ok");
			const s = (msg.from?.language_code?.startsWith("fa") ? TEXT.fa : TEXT.en)(env.TARGET);
			return Response.json({
				method: "sendMessage",
				chat_id: msg.chat.id,
				text: s.text,
				reply_markup: { inline_keyboard: [[{ text: s.button, url: `https://t.me/${env.TARGET}` }]] },
			});
		}

		// Points the bot here and sets its profile text. Same secret as the webhook.
		if (request.method === "POST" && url.pathname === "/setup") {
			if (!same(request.headers.get("x-setup-key") ?? "", env.WEBHOOK_SECRET)) return new Response("forbidden", { status: 403 });
			const en = TEXT.en(env.TARGET);
			const fa = TEXT.fa(env.TARGET);
			return Response.json({
				webhook: await call(env, "setWebhook", {
					url: `${url.origin}/webhook`,
					secret_token: env.WEBHOOK_SECRET,
					allowed_updates: ["message"],
					drop_pending_updates: true,
				}),
				commands: await call(env, "deleteMyCommands", {}),
				description: await call(env, "setMyDescription", { description: en.description }),
				short: await call(env, "setMyShortDescription", { short_description: en.description }),
				descriptionFa: await call(env, "setMyDescription", { description: fa.description, language_code: "fa" }),
				shortFa: await call(env, "setMyShortDescription", { short_description: fa.description, language_code: "fa" }),
			});
		}

		if (url.pathname === "/") return new Response(`redirects to @${env.TARGET}\n`);
		return new Response("not found", { status: 404 });
	},
};
