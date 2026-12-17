// Minimal Telegram Bot API client and the update types the bot reads.

export interface TgUser {
	id: number;
	is_bot?: boolean;
	first_name?: string;
	username?: string;
	language_code?: string;
}

export interface TgChat {
	id: number;
	type: "private" | "group" | "supergroup" | "channel";
	title?: string;
}

export interface TgButton {
	text: string;
	callback_data?: string;
	url?: string;
}

export interface TgMarkup {
	inline_keyboard: TgButton[][];
}

export interface TgMessage {
	message_id: number;
	chat: TgChat;
	from?: TgUser;
	date: number;
	text?: string;
	/** Formatting of `text`, in UTF-16 offsets (the same units as JavaScript strings). */
	entities?: { type: string; offset: number; length: number }[];
	caption?: string;
	reply_to_message?: TgMessage;
	reply_markup?: TgMarkup;
	forward_origin?: unknown;
}

export interface TgCallback {
	id: string;
	from: TgUser;
	message?: TgMessage;
	data?: string;
}

export interface TgUpdate {
	update_id: number;
	message?: TgMessage;
	edited_message?: TgMessage;
	callback_query?: TgCallback;
	my_chat_member?: { chat: TgChat; new_chat_member: { status: string } };
}

export class TelegramError extends Error {
	constructor(
		readonly method: string,
		readonly code: number,
		readonly description: string,
		readonly retryAfter?: number,
	) {
		super(`${method} failed (${code}): ${description}`);
	}

	/** The bot can't write to that chat any more: blocked, kicked, or the chat is gone. */
	get unreachable(): boolean {
		if (this.code === 403) return true;
		return this.code === 400 && /chat not found|user is deactivated|bot was kicked|have no rights|CHAT_WRITE_FORBIDDEN|PEER_ID_INVALID/i.test(this.description);
	}
}

/** The subset of the Bot API the bot calls. Tests pass a fake. */
export interface TgApi {
	call<T = unknown>(method: string, params: Record<string, unknown>): Promise<T>;
}

export function telegramApi(token: string, fetcher: typeof fetch = fetch): TgApi {
	return {
		async call<T>(method: string, params: Record<string, unknown>): Promise<T> {
			const res = await fetcher(`https://api.telegram.org/bot${token}/${method}`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(params),
			});
			const data = (await res.json()) as {
				ok: boolean;
				result?: T;
				error_code?: number;
				description?: string;
				parameters?: { retry_after?: number };
			};
			if (!data.ok) throw new TelegramError(method, data.error_code ?? res.status, data.description ?? "", data.parameters?.retry_after);
			return data.result as T;
		},
	};
}

export function escapeHtml(s: string): string {
	return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
