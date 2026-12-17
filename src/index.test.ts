import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pkg from "../package.json" with { type: "json" };
import { askAstra } from "./astra.ts";
import { run } from "./cli/run.ts";
import { coach, parsePlan, VERSION } from "./index.ts";
import { ffmpeg, inspect, metadata as probe } from "./media.ts";
import { MAX_TOKENS, MODEL, type Moment, prompt } from "./plan.ts";

const dir = mkdtempSync(join(tmpdir(), "kendama tests-"));
const file = join(dir, "two beats 's.mp4");
const moment: Moment = {
	name: "Tap #1; A=B",
	at: 0.1,
	compare: 0.85,
	observation: "Handle moves out.",
	cue: "Try a shorter reach.",
	drill: "Try 5 reps.",
	path: [
		[300, 240],
		[355, 260],
	],
	target: [300, 260],
};
const plan = { title: "Test line", line: "Tap to spike?", moments: [moment] };
const reply = JSON.stringify(plan);

beforeAll(() => {
	ffmpeg([
		"-f",
		"lavfi",
		"-i",
		"testsrc2=size=240x144:rate=24:duration=1",
		"-f",
		"lavfi",
		"-i",
		"sine=duration=1",
		"-c:v",
		"libx264",
		"-c:a",
		"aac",
		file,
	]);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("version matches package.json", () => expect(VERSION).toBe(pkg.version));

test("plan times, normalized overlays and copy limits are validated", () => {
	expect(parsePlan(`\u0060\u0060\u0060json\n${reply}\n\u0060\u0060\u0060`, 1)).toEqual(plan);
	for (const invalid of [
		{ at: 1 },
		{ compare: -1 },
		{ path: [] },
		{ target: [1001, 0] },
		{ cue: " " },
		{ observation: "X".repeat(156) },
	]) {
		const text = JSON.stringify({ ...plan, moments: [{ ...moment, ...invalid }] });
		expect(() => parsePlan(text, 1)).toThrow("Invalid coaching plan");
	}
	expect(prompt(1, "check setup")).toContain("check setup");
});

function simulate(text: string, inspectBody?: (body: string) => void) {
	const transport = async (_: unknown, init?: RequestInit) => {
		inspectBody?.(String(init?.body));
		const event = {
			choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: "stop" }],
			usage: { prompt_tokens: 14, completion_tokens: 2, total_tokens: 16 },
		};
		return new Response(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`, {
			headers: { "content-type": "text/event-stream" },
		});
	};
	return (p: string, images: Buffer[]) => askAstra(p, images, transport as typeof fetch);
}
const refuse = async () => {
	throw new Error("unexpected model call");
};

async function cli(...args: string[]) {
	let out = "";
	const code = await run(["coach", file, ...args], {
		stdout: (s) => {
			out += s;
		},
		stderr: (s) => {
			out += s;
		},
		color: false,
	});
	expect(code).toBe(0);
	return out;
}

describe("offline workflow", () => {
	test("timestamped preview via CLI; cache locked, scoped by focus and trim", async () => {
		const doc = JSON.parse(await cli("--preview", "--json"));
		expect(doc).toMatchObject({
			success: true,
			frames: 24,
			command: "coach",
			source: "preview",
			usage: null,
		});
		expect(doc.sheets).toHaveLength(2);
		expect(readFileSync(doc.sheets[0]).subarray(0, 2)).toEqual(Buffer.from([255, 216]));
		expect(await cli("--preview")).toContain("no model call");
		mkdirSync(join(doc.dir, ".busy"));
		await expect(coach(file, { preview: true }, refuse)).rejects.toThrow("Job in use");
		rmSync(join(doc.dir, ".busy"), { recursive: true });
		await expect(coach(file, { offline: true, focus: "tap" }, refuse)).rejects.toThrow("No plan");
		const other = await coach(file, { start: 0.15, duration: 0.4, preview: true }, refuse);
		expect(other.dir).not.toEqual(doc.dir);
		expect(() => inspect(file, 1, undefined, 8)).toThrow("time range");
	});

	test("real Pi transport sends one bounded request, caches before editing and renders offline", async () => {
		const requests: string[] = [];
		const options = { frames: 8, analysisOnly: true };
		const job = await coach(
			file,
			options,
			simulate(reply, (s) => requests.push(s)),
		);
		expect(requests).toHaveLength(1);
		const payload = JSON.parse(requests[0] ?? "");
		expect(payload).toMatchObject({
			model: MODEL,
			max_completion_tokens: MAX_TOKENS,
			reasoning: { effort: "low" },
			response_format: { type: "json_object" },
		});
		expect(payload.messages).toHaveLength(1);
		expect(payload.messages[0].content).toHaveLength(2);
		expect(payload.messages[0].content[1].image_url.url).toStartWith("data:image/jpeg;base64,");
		expect(payload.tools).toBeUndefined();
		expect(requests[0]).not.toContain(file);
		expect(job.usage?.totalTokens).toBe(16);
		expect((await coach(file, options, refuse)).source).toBe("local");
		expect(await cli("--offline", "--frames", "8", "--analysis-only")).toContain(job.plan);
		const result = await coach(file, { frames: 8, offline: true }, refuse);
		expect(existsSync(result.card ?? "")).toBe(true);
		const metadata = probe(result.film ?? "");
		expect(metadata.chapters[1].tags.title).toBe(moment.name);
		expect(metadata.streams[0]).toMatchObject({
			codec_name: "h264",
			width: 1920,
			height: 1080,
			nb_frames: "510",
		});
		expect(metadata.streams[1].codec_name).toBe("aac");
	}, 60000);

	test("truncated output is recoverable by hand, never implicitly retried", async () => {
		const options = { focus: "test invalid", analysisOnly: true };
		await expect(coach(file, options, simulate("{"))).rejects.toThrow("Invalid coaching plan");
		await expect(coach(file, options, refuse)).rejects.toThrow("Invalid coaching plan");
		const preview = await coach(file, { ...options, preview: true }, refuse);
		expect(readFileSync(preview.plan, "utf8")).toBe("{");
		writeFileSync(preview.plan, reply);
		expect((await coach(file, options, refuse)).source).toBe("local");
	}, 15000);
});
