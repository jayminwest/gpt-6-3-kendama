import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { AppError } from "./errors.ts";

export interface Clip {
	file: string;
	start: number;
	duration: number;
	aspect: number;
	audio: boolean;
	count: number;
}

export function ffmpeg(args: string[], cwd?: string) {
	return execute("ffmpeg", ["-nostdin", "-hide_banner", "-v", "error", "-y", ...args], cwd);
}

function execute(program: string, args: string[], cwd?: string) {
	const result = spawnSync(program, args, { encoding: "utf8", cwd });
	if (result.error)
		throw new AppError("not_found", `Cannot run ${program}`, "Install FFmpeg and ffprobe on PATH.");
	if (result.status !== 0)
		throw new AppError(
			"invalid",
			`${program}: ${result.stderr.trim().slice(-500)}`,
			"Check that your local input is a decodable video and libx264 is available.",
		);
	return result.stdout;
}

interface Stream {
	codec_type: string;
	width: number;
	height: number;
	duration?: string;
	avg_frame_rate: string;
	sample_aspect_ratio: string;
	side_data_list?: { rotation?: number }[];
}
function ratio(value: string) {
	const [a, b] = value.split(/[/:]/).map(Number);
	return a && b ? a / b : 1;
}

export function metadata(file: string) {
	return JSON.parse(
		execute("ffprobe", [
			"-v",
			"error",
			"-show_streams",
			"-show_format",
			"-show_chapters",
			"-of",
			"json",
			file,
		]),
	);
}

export function inspect(
	file: string,
	start: number,
	seconds: number | undefined,
	frames: number,
): Clip {
	file = resolve(file);
	if (!existsSync(file))
		throw new AppError("not_found", `No clip at ${file}`, "Pass a local video file.");
	const info = metadata(file);
	const video: Stream | undefined = info.streams.find((s: Stream) => s.codec_type === "video");
	if (!video) throw new AppError("invalid", "Input has no video stream");
	const available = Number(video.duration ?? info.format.duration) - start;
	// A saved millisecond selection must round-trip to the same cache key.
	const duration = Math.floor(Math.min(seconds ?? available, available) * 1000 + 1e-7) / 1000;
	if (!Number.isFinite(duration) || duration < 0.1 || start < 0)
		throw new AppError(
			"invalid",
			"Empty or invalid time range",
			"Use seconds within the recording; select at least 0.1s.",
		);
	const rotated = video.side_data_list?.some((d) => Math.abs(d.rotation ?? 0) % 180 === 90);
	const aspect = (video.width * ratio(video.sample_aspect_ratio || "1:1")) / video.height;
	const count = Math.min(frames, Math.max(1, Math.floor(duration * ratio(video.avg_frame_rate))));
	return {
		file,
		start,
		duration,
		aspect: rotated ? 1 / aspect : aspect,
		count,
		audio: info.streams.some((s: Stream) => s.codec_type === "audio"),
	};
}

function layout(count: number, aspect: number) {
	const width = Math.max(2, Math.round(Math.min(320, 320 * aspect)));
	const height = Math.max(2, Math.round(Math.min(320, 320 / aspect)));
	// Full sheets pack exactly; partial ones avoid a large empty last row.
	const cols =
		count === 16
			? 4
			: Math.min(count, Math.max(1, Math.round(Math.sqrt((count * (height + 24)) / width))));
	return { width, height, cols };
}

/** Center-of-bin labels are nominal, not claims of exact presentation timestamps. */
export async function sample(clip: Clip): Promise<Buffer[]> {
	const dir = mkdtempSync(join(tmpdir(), "kendama-"));
	const { width, height } = layout(clip.count, clip.aspect);
	const { start, duration, count, file } = clip;
	try {
		ffmpeg(
			[
				"-ss",
				String(start),
				"-t",
				String(duration),
				"-i",
				file,
				"-map",
				"0:v:0",
				"-vf",
				`setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop_duration=${duration / count},fps=${count}/${duration},scale=${width}:${height}:flags=lanczos,setsar=1`,
				"-frames:v",
				String(count),
				"%d.png",
			],
			dir,
		);
		const sheets: Buffer[] = [];
		for (let first = 0; first < count; first += 16) {
			const size = Math.min(16, count - first);
			const { cols } = layout(size, clip.aspect);
			const sheet = createCanvas(cols * width, Math.ceil(size / cols) * (height + 24));
			const g = sheet.getContext("2d");
			g.fillStyle = "#0e1621";
			g.fillRect(0, 0, sheet.width, sheet.height);
			g.font = "bold 17px sans-serif";
			g.fillStyle = "#ffcf71";
			for (let i = 0; i < size; i++) {
				const x = (i % cols) * width,
					y = Math.floor(i / cols) * (height + 24);
				const img = await loadImage(join(dir, `${first + i + 1}.png`));
				g.drawImage(img, x, y);
				g.fillText(
					`${(((first + i + 0.5) * duration) / count).toFixed(3)} s`,
					x + 6,
					y + height + 18,
				);
			}
			sheets.push(sheet.toBuffer("image/jpeg", 90));
		}
		return sheets;
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}
