/// <reference types="node" />
// A D1 stand-in on Node's SQLite with the real migrations, and a fake Telegram.

import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { TgApi } from "../src/telegram.ts";
import { TelegramError } from "../src/telegram.ts";

const dir = `${import.meta.dirname}/../migrations/`;
type Param = string | number | null;

class Statement {
	constructor(
		private readonly sqlite: DatabaseSync,
		private readonly sql: string,
		private readonly params: Param[] = [],
	) {}

	bind(...params: Param[]) {
		for (const p of params) if (p === undefined || typeof p === "boolean") throw new Error(`D1 can't bind ${p}: ${this.sql}`);
		return new Statement(this.sqlite, this.sql, params);
	}

	exec() {
		const stmt = this.sqlite.prepare(this.sql);
		if (stmt.columns().length) {
			const results = stmt.all(...this.params);
			const changes = Number((this.sqlite.prepare("SELECT changes() AS n").get() as { n: number }).n);
			return { results, success: true, meta: { changes } };
		}
		return { results: [], success: true, meta: { changes: Number(stmt.run(...this.params).changes) } };
	}
	async all() {
		return this.exec();
	}
	async run() {
		return this.exec();
	}
	async first(col?: string) {
		const row = (this.exec().results[0] ?? null) as Record<string, unknown> | null;
		return col && row ? row[col] : row;
	}
}

export function openDb() {
	const sqlite = new DatabaseSync(":memory:");
	for (const f of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) sqlite.exec(readFileSync(dir + f, "utf8"));
	const d1 = {
		prepare: (sql: string) => new Statement(sqlite, sql),
		batch: async (stmts: Statement[]) => {
			sqlite.exec("BEGIN");
			try {
				const out = stmts.map((s) => s.exec());
				sqlite.exec("COMMIT");
				return out;
			} catch (e) {
				sqlite.exec("ROLLBACK");
				throw e;
			}
		},
	} as unknown as D1Database;
	return { sqlite, d1 };
}

export interface Call {
	method: string;
	params: Record<string, any>;
	/** The message_id a sendMessage got. */
	id?: number;
}

/** A Telegram that records calls, numbers messages, and can be told to fail. */
export function fakeTelegram() {
	const calls: Call[] = [];
	let nextId = 1000;
	const fail = new Map<number, TelegramError>();
	const api: TgApi = {
		async call<T>(method: string, params: Record<string, unknown>): Promise<T> {
			const call: Call = { method, params: params as Record<string, any> };
			calls.push(call);
			const chat = Number(params.chat_id);
			if (method === "sendMessage" && fail.has(chat)) throw fail.get(chat)!;
			if (method === "sendMessage") {
				call.id = ++nextId;
				return { message_id: call.id, chat: { id: chat, type: "private" }, date: 0, text: params.text } as T;
			}
			return true as T;
		},
	};
	return {
		api,
		calls,
		fail,
		sent: (chat?: number) => calls.filter((c) => c.method === "sendMessage" && (chat === undefined || c.params.chat_id === chat)),
		last: () => calls.filter((c) => c.method === "sendMessage" || c.method === "editMessageText").at(-1)!,
		clear: () => calls.splice(0),
	};
}
