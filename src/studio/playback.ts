import type { Session, Summary } from "./library.ts";

export function node<T extends HTMLElement = HTMLButtonElement>(id: string): T {
	const el = document.getElementById(id);
	if (!el) throw new Error(`Missing ${id}`);
	return el as T;
}
export const field = (id: string) => node<HTMLInputElement>(id);
export const text = (id: string, value: string) => {
	node(id).textContent = value;
};
const v = node<HTMLVideoElement>("mainVideo");
const ref = node<HTMLVideoElement>("reference");
const compare = node<HTMLSelectElement>("compare");
const seek = field("seek");
let fps = 30;
let recording: Session;
let isFilm = false;

function sync(force = false) {
	if (ref.hidden || !ref.duration) return;
	const position = v.currentTime - field("start").valueAsNumber + field("offset").valueAsNumber;
	const t = Math.max(0, Math.min(ref.duration, position || 0));
	if (force || Math.abs(ref.currentTime - t) > 0.06) ref.currentTime = t;
	if (v.paused || position < 0 || position >= ref.duration) ref.pause();
	else if (ref.paused) void ref.play().catch(() => ref.pause());
}
function tick() {
	const duration = v.duration || 0;
	seek.max = String(duration);
	seek.value = String(v.currentTime);
	text("clock", `${v.currentTime.toFixed(2)} / ${duration.toFixed(2)}`);
	sync();
}
function rate() {
	v.playbackRate = Number(field("speed").value);
	ref.playbackRate = v.playbackRate;
}
function move(time: number) {
	v.currentTime = Math.max(0, Math.min(v.duration || 0, time));
	sync(true);
	tick();
}
function step(n: number) {
	v.pause();
	move((Math.round(v.currentTime * fps) + n) / fps);
}
function pair() {
	ref.pause();
	ref.hidden = !compare.value;
	node("stage").classList.toggle("paired", !ref.hidden);
	node("sync").hidden = ref.hidden;
	if (ref.hidden) {
		ref.removeAttribute("src");
		return;
	}
	ref.onloadedmetadata = () => {
		rate();
		sync(true);
	};
	ref.src = `/api/${compare.value}/clip.mp4`;
	field("offset").value = "0";
}

export function playClip(film: boolean, time = 0) {
	v.pause();
	isFilm = film;
	fps = film ? 30 : recording.fps;
	node("original").classList.toggle("active", !film);
	node("film").classList.toggle("active", film);
	compare.disabled = film;
	node("markIn").disabled = film;
	node("markOut").disabled = film;
	compare.value = "";
	pair();
	v.onloadedmetadata = () => {
		rate();
		move(time);
	};
	v.src = `/api/${recording.id}/${film ? "film" : "clip"}.mp4`;
}
export function setPlayback(entry: Session, entries: Summary[]) {
	recording = entry;
	compare.replaceChildren(new Option("Compare", ""));
	for (const other of entries.filter((s) => s.duration))
		compare.add(new Option(entry.id === other.id ? "Same clip" : other.name, other.id));
	node("film").disabled = !entry.result?.film;
	playClip(false, entry.study?.start ?? 0);
}
export function pause() {
	v.pause();
	ref.pause();
}
export function jump(seconds: number) {
	if (isFilm) playClip(false, seconds);
	else {
		v.pause();
		move(seconds);
	}
	node("stage").scrollIntoView({ block: "center" });
}
export function controls() {
	v.ontimeupdate = tick;
	v.onseeked = () => sync(true);
	v.onplay = () => {
		text("play", "Ⅱ");
		node("play").ariaLabel = "Pause";
		sync(true);
	};
	v.onpause = () => {
		text("play", "▶");
		node("play").ariaLabel = "Play";
		ref.pause();
	};
	node("play").onclick = () => (v.paused ? void v.play() : v.pause());
	v.onclick = () => node("play").click();
	node("audio").onclick = () => {
		v.muted = !v.muted;
		node("audio").ariaLabel = v.muted ? "Unmute" : "Mute";
		text("audio", v.muted ? "♫" : "◼");
	};
	node("prev").onclick = () => step(-1);
	node("next").onclick = () => step(1);
	field("speed").onchange = rate;
	seek.oninput = () => move(seek.valueAsNumber);
	field("offset").oninput = () => sync(true);
	compare.onchange = pair;
	node("original").onclick = () => playClip(false);
	node("film").onclick = () => playClip(true);
	node("expand").onclick = () => {
		const panel = node("stage").parentElement;
		if (document.fullscreenElement) void document.exitFullscreen();
		else if (panel?.requestFullscreen) void panel.requestFullscreen();
		else (v as HTMLVideoElement & { webkitEnterFullscreen?: () => void }).webkitEnterFullscreen?.();
	};
	for (const [button, input] of [
		["markIn", "start"],
		["markOut", "end"],
	] as const) {
		node(button).onclick = () => {
			field(input).value = Math.min(v.currentTime, recording.duration).toFixed(3);
			field(input).dispatchEvent(new Event("input"));
		};
	}
}
