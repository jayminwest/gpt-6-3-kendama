import { createHash, randomBytes } from "node:crypto";
import { askAstra } from "../astra.ts";
import { AppError } from "../errors.ts";

const random = () => randomBytes(32).toString("base64url");
/** One private workspace per proxy identity. PKCE verifier and issued key stay in RAM. */
export class Access {
	private pending?: { state: string; verifier: string; until: number };
	private key?: string;
	constructor(
		private origin: string,
		private exchange: typeof fetch = fetch,
		private defaultKey?: string,
	) {}
	connect(sponsor = false) {
		const state = random();
		const verifier = random();
		this.pending = { state, verifier, until: Date.now() + 600000 };
		const params = new URLSearchParams({
			callback_url: `${this.origin}/${sponsor ? "sponsored" : "callback"}`,
			state,
			code_challenge: createHash("sha256").update(verifier).digest("base64url"),
			code_challenge_method: "S256",
			key_label: sponsor ? "Film Room guest pass" : "Kendama Film Room",
			limit: "2.00",
			expiration: "30-days",
		});
		return `https://openrouter.ai/auth?${params}`;
	}
	async authorize(query: URLSearchParams) {
		const flow = this.pending;
		const code = query.get("code");
		if (!flow || !code || flow.until < Date.now() || query.get("state") !== flow.state)
			throw new AppError("invalid", "Connection expired. Return to the film room and try again.");
		this.pending = undefined;
		const response = await this.exchange("https://openrouter.ai/api/v1/auth/keys", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ code, code_verifier: flow.verifier, code_challenge_method: "S256" }),
			redirect: "error",
			signal: AbortSignal.timeout(20000),
		});
		const result = (await response.json()) as { key?: unknown };
		if (!response.ok || typeof result.key !== "string" || !result.key)
			throw new AppError("invalid", "OpenRouter authorization failed.");
		this.key = result.key;
	}
	disconnect() {
		this.key = undefined;
		this.pending = undefined;
	}
	get ask(): typeof askAstra | undefined {
		const key = this.key ?? this.defaultKey;
		if (!key) return undefined;
		return (prompt, images) => askAstra(prompt, images, undefined, key);
	}
}
