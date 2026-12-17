import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Box, card, guide, plate } from "./graphics.ts";
import { type Clip, ffmpeg } from "./media.ts";
import type { Plan } from "./plan.ts";

const fps = 30;
const before = 24; // source frames on a 30 Hz clock; each spans four output frames
const hold = 90;
const replayFrames = 4 * (before + 21) + hold;
const encode = [
	"-an",
	"-c:v",
	"libx264",
	"-pix_fmt",
	"yuv420p",
	"-color_range",
	"tv",
	"-preset",
	"veryfast",
	"-crf",
	"18",
];

/** Keep both anchors on the same output tick, padding at the trim boundaries. */
function angle(clip: Clip, at: number | undefined, box: Box, input: number) {
	const from = at === undefined ? 0 : Math.max(0, at - before / fps);
	const duration = at === undefined ? clip.duration : Math.min(clip.duration, at + 0.75) - from;
	const args = ["-ss", String(clip.start + from), "-t", String(duration), "-i", clip.file];
	const pad = at === undefined ? 0 : Math.max(0, Math.round((before - at * fps) * 4));
	const filters = [
		`[${input}:v:0]scale=${box.w}:${box.h}:out_range=tv`,
		"setsar=1",
		"settb=AVTB",
		`setpts=(PTS-STARTPTS)*${at === undefined ? 1 : 4}`,
		`fps=${fps}`,
		`tpad=start_mode=clone:start=${pad}:stop_mode=clone:stop_duration=10`,
	];
	if (at !== undefined)
		filters.push(`setpts='PTS+if(gt(N,${before * 4}),${hold},0)'`, `fps=${fps}`);
	const video = `${filters.join(",")}[v${input}]`;
	const layer = `[bg${input - 1}][v${input}]overlay=${box.x}:${box.y}[bg${input}]`;
	return { args, video, layer };
}

function shot(dir: string, clip: Clip, plan: Plan, index: number, frames: number) {
	const m = plan.moments[index];
	const { boxes, image } = plate(plan, clip.aspect, index);
	writeFileSync(join(dir, "plate.png"), image);
	const args = ["-i", "plate.png"];
	const filters = [
		`[0:v]scale=out_range=tv,format=yuv420p,loop=loop=-1:size=1,setpts=N/(${fps}*TB),fps=${fps}[bg0]`,
	];
	for (const [i, box] of boxes.entries()) {
		const view = angle(clip, i === 0 ? m?.at : (m?.compare ?? undefined), box, i + 1);
		args.push(...view.args);
		filters.push(view.video, view.layer);
	}
	let stream = `[bg${boxes.length}]`;
	if (m && boxes[0]) {
		writeFileSync(join(dir, "guide.png"), guide(m, boxes[0]));
		args.push("-i", "guide.png");
		filters.push(
			`${stream}[${boxes.length + 1}:v]overlay=enable='between(n,${before * 4},${before * 4 + hold - 1})'[out]`,
		);
		stream = "[out]";
	}
	ffmpeg(
		[
			...args,
			"-filter_complex_threads",
			"2",
			"-filter_complex",
			filters.join(";"),
			"-map",
			stream,
			"-frames:v",
			String(frames),
			...encode,
			`${index + 1}.mp4`,
		],
		dir,
	);
}

function chapters(names: string[], lengths: number[]) {
	let frames = 0;
	const entries = [";FFMETADATA1"];
	for (const [i, name] of names.entries()) {
		const start = frames;
		frames += lengths[i] ?? 0;
		entries.push(
			`[CHAPTER]\nTIMEBASE=1/${fps}\nSTART=${start}\nEND=${frames}\ntitle=${name.replace(/[\\;#=]/g, "\\$&")}`,
		);
	}
	return entries.join("\n");
}

function assemble(dir: string, clip: Clip, plan: Plan, lengths: number[]) {
	const names = ["Full line", ...plan.moments.map((m) => m.name), "Practice"];
	writeFileSync(join(dir, "chapters.txt"), chapters(names, lengths));
	writeFileSync(join(dir, "list.txt"), names.map((_, i) => `file '${i}.mp4'`).join("\n"));
	const source = ["-ss", String(clip.start), "-t", String(clip.duration), "-i", clip.file];
	const audio = ["-map", "2:a:0", "-af", "apad", "-c:a", "aac", "-shortest"];
	ffmpeg(
		[
			"-f",
			"concat",
			"-safe",
			"1",
			"-i",
			"list.txt",
			"-i",
			"chapters.txt",
			...(clip.audio ? source : []),
			"-map",
			"0:v:0",
			...(clip.audio ? audio : []),
			"-map_metadata",
			"1",
			"-map_chapters",
			"1",
			"-c:v",
			"copy",
			"-movflags",
			"+faststart",
			"film.mp4",
		],
		dir,
	);
}

/** Only finished exports replace previous results. Video and captions never enter a shell. */
export function render(clip: Clip, plan: Plan, output: string) {
	const dir = mkdtempSync(join(output, ".render-"));
	const full = Math.ceil(clip.duration * fps);
	const recap = 6 * fps + plan.moments.length * fps;
	try {
		shot(dir, clip, plan, -1, full);
		for (const i of plan.moments.keys()) shot(dir, clip, plan, i, replayFrames);
		writeFileSync(join(dir, "drills.png"), card(plan));
		ffmpeg(
			[
				"-loop",
				"1",
				"-framerate",
				String(fps),
				"-i",
				"drills.png",
				"-frames:v",
				String(recap),
				...encode,
				`${plan.moments.length + 1}.mp4`,
			],
			dir,
		);
		assemble(dir, clip, plan, [full, ...plan.moments.map(() => replayFrames), recap]);
		for (const file of ["drills.png", "film.mp4"]) renameSync(join(dir, file), join(output, file));
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}
