import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { z } from "zod";
import type { askAstra } from "../astra.ts";
import { AppError, analyzePreview, type Plan, parsePlan } from "../index.ts";
import type { Selection, Work } from "./worker.ts";

export const limit = 256 * 1024 * 1024;
interface Study extends Selection {
	key: string;
	count: number;
}
interface Entry {
	id: string;
	name: string;
	created: number;
	duration: number;
	fps: number;
	study?: Study;
	error?: string;
}
const selection = z.object({
	start: z.number().min(0),
	duration: z.number().min(0.1).max(120),
	frames: z.number().int().min(1).max(96),
	focus: z.string().trim().max(240),
});
const action = z.discriminatedUnion("action", [
	z.object({ action: z.literal("preview"), selection }),
	z.object({ action: z.literal("analyze"), key: z.string() }),
	z.object({
		action: z.literal("render"),
		key: z.string(),
		text: z.string().max(24000).optional(),
	}),
]);
type Operation = z.infer<typeof action>;

function save(file: string, data: unknown) {
	writeFileSync(`${file}.tmp`, JSON.stringify(data, null, 2), { mode: 0o600 });
	renameSync(`${file}.tmp`, file);
}
function json(file: string) {
	return JSON.parse(readFileSync(file, "utf8"));
}
function sheets(dir: string, count: number) {
	return Array.from({ length: Math.ceil(count / 16) }, (_, i) => join(dir, `sheet-${i + 1}.jpg`));
}

/** CPU-heavy work stays out of the HTTP event loop, even during scrubbing. */
async function run(work: Work) {
	const proc = Bun.spawn([process.execPath, join(import.meta.dir, "worker.ts")], {
		stdin: new Blob([JSON.stringify(work)]),
		stdout: "pipe",
		stderr: "ignore",
		env: { PATH: process.env.PATH, HOME: process.env.HOME },
		timeout: 600000,
	});
	const result = await new Response(proc.stdout).text();
	if ((await proc.exited) !== 0)
		throw new AppError(
			"invalid",
			work.action === "prepare"
				? "Cannot decode this video. Choose a valid clip up to 2 minutes and 4K."
				: "Video processing failed. Check the trim and plan, then try again.",
		);
	return JSON.parse(result);
}

function details(dir: string, study: Study) {
	const folder = join(dir, "jobs", study.key);
	const planFile = join(folder, "plan.json");
	const raw = existsSync(planFile) ? readFileSync(planFile, "utf8") : null;
	let plan: Plan | null = null;
	if (raw) {
		try {
			plan = parsePlan(raw, study.duration);
		} catch {
			/* Preserve invalid replies for offline editing. */
		}
	}
	const receipt = join(folder, "usage.json");
	const usage = existsSync(receipt) ? json(receipt) : null;
	return {
		study,
		raw,
		plan,
		usage,
		film: existsSync(join(folder, "film.mp4")),
		pages: Math.ceil(study.count / 16),
		request: readFileSync(join(folder, "request.txt"), "utf8"),
	};
}

