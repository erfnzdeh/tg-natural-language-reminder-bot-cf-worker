import { bindings, defineConfig, triggers } from "cf/config";

export default defineConfig({
	worker: {
		name: "tg-reminder-bot",
		compatibilityDate: "2026-12-01",
		entrypoint: "src/index.ts",
		observability: { enabled: true },
		// Once a minute: send what is due in the coming minute, each at its second.
		triggers: [triggers.scheduled({ schedule: "* * * * *" })],
		env: {
			// Create it with `npx cf d1 create --name tg-reminder-bot` and put its id here.
			DB: bindings.d1({ name: "tg-reminder-bot", id: "1d10ab6a-3e0b-4418-aafe-0c4cc42a526a" }),
			BOT_TOKEN: bindings.secret(),
			WEBHOOK_SECRET: bindings.secret(),
			// The bot's username, without the @ (for commands in groups).
			BOT_USERNAME: bindings.text("outofmilkbot"),
			// Time zone for people whose Telegram language gives no hint.
			DEFAULT_TZ: bindings.text("Asia/Tehran"),
		},
	},
});
