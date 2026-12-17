import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { AppError } from "../errors.ts";
import { Access } from "./access.ts";
import { guestGate, Invites } from "./invites.ts";
import { Library, limit } from "./library.ts";
import { Sponsors } from "./sponsor.ts";

interface Config {
	origin: string;
	root: string;
	hosted: boolean;
	invites?: Invites;
	key?: string;
}
interface Room {
	library: Library;
	access: Access;
}
const assetNames = [
	"index.html",
	"studio.css",
	"player.css",
	"mobile.css",
	"mark.svg",
	"kendama.svg",
];
const headers = {
	"cache-control": "private, no-store",
	"referrer-policy": "no-referrer",
	"x-content-type-options": "nosniff",
	"content-security-policy":
		"default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'",
};

async function assets() {
	const built = await Bun.build({
		entrypoints: [join(import.meta.dir, "browser.ts")],
		target: "browser",
		minify: true,
	});
	const [bundle] = built.outputs;
	if (!built.success || !bundle) throw new Error(built.logs.join("\n"));
	const files = new Map<string, Blob>();
	files.set("/studio.js", new Blob([await bundle.text()], { type: "text/javascript" }));
	files.set(
		"/geist.woff2",
		Bun.file(require.resolve("@fontsource-variable/geist/files/geist-latin-wght-normal.woff2")),
	);
	for (const name of assetNames)
		files.set(name === "index.html" ? "/" : `/${name}`, Bun.file(join(import.meta.dir, name)));
	return files;
}

async function download(file: string, request: Request) {
	const blob = Bun.file(file);
	if (!(await blob.exists())) throw new AppError("not_found", "Media not ready.");
	const meta = new Headers({ "accept-ranges": "bytes", "content-type": blob.type });
	if (new URL(request.url).searchParams.has("download"))
		meta.set("content-disposition", `attachment; filename="${file.split("/").at(-1)}"`);
	const range = request.headers.get("range")?.match(/^bytes=(\d+)-(\d*)$/);
	if (!range) return new Response(blob, { headers: meta });
	const start = Number(range[1]);
	const end = range[2] ? Math.min(Number(range[2]), blob.size - 1) : blob.size - 1;
	if (start > end)
		return new Response(null, {
			status: 416,
			headers: { "Content-Range": `bytes */${blob.size}` },
		});
	meta.set("Content-Range", `bytes ${start}-${end}/${blob.size}`);
	return new Response(blob.slice(start, end + 1), { status: 206, headers: meta });
}

async function api(req: Request, url: URL, { library, access }: Room, funded?: Access) {
	const path = url.pathname;
	const method = req.method;
	if (path === "/callback" && method === "GET") {
		await access.authorize(url.searchParams);
		return new Response(null, { status: 303, headers: { location: "/" } });
	}
	if (method === "POST" && path === "/connect") return Response.json({ url: access.connect() });
	if (method === "POST" && path === "/disconnect") {
		access.disconnect();
		return Response.json({});
	}
	if (path === "/api" && method === "GET")
		return Response.json({
			sessions: library.list(),
			connected: !!(funded ?? access).ask,
			...(funded ? { sponsored: true } : {}),
		});
	if (path === "/upload" && method === "POST") {
		const id = library.upload(
			url.searchParams.get("name") || "Recording",
			new Uint8Array(await req.arrayBuffer()),
		);
		return Response.json({ id });
	}
	return session(req, path, { library, access: funded ?? access });
}

async function session(req: Request, path: string, { library, access }: Room) {
	const method = req.method;
	const match = path.match(/^\/api\/([a-f0-9]{32})(?:\/([a-z0-9.-]+))?$/);
	const id = match?.[1];
	const filename = match?.[2];
	if (!id) throw new AppError("not_found", "Page not found.");
	if (method === "GET" && filename) return download(library.asset(id, filename), req);
	if (method === "GET") return Response.json(library.view(id));
	if (method === "DELETE") library.remove(id);
	else if (method === "POST" && Number(req.headers.get("content-length")) <= 64000)
		library.submit(id, await req.json(), access.ask);
	else throw new AppError("invalid", "Invalid action.");
	return Response.json({ id });
}

function validOrigin(req: Request, origin: string) {
	return (
		req.method === "GET" ||
		req.method === "HEAD" ||
		(req.headers.get("origin") === origin && req.headers.get("x-film-room") === "1")
	);
}

async function identity(req: Request, config: Config, host: string, sponsors?: Sponsors) {
	const authority = req.headers.get(config.hosted ? "x-forwarded-host" : "host");
	if (authority !== host || !validOrigin(req, config.origin))
		return new Response("Invalid origin", { status: 403 });
	if (config.invites) return sponsors?.route(req) ?? guestGate(req, config.invites);
	if (!config.hosted) return "local";
	return req.headers.get("x-exedev-userid") || new Response("Private workspace", { status: 403 });
}

export async function handler(config: Config) {
	const files = await assets();
	const rooms = new Map<string, Room>();
	const host = new URL(config.origin).host;
	const localKey = config.hosted || config.invites ? undefined : config.key;
	const sponsors = config.invites ? new Sponsors(config.invites, config.origin) : undefined;
	if (sponsors && import.meta.main) setInterval(() => sponsors.sweep(), 60000).unref();
	async function route(req: Request) {
		const user = await identity(req, config, host, sponsors);
		if (typeof user !== "string") return user;
		const url = new URL(req.url);
		const file = files.get(url.pathname);
		if (file) return new Response(file);
		let room = rooms.get(user);
		if (!room) {
			const root = join(config.root, createHash("sha256").update(user).digest("hex"));
			room = {
				library: new Library(root),
				access: new Access(config.origin, fetch, localKey),
			};
			rooms.set(user, room);
		}
		return api(req, url, room, sponsors?.forUser(user));
	}
	return async (req: Request) => {
		try {
			const response = await route(req);
			for (const [k, v] of Object.entries(headers)) response.headers.set(k, v);
			return response;
		} catch (error) {
			const reason =
				error instanceof AppError ? error.message : "Request failed. Please try again.";
			return Response.json(
				{ error: reason },
				{ status: error instanceof AppError && error.code === "not_found" ? 404 : 400, headers },
			);
		}
	};
}

if (import.meta.main) {
	const port = Number(process.env.PORT ?? 8000);
	const origin = process.env.KENDAMA_ORIGIN ?? `http://localhost:${port}`;
	const hosted = !!process.env.KENDAMA_ORIGIN;
	if (hosted && !/^https:\/\/[a-z0-9-]+\.exe\.xyz$/.test(origin))
		throw new Error("Expected a private exe.dev HTTPS origin.");
	const root = process.env.KENDAMA_DATA ?? join(homedir(), ".local", "share", "kendama-films");
	const guests = process.env.KENDAMA_GUESTS === "1";
	if (guests && (!hosted || !process.env.KENDAMA_DATA))
		throw new Error("Guests require a separate data directory and HTTPS proxy.");
	const invites = guests ? new Invites(root) : undefined;
	Bun.serve({
		port,
		hostname: hosted ? "0.0.0.0" : "127.0.0.1",
		maxRequestBodySize: limit,
		idleTimeout: 180,
		fetch: await handler({ origin, root, hosted, invites, key: process.env.OPENROUTER_API_KEY }),
	});
	console.log(`Film room: ${origin}`);
}