export class Library {
	private running = new Map<string, string>();
	constructor(readonly root: string) {
		mkdirSync(root, { recursive: true, mode: 0o700 });
	}
	private folder(id: string) {
		if (!/^[a-f0-9]{32}$/.test(id) || !existsSync(join(this.root, id, "entry.json")))
			throw new AppError("not_found", "Session not found");
		return join(this.root, id);
	}
	private read(id: string): Entry {
		return json(join(this.folder(id), "entry.json"));
	}
	list() {
		return readdirSync(this.root)
			.filter((id) => existsSync(join(this.root, id, "entry.json")))
			.map((id) => ({ ...this.read(id), phase: this.running.get(id) }))
			.sort((a, b) => b.created - a.created);
	}
	view(id: string) {
		const e = this.read(id);
		return {
			...e,
			phase: this.running.get(id),
			result: e.study ? details(this.folder(id), e.study) : null,
		};
	}
	private write(e: Entry) {
		save(join(this.root, e.id, "entry.json"), e);
	}
	private schedule(e: Entry, phase: string, work: () => Promise<void>) {
		if (this.running.size)
			throw new AppError("conflict", "Another job is running. Try again when it finishes.");
		this.running.set(e.id, phase);
		e.error = undefined;
		this.write(e);
		void work()
			.catch((error) => {
				e.error =
					error instanceof AppError
						? error.message
						: "Processing stopped. Your saved work is still here.";
			})
			.finally(() => {
				this.running.delete(e.id);
				this.write(e);
			});
	}
	upload(name: string, data: Uint8Array) {
		const signature = Buffer.from(data.subarray(0, 12));
		if (
			data.length > limit ||
			!(
				signature.toString("ascii", 4, 8) === "ftyp" ||
				signature.toString("hex", 0, 4) === "1a45dfa3"
			)
		)
			throw new AppError("invalid", "Choose a MOV, MP4 or WebM under 256 MiB.");
		const id = createHash("sha256").update(data).digest("hex").slice(0, 32);
		const dir = join(this.root, id);
		if (existsSync(join(dir, "entry.json"))) return id;
		if (this.running.size)
			throw new AppError("conflict", "Finish the current job before uploading.");
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		writeFileSync(join(dir, "source"), data, { mode: 0o600 });
		const e: Entry = {
			id,
			name: basename(name).slice(0, 120),
			created: Date.now(),
			duration: 0,
			fps: 30,
		};
		this.schedule(e, "Preparing playback", async () => {
			Object.assign(e, await run({ dir, action: "prepare" }));
		});
		return id;
	}
	remove(id: string) {
		if (this.running.has(id)) throw new AppError("conflict", "Wait for the job to finish.");
		rmSync(this.folder(id), { recursive: true });
	}
	asset(id: string, name: string) {
		const dir = this.folder(id);
		const { study } = this.read(id);
		if (name === "clip.mp4" || name === "cover.jpg") return join(dir, name);
		if (!study || !/^(film\.mp4|drills\.png|plan\.json|sheet-[1-6]\.jpg)$/.test(name))
			throw new AppError("not_found", "No such export");
		return join(dir, "jobs", study.key, name);
	}
	submit(id: string, body: unknown, ask?: typeof askAstra) {
		const parsed = action.safeParse(body);
		if (!parsed.success)
			throw new AppError("invalid", "Check selection length, frame count and focus.");
		const op = parsed.data;
		const e = this.read(id);
		const dir = this.folder(id);
		if (!e.duration) throw new AppError("conflict", "Playback is not ready.");
		if (op.action === "preview") {
			if (op.selection.start + op.selection.duration > e.duration + 0.001)
				throw new AppError("invalid", "Selection exceeds recording.");
			return this.schedule(e, "Sampling frames", async () => {
				const result = await run({ dir, action: "preview", selection: op.selection });
				e.study = {
					...op.selection,
					count: result.frames,
					key: basename(result.dir),
					duration: result.duration,
				};
			});
		}
		if (!e.study || e.study.key !== op.key)
			throw new AppError("conflict", "Preview this selection again first.");
		this.finish(e, e.study, op, ask);
	}
	private finish(
		e: Entry,
		study: Study,
		op: Exclude<Operation, { action: "preview" }>,
		ask?: typeof askAstra,
	) {
		const dir = this.folder(e.id);
		const folder = join(dir, "jobs", study.key);
		const file = join(folder, "plan.json");
		if (op.action === "analyze" && (!ask || existsSync(file)))
			throw new AppError("conflict", "Connect OpenRouter or reuse the existing plan.");
		if (op.action === "render" && op.text !== undefined) parsePlan(op.text, study.duration);
		this.schedule(
			e,
			op.action === "analyze" ? "Analyzing with Astra" : "Rendering film",
			async () => {
				if (op.action === "analyze" && ask) {
					try {
						await analyzePreview(folder, sheets(folder, study.count), ask);
					} catch {
						throw new AppError(
							"invalid",
							"Astra did not return a plan. Check OpenRouter access and credits before retrying.",
						);
					}
				} else if (op.action === "render" && op.text !== undefined) {
					save(file, parsePlan(op.text, study.duration));
				}
				parsePlan(readFileSync(file, "utf8"), study.duration);
				this.running.set(e.id, "Rendering film");
				await run({ dir, action: "render", selection: study });
			},
		);
	}
}
export type Session = ReturnType<Library["view"]>;
export type Summary = ReturnType<Library["list"]>[number];
