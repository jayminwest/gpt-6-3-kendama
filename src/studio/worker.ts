import { renameSync } from "node:fs";
import { join } from "node:path";
import { coach } from "../index.ts";
import { ffmpeg, inspect, metadata } from "../media.ts";

export interface Selection {
	start: number;
	duration: number;
	frames: number;
	focus: string;
}
export type Work = { dir: string } & (
	| { action: "prepare" }
	| { action: "preview" | "render"; selection: Selection }
);

/** Normalize phone codecs for web playback, keeping the original for analysis and export. */
function prepare(dir: string) {
	const source = join(dir, "source");
	const clip = inspect(source, 0, undefined, 32);
	const video = metadata(source).streams.find(
		(s: { codec_type: string }) => s.codec_type === "video",
	);
	if (
		clip.duration > 120 ||
		video.width * video.height > 10000000 ||
		clip.aspect < 0.2 ||
		clip.aspect > 5
	)
		throw new Error("Select up to two minutes at 4K or below.");
	const [n, d] = String(video.avg_frame_rate).split("/").map(Number);
	const fps = Math.max(1, Math.min(60, Math.round((n || 30) / (d || 1))));
	ffmpeg(
		[
			"-protocol_whitelist",
			"file",
			"-i",
			source,
			"-map",
			"0:v:0",
			"-map",
			"0:a:0?",
			"-t",
			String(clip.duration),
			"-vf",
			`scale=960:960:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1,fps=${fps}`,
			"-c:v",
			"libx264",
			"-preset",
			"veryfast",
			"-crf",
			"20",
			"-pix_fmt",
			"yuv420p",
			"-c:a",
			"aac",
			"-map_metadata",
			"-1",
			"-movflags",
			"+faststart",
			"preview.tmp.mp4",
		],
		dir,
	);
	renameSync(join(dir, "preview.tmp.mp4"), join(dir, "clip.mp4"));
	ffmpeg(
		[
			"-ss",
			String(clip.duration * 0.35),
			"-i",
			"clip.mp4",
			"-frames:v",
			"1",
			"-vf",
			"scale=320:-2",
			"cover.jpg",
		],
		dir,
	);
	return { duration: clip.duration, fps };
}

export async function processWork(work: Work) {
	if (work.action === "prepare") return prepare(work.dir);
	const result = await coach(join(work.dir, "source"), {
		...work.selection,
		out: join(work.dir, "jobs"),
		preview: work.action === "preview",
		offline: true,
	});
	return { dir: result.dir, frames: result.frames, start: result.start, duration: result.duration };
}
if (import.meta.main) {
	try {
		console.log(JSON.stringify(await processWork(await Bun.stdin.json())));
	} catch (error) {
		console.log(
			JSON.stringify({
				error: error instanceof Error ? error.message : "Cannot process this file.",
			}),
		);
		process.exitCode = 1;
	}
}
