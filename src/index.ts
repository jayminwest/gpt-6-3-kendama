import { createHash } from "node:crypto";
import {
	createReadStream,
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";
import { askAstra } from "./astra.ts";
import { AppError } from "./errors.ts";
import { render } from "./film.ts";
import { type Clip, inspect, sample } from "./media.ts";
import { MAX_TOKENS, MODEL, parsePlan, prompt } from "./plan.ts";

export { AppError, ERROR_CODES, type ErrorCode } from "./errors.ts";
export { type Plan, parsePlan } from "./plan.ts";
export const VERSION = "0.0.0";

const settings = z.object({
	start: z.number().nonnegative().default(0),
	duration: z.number().positive().optional(),
	frames: z.number().int().min(1).max(96).default(32),
	focus: z.string().trim().max(240).default(""),
	out: z.string().min(1).optional(),
	preview: z.boolean().default(false),
	offline: z.boolean().default(false),
	analysisOnly: z.boolean().default(false),
});
export type Options = z.input<typeof settings>;

async function location(clip: Clip, request: string, root: string) {
	const hash = createHash("sha256");
	for await (const chunk of createReadStream(clip.file)) hash.update(chunk);
	hash.update(JSON.stringify(["sheets-v1", MODEL, clip.start, clip.duration, clip.count, request]));
	return resolve(root, hash.digest("hex").slice(0, 24));
}

function save(path: string, data: string | Buffer) {
	writeFileSync(`${path}.tmp`, data, { mode: 0o600 });
	renameSync(`${path}.tmp`, path);
}

function acquire(dir: string) {
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const lock = join(dir, ".busy");
	try {
		mkdirSync(lock);
	} catch {
		throw new AppError(
			"conflict",
			`Job in use: ${dir}`,
			"Wait for the other run. Remove .busy only after confirming it stopped.",
		);
	}
	return lock;
}

/** Submit exactly the saved preview. Retain even truncated output before validation. */
export async function analyzePreview(dir: string, sheets: string[], ask: typeof askAstra) {
	const plan = join(dir, "plan.json");
	if (existsSync(plan)) throw new AppError("conflict", "Plan already saved");
	const reply = await ask(
		readFileSync(join(dir, "request.txt"), "utf8"),
		sheets.map((file) => readFileSync(file)),
	);
	save(plan, reply.text);
	save(join(dir, "usage.json"), JSON.stringify({ stop: reply.stop, ...reply.usage }, null, 2));
	return reply.usage;
}

async function obtain(
	dir: string,
	request: string,
	clip: Clip,
	mode: z.output<typeof settings>,
	ask: typeof askAstra,
) {
	const plan = join(dir, "plan.json");
	const cached = existsSync(plan);
	const sheets = Array.from({ length: Math.ceil(clip.count / 16) }, (_, i) =>
		join(dir, `sheet-${i + 1}.jpg`),
	);
	const job = {
		dir,
		plan,
		model: `openrouter/${MODEL}`,
		start: clip.start,
		duration: clip.duration,
		frames: clip.count,
		sheets,
		maxTokens: MAX_TOKENS,
	};
	if (!mode.preview && !cached && mode.offline)
		throw new AppError(
			"not_found",
			`No plan at ${plan}`,
			"Use the same clip, time range, focus, frame budget and output root as before.",
		);
	if (mode.preview || !cached) {
		const images = await sample(clip);
		for (const [i, file] of sheets.entries()) save(file, images[i] ?? Buffer.alloc(0));
		save(join(dir, "request.txt"), request);
		save(
			join(dir, "job.json"),
			JSON.stringify(
				{
					...job,
					dir: undefined,
					plan: "plan.json",
					sheets: sheets.map((_, i) => `sheet-${i + 1}.jpg`),
				},
				null,
				2,
			),
		);
		if (!mode.preview) {
			const usage = await analyzePreview(dir, sheets, ask);
			return { ...job, source: "astra", usage };
		}
	}
	return { ...job, source: mode.preview ? "preview" : "local", usage: null };
}

export async function coach(file: string, options: Options = {}, ask = askAstra) {
	const parsed = settings.safeParse(options);
	if (!parsed.success)
		throw new AppError(
			"invalid",
			parsed.error.message,
			"Check the time range, frame budget (1–96) and focus (≤240 characters).",
		);
	const mode = parsed.data;
	const clip = inspect(file, mode.start, mode.duration, mode.frames);
	const request = prompt(clip.duration, mode.focus);
	const dir = await location(clip, request, mode.out ?? `${clip.file}.kendama`);
	const lock = acquire(dir);
	try {
		const job = await obtain(dir, request, clip, mode, ask);
		if (mode.preview) return { ...job, film: null, card: null };
		const plan = parsePlan(readFileSync(job.plan, "utf8"), clip.duration);
		if (mode.analysisOnly) return { ...job, film: null, card: null };
		render(clip, plan, dir);
		return { ...job, film: join(dir, "film.mp4"), card: join(dir, "drills.png") };
	} finally {
		rmSync(lock, { recursive: true, force: true });
	}
}
