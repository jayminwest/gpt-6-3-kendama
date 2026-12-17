import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ffmpeg } from "../media.ts";
import { Access } from "./access.ts";
import { Library } from "./library.ts";
import { handler } from "./server.ts";

const root = mkdtempSync(join(tmpdir(), "film-room-"));
const origin = "https://my-vm.exe.xyz";
const user = "tester";
let request: Awaited<ReturnType<typeof handler>>;
const file = join(root, "test.mp4");
beforeAll(async () => {
	request = await handler({ root, origin, hosted: true });
	ffmpeg([
		"-f",
		"lavfi",
		"-i",
		"testsrc2=size=144x256:rate=30:duration=1",
		"-c:v",
		"libx264",
		file,
	]);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));
function send(path: string, method = "GET", body?: BodyInit, extra: Record<string, string> = {}) {
	return request(
		new Request(origin + path, {
			method,
			body,
			headers: {
				origin,
				"x-film-room": "1",
				"x-forwarded-host": "my-vm.exe.xyz",
				"x-exedev-userid": user,
				...extra,
			},
		}),
	);
}

test("private origin checks, assets, isolated workspaces and provider consent", async () => {
	expect((await request(new Request(origin))).status).toBe(403);
	expect((await send("/api", "POST", "", { origin: "https://example.org" })).status).toBe(403);
	for (const path of ["/", "/studio.js", "/studio.css", "/geist.woff2", "/kendama.svg"]) {
		const res = await send(path);
		expect(res.headers.get("cache-control")).toContain("no-store");
		expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(300);
	}
	expect(await (await send("/api")).json()).toEqual({ sessions: [], connected: false });
	expect((await send("/bad")).status).toBe(404);
	expect((await send("/connect", "POST", "")).status).toBe(200);
	expect((await send("/callback?code=test&state=missing")).status).toBe(400);
	expect((await send("/disconnect", "POST", "")).ok).toBe(true);
	expect((await send("/upload", "POST", "not video")).status).toBe(400);
});

test("OpenRouter handshake binds a one-use verifier and offers no key in URLs", async () => {
	let challenge = "";
	const exchange = async (_: unknown, init?: RequestInit) => {
		const data = JSON.parse(String(init?.body));
		expect(data.code_challenge_method).toBe("S256");
		expect(createHash("sha256").update(data.code_verifier).digest("base64url")).toBe(challenge);
		return Response.json({ key: "synthetic-test-value" });
	};
	const access = new Access(origin, exchange as typeof fetch);
	const params = new URL(access.connect()).searchParams;
	challenge = params.get("code_challenge") ?? "";
	expect(params.has("code_verifier")).toBe(false);
	expect(params.get("callback_url")).toBe(`${origin}/callback`);
	params.set("code", "test");
	await access.authorize(params);
	expect(access.ask).toBeFunction();
	await expect(access.authorize(params)).rejects.toThrow("expired");
	access.disconnect();
	expect(access.ask).toBeUndefined();
});

test("upload, sample, save, replay and delete without a provider or shared media", async () => {
	const bytes = readFileSync(file);
	const response = await send("/upload?name=demo.mp4", "POST", bytes);
	const { id } = (await response.json()) as { id: string };
	expect(id).toHaveLength(32);
	const path = `/api/${id}`;
	const lib = new Library(join(root, createHash("sha256").update(user).digest("hex")));
	async function finished() {
		const start = Date.now();
		const view = async () => (await (await send(path)).json()) as ReturnType<Library["view"]>;
		let result = await view();
		while (result.phase && Date.now() - start < 55000) {
			await Bun.sleep(150);
			result = await view();
		}
		expect(result.error).toBeUndefined();
		expect(result.phase).toBeUndefined();
		return result;
	}
	expect((await send(path, "DELETE")).status).toBe(400);
	expect((await finished()).fps).toBe(30);
	expect((await send(path)).ok).toBe(true);
	expect((await send(path, "GET", undefined, { "x-exedev-userid": "other" })).status).toBe(404);
	expect((await send(`${path}/source`)).status).toBe(404);
	expect((await send(`${path}/clip.mp4`, "GET", undefined, { range: "bytes=0-1" })).status).toBe(
		206,
	);
	expect(
		(await send(`${path}/clip.mp4`, "GET", undefined, { range: "bytes=999999999-" })).status,
	).toBe(416);
	expect(lib.upload("copy", bytes)).toBe(id);
	const post = (op: unknown) => send(path, "POST", JSON.stringify(op));
	expect((await post({ action: "unknown" })).ok).toBe(false);
	const selection = { start: 0.125, duration: 0.75, frames: 8, focus: "release" };
	expect((await post({ action: "preview", selection })).ok).toBe(true);
	const preview = await finished();
	expect(preview.result?.request).toContain("release");
	const key = preview.study?.key;
	expect((await send(`${path}/sheet-1.jpg`)).ok).toBe(true);
	expect((await post({ action: "analyze", key })).ok).toBe(false);
	expect((await post({ action: "render", key: "stale" })).ok).toBe(false);
	const text = JSON.stringify({
		title: "Study",
		line: "Spike",
		moments: [{ name: "Exit", at: 0.3, observation: "Steady", cue: "Bend", drill: "Repeat" }],
	});
	expect((await post({ action: "render", key, text })).ok).toBe(true);
	expect((await finished()).result?.film).toBe(true);
	expect((await send(`${path}/film.mp4?download`)).headers.get("content-disposition")).toContain(
		"attachment",
	);
	expect((await send(`${path}/drills.png`)).ok).toBe(true);
	expect(lib.list()[0]?.name).toBe("demo.mp4");
	expect((await send(path, "DELETE")).ok).toBe(true);
	expect(lib.list()).toHaveLength(0);
}, 90000);
