import { bindings, defineConfig } from "cf/config";

// A second username that only points people to the real bot.
export default defineConfig({
	worker: {
		name: "outofmilk-redirect",
		compatibilityDate: "2026-12-01",
		entrypoint: "index.ts",
		observability: { enabled: true },
		env: {
			BOT_TOKEN: bindings.secret(),
			WEBHOOK_SECRET: bindings.secret(),
			// The bot to send people to, without the @.
			TARGET: bindings.text("outofmilkbot"),
		},
	},
});
