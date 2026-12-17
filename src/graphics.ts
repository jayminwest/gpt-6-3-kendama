import { createCanvas, type SKRSContext2D } from "@napi-rs/canvas";
import type { Moment, Plan } from "./plan.ts";

const ink = "#09131f",
	white = "#f2f5f7",
	gray = "#9caec1",
	mint = "#5ee7c0",
	gold = "#ffbf5b";
type Pen = SKRSContext2D;
export interface Box {
	x: number;
	y: number;
	w: number;
	h: number;
}

function label(
	g: Pen,
	text: string,
	x: number,
	y: number,
	size: number,
	color = white,
	width = 1820,
) {
	g.fillStyle = color;
	g.font = `bold ${size}px sans-serif`;
	g.fillText(text, x, y, width);
}

/** Wrap whole words and fit to the available height without clipping the last line. */
function paragraph(g: Pen, text: string, box: Box, size: number, color = white) {
	let lines: string[];
	do {
		g.font = `${size}px sans-serif`;
		lines = [];
		let line = "";
		for (const word of text.split(" ")) {
			if (line && g.measureText(`${line} ${word}`).width > box.w) {
				lines.push(line);
				line = "";
			}
			line = line ? `${line} ${word}` : word;
		}
		lines.push(line);
		if (lines.length * size * 1.22 <= box.h) break;
		size--;
	} while (size > 15);
	g.fillStyle = color;
	for (const [i, line] of lines.entries())
		g.fillText(line, box.x, box.y + size * (1 + i * 1.22), box.w);
}

function base(tag: string, footer: string) {
	const canvas = createCanvas(1920, 1080);
	const g = canvas.getContext("2d");
	g.fillStyle = ink;
	g.fillRect(0, 0, 1920, 1080);
	g.fillStyle = mint;
	g.fillRect(52, 47, 14, 26);
	label(g, "KENDAMA   /   FILM ROOM", 82, 71, 28);
	label(g, tag, 1310, 71, 26, mint, 550);
	g.fillStyle = "#253547";
	g.fillRect(52, 992, 1816, 2);
	label(g, footer, 52, 1040, 24, gray);
	return { canvas, g };
}

function windowBox(aspect: number, x: number, y: number, width: number, height: number): Box {
	const w = 2 * Math.floor(Math.min(width, height * aspect) / 2);
	const h = 2 * Math.floor(Math.min(height, width / aspect) / 2);
	return {
		x: 2 * Math.round((x + (width - w) / 2) / 2),
		y: 2 * Math.round((y + (height - h) / 2) / 2),
		w,
		h,
	};
}

function windows(aspect: number, pair: boolean) {
	if (!pair) return [windowBox(aspect, 52, 155, 1180, 810)];
	if (aspect > 1.15) return [155, 570].map((y) => windowBox(aspect, 52, y, 1180, 365));
	return [52, 650].map((x) => windowBox(aspect, x, 155, 580, 810));
}

export function plate(plan: Plan, aspect: number, index: number) {
	const m = plan.moments[index];
	const tag = m
		? `0${index + 1}   /   0${plan.moments.length}      QUARTER SPEED`
		: "ORIGINAL     /     1×";
	const { canvas, g } = base(
		tag,
		m
			? "A   /   REVIEW      •      GOLD   estimated position or path      /      MINT   suggested target      •      Times relative to clip start"
			: "FULL LINE     /     Trick IDs and counts are estimates from sampled frames.",
	);
	const boxes = windows(aspect, m?.compare != null);
	for (const [i, box] of boxes.entries()) {
		g.clearRect(box.x, box.y, box.w, box.h);
		if (m)
			label(
				g,
				`${i ? "B   /   COMPARE" : "A   /   REVIEW"}      ${(i ? m.compare : m.at)?.toFixed(3)} s`,
				box.x,
				box.y - 14,
				23,
				i ? gray : gold,
				box.w,
			);
	}
	caption(g, plan, m);
	return { boxes, image: canvas.toBuffer("image/png") };
}

function caption(g: Pen, plan: Plan, m?: Moment) {
	const x = 1310;
	label(g, m ? "LOOK FOR" : "SESSION", x, 206, 23, gray);
	paragraph(g, m?.name ?? plan.title, { x, y: 224, w: 545, h: 162 }, 52);
	label(g, m ? "OBSERVATION" : "LINE", x, 450, 24, gold);
	paragraph(g, m?.observation ?? plan.line, { x, y: 470, w: 545, h: 218 }, 36);
	label(g, m ? "TRY THIS" : "REPLAY", x, 759, 24, mint);
	paragraph(
		g,
		m?.cue ??
			`${plan.moments.length} slow-motion ${plan.moments.length === 1 ? "study" : "studies"} + practice card`,
		{ x, y: 780, w: 545, h: 178 },
		35,
	);
}

/** The marker lives only on the hold, never travels as if measured on every frame. */
export function guide(m: Moment, box: Box) {
	const canvas = createCanvas(1920, 1080);
	const g = canvas.getContext("2d");
	const map = ([x, y]: [number, number]): [number, number] => [
		box.x + (box.w * x) / 1000,
		box.y + (box.h * y) / 1000,
	];
	const path = m.path?.map(map) ?? [];
	const end = path.at(-1);
	g.lineWidth = 6;
	g.shadowColor = ink;
	g.shadowBlur = 6;
	if (end) {
		g.strokeStyle = gold;
		g.beginPath();
		for (const p of path) g.lineTo(...p);
		g.stroke();
		g.beginPath();
		g.arc(...end, 25, 0, Math.PI * 2);
		g.stroke();
		if (m.target) {
			const aim = map(m.target);
			g.strokeStyle = mint;
			g.setLineDash([12, 8]);
			g.beginPath();
			g.moveTo(...end);
			g.lineTo(...aim);
			g.stroke();
			g.beginPath();
			g.arc(...aim, 25, 0, Math.PI * 2);
			g.stroke();
		}
	}
	g.fillStyle = gold;
	g.fillRect(1032, 39, 160, 46);
	label(g, "HOLD", 1075, 71, 25, ink);
	return canvas.toBuffer("image/png");
}

export function card(plan: Plan) {
	const { canvas, g } = base("PRACTICE     /     NEXT SESSION", plan.line);
	label(g, plan.title, 52, 196, 62, white, 1790);
	for (const [i, m] of plan.moments.entries()) {
		const y = 252 + i * 238;
		g.fillStyle = "#132334";
		g.fillRect(52, y, 1816, 216);
		label(g, `0${i + 1}`, 90, y + 82, 48, mint);
		paragraph(g, m.name, { x: 202, y: y + 38, w: 450, h: 145 }, 38);
		paragraph(g, m.drill, { x: 724, y: y + 38, w: 1080, h: 145 }, 36);
	}
	return canvas.toBuffer("image/png");
}
