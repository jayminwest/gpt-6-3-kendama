import { Database } from "bun:sqlite";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

const day = 86400000;
const cookie = "__Host-film-room";
const fresh = () => randomBytes(32).toString("base64url");
const digest = (value: string) => createHash("sha256").update(value).digest("hex");

/** A separate guest-only database. Claim and rotation are one atomic update across processes. */
export class Invites {
	private db: Database;
	constructor(
		root: string,
		private now = Date.now,
	) {
		mkdirSync(root, { recursive: true, mode: 0o700 });
		this.db = new Database(join(root, "invites.sqlite"), { create: true, strict: true });
		this.db.run(`CREATE TABLE IF NOT EXISTS passes (
 id TEXT PRIMARY KEY, invitation TEXT UNIQUE, browser TEXT UNIQUE, expires INTEGER NOT NULL, sponsor TEXT UNIQUE)`);
	}
	create() {
		const id = randomBytes(8).toString("hex");
		const code = fresh();
		const expires = this.now() + 3 * day;
		this.db.run("INSERT INTO passes (id,invitation,expires) VALUES (?,?,?)", [
			id,
			digest(code),
			expires,
		]);
		return { id, code, expires: new Date(expires).toISOString() };
	}
	sponsor(id: string) {
		const code = fresh();
		if (
			this.db.run("UPDATE passes SET sponsor=? WHERE id=? AND expires>?", [
				digest(code),
				id,
				this.now(),
			]).changes !== 1
		)
			throw new Error("Pass not found or expired.");
		return code;
	}
	consumeSponsor(code: string) {
		return this.db
			.query<{ id: string }, [string, number]>(
				"UPDATE passes SET sponsor=NULL WHERE sponsor=? AND expires>? RETURNING id",
			)
			.get(digest(code), this.now())?.id;
	}
	active(id: string) {
		return !!this.db.query("SELECT 1 FROM passes WHERE id=? AND expires>?").get(id, this.now());
	}
	list() {
		return this.db
			.query(
				"SELECT id, browser IS NOT NULL AS accepted, datetime(expires/1000, 'unixepoch') AS expires_utc FROM passes",
			)
			.all();
	}
	revoke(id: string) {
		return this.db.run("DELETE FROM passes WHERE id=?", [id]).changes === 1;
	}
	identify(req: Request) {
		const token = new Bun.CookieMap(req.headers.get("cookie") ?? "").get(cookie);
		if (!token) return undefined;
		return this.db
			.query<{ id: string }, [string, number]>(
				"SELECT id FROM passes WHERE browser=? AND expires>?",
			)
			.get(digest(token), this.now())?.id;
	}
	async claim(req: Request) {
		if (Number(req.headers.get("content-length")) !== 43)
			return new Response("Invalid invitation", { status: 400 });
		const code = await req.text();
		const token = fresh();
		const now = this.now();
		const accepted = this.db.run(
			"UPDATE passes SET browser=?, invitation=NULL, expires=? WHERE invitation=? AND expires>?",
			[digest(token), now + 30 * day, digest(code), now],
		);
		if (!accepted.changes)
			return new Response("Invite already used, expired or revoked.", { status: 410 });
		return new Response(null, {
			status: 204,
			headers: {
				"Set-Cookie": `${cookie}=${token}; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000`,
			},
		});
	}
	close() {
		this.db.close();
	}
}

/** Only these public files and the deliberate POST are reachable before acceptance. */
export function guestGate(req: Request, invites: Invites): string | Response | Promise<Response> {
	const path = new URL(req.url).pathname;
	if (req.method === "POST" && path === "/claim") return invites.claim(req);
	const id = invites.identify(req);
	if (req.method === "GET") {
		if (path === "/invite" && id)
			return new Response(null, { status: 303, headers: { location: "/#studio" } });
		if (path === "/invite.js" || path === "/studio.css" || path === "/mark.svg")
			return new Response(Bun.file(join(import.meta.dir, path.slice(1))));
		if (path === "/invite" || (path === "/" && !id))
			return new Response(Bun.file(join(import.meta.dir, "invite.html")));
	}
	return id
		? `guest:${id}`
		: Response.json({ error: "A private invite is required." }, { status: 401 });
}

if (import.meta.main) {
	const [command, id] = process.argv.slice(2);
	const root = process.env.KENDAMA_DATA;
	const origin = process.env.KENDAMA_ORIGIN;
	if (!root || !origin || process.env.KENDAMA_GUESTS !== "1")
		throw new Error("Use the guest VM invite command.");
	const invites = new Invites(root);
	if (command === "create") {
		const { code, ...info } = invites.create();
		console.log(JSON.stringify({ ...info, url: `${origin}/invite#${code}` }));
	} else if (command === "sponsor" && id) console.log(`${origin}/sponsor#${invites.sponsor(id)}`);
	else if (command === "list") console.log(JSON.stringify(invites.list()));
	else if (command === "revoke" && id && invites.revoke(id)) console.log("Access revoked.");
	else throw new Error("Use create, list, sponsor <id> or revoke <id>.");
	invites.close();
}
