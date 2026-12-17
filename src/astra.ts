import { AppError } from "./errors.ts";
import { MAX_TOKENS, MODEL } from "./plan.ts";

/** No agent session: no history, extensions, tools, repository or system prompt. */
export async function askAstra(
	prompt: string,
	sheets: Buffer[],
	transport?: typeof fetch,
	key?: string,
) {
	const { ModelRuntime } = await import("@earendil-works/pi-coding-agent");
	const pi = await ModelRuntime.create({ modelsPath: null, refreshOnCreate: false });
	const model = pi.getModel("openrouter", MODEL);
	if (!model?.input.includes("image") || model.baseUrl !== "https://openrouter.ai/api/v1") {
		throw new AppError(
			"not_found",
			`Missing OpenRouter vision model ${MODEL}`,
			"Check the pinned Pi SDK.",
		);
	}
	const images = sheets.map((sheet) => ({
		type: "image" as const,
		mimeType: "image/jpeg",
		data: sheet.toString("base64"),
	}));
	const reply = await pi.completeSimple(
		model,
		{
			messages: [
				{
					role: "user",
					timestamp: Date.now(),
					content: [{ type: "text", text: prompt }, ...images],
				},
			],
		},
		{
			...(transport ? { fetch: transport, apiKey: "offline-fixture" } : { apiKey: key }),
			reasoning: "low",
			maxTokens: MAX_TOKENS,
			maxRetries: 0,
			timeoutMs: 120000,
			onPayload: (body) => ({ ...Object(body), response_format: { type: "json_object" } }),
		},
	);
	if (reply.stopReason === "error" || reply.stopReason === "aborted") {
		throw new AppError(
			"invalid",
			`Astra request failed: ${reply.errorMessage?.slice(0, 300) ?? reply.stopReason}`,
			"Check OpenRouter credits and Pi login or OPENROUTER_API_KEY. No automatic retry.",
		);
	}
	return {
		text: reply.content.map((part) => (part.type === "text" ? part.text : "")).join(""),
		usage: reply.usage,
		stop: reply.stopReason,
	};
}
