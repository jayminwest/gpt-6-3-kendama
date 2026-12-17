import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { Access } from "./access.ts";
import type { Invites } from "./invites.ts";

const cookie = "__Host-film-sponsor";
/** The operator can fund a pass but never obtains a guest cookie. Guests can only invoke coaching. */
export class Sponsors {
	private pending = new Map<string, { id: string; access: Access; until: number }>();
	private funded = new Map<string, Access>();
	constructor(
		private passes: Invites,
		private origin: string,
		private exchange = fetch,
	) {}
	forUser(user: string) {
		return this.funded.get(user);
	}
	sweep() {
		for (const [nonce, p] of this.pending) if (p.until < Date.now()) this.pending.delete(nonce);
		for (const [user, access] of this.funded)
			if (!this.passes.active(user.slice(6))) {
				access.disconnect();
				this.funded.delete(user);
			}
	}
	route(req: Request) {
		const url = new URL(req.url);
		if (url.pathname === "/sponsor" && req.method === "GET")
			return new Response(Bun.file(join(import.meta.dir, "invite.html")));
		if (url.pathname === "/sponsor" && req.method === "POST") return this.start(req);
		if (url.pathname === "/sponsored" && req.method === "GET") return this.finish(req, url);
		return undefined;
	}
	private async start(req: Request) {
		if (Number(req.headers.get("content-length")) !== 43)
			return new Response(null, { status: 400 });
		const id = this.passes.consumeSponsor(await req.text());
		if (!id) return new Response(null, { status: 410 });
		const nonce = randomBytes(32).toString("base64url");
		const access = new Access(this.origin, this.exchange);
		this.pending.set(nonce, { id, access, until: Date.now() + 600000 });
		return Response.json(
			{ url: access.connect(true) },
			{
				headers: {
					"set-cookie": `${cookie}=${nonce}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=600`,
				},
			},
		);
	}
	private async finish(req: Request, url: URL) {
		const nonce = new Bun.CookieMap(req.headers.get("cookie") ?? "").get(cookie) ?? "";
		const flow = this.pending.get(nonce);
		if (!flow || flow.until <= Date.now() || !this.passes.active(flow.id))
			return new Response("Sponsorship expired.", { status: 410 });
		await flow.access.authorize(url.searchParams);
		this.pending.delete(nonce);
		this.funded.set(`guest:${flow.id}`, flow.access);
		return new Response(null, {
			status: 303,
			headers: {
				location: "/sponsor#approved",
				"set-cookie": `${cookie}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`,
			},
		});
	}
}
