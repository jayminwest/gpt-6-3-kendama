import { coach, type Options } from "../../index.ts";
import type { Register } from "../run.ts";

export const register: Register = (program, action) => {
	program
		.command("coach")
		.description("Analyze with Astra once on cache miss and render locally")
		.argument("<file>", "local video")
		.option("--preview", "write the contact sheets and prompt only; never call Astra")
		.option("--offline", "use an existing plan only; never call Astra")
		.option("--analysis-only", "stop after validating plan.json")
		.option("--frames <n>", "maximum sampled frames (1–96; default 32)", Number)
		.option("--start <seconds>", "trim start (default 0)", Number)
		.option("--duration <seconds>", "limit the selection, including full-speed playback", Number)
		.option("--focus <text>", "coaching priority (sent to Astra)")
		.option("--out <root>", "job root (default <file>.kendama)")
		.action(
			action("coach", async (file: string, options: Options) => {
				const job = await coach(file, options);
				const cost = job.usage?.cost;
				const note = cost
					? `${job.usage?.totalTokens} tokens · $${cost.total.toFixed(5)} ${cost.totalFromProvider ? "reported" : "estimated"}`
					: "no model call";
				const paths = options.preview
					? [...job.sheets, `${job.dir}/request.txt`]
					: [job.film, job.card, job.plan];
				return {
					data: job,
					human: [...paths.filter(Boolean), `${job.frames} frames · ${job.source} · ${note}`].join(
						"\n",
					),
				};
			}),
		);
};
