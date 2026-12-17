import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Invites } from "./invites.ts";
import { handler } from "./server.ts";
import { Sponsors } from "./sponsor.ts";

const host = "guest.example.exe.xyz";
const origin = `https://${host}`;
const day = 86400000;

test("sponsorship funds exactly one pass without disclosing a key or granting media access", async () => {
	const root = mkdtempSync(join(tmpdir(), "fund-test-"));
	const passes = new Invites(root);
	const fake = async (_url: unknown, _init?: RequestInit) =>
		Response.json({ key: "not-a-real-key" });
	const sponsors = new Sponsors(passes, origin, fake as typeof fetch);
	try {
		const pass = passes.create();
		const other = passes.create();
		const start = async (code: string) =>
			await sponsors.route(
				new Request(`${origin}/sponsor`, {
					method: "POST",
					headers: { "content-length": "43" },
					body: code,
				}),
			);
		expect((await start(pass.code))?.status).toBe(410);
		const ticket = passes.sponsor(pass.id);
		const redirect = await start(ticket);
		if (!redirect) throw new Error("Expected sponsor consent URL");
		const auth = new URL(((await redirect.json()) as { url: string }).url);
		expect(auth.origin).toBe("https://openrouter.ai");
		expect(auth.searchParams.get("limit")).toBe("2.00");
		expect(auth.searchParams.get("callback_url")).toBe(`${origin}/sponsored`);
		expect((await start(ticket))?.status).toBe(410);
		const callback = `${origin}/sponsored?code=test&state=${auth.searchParams.get("state")}`;
		expect((await sponsors.route(new Request(callback)))?.status).toBe(410);
		const cookie = redirect.headers.get("set-cookie")?.split(";")[0] ?? "";
		const req = new Request(callback, { headers: { cookie } });
		const done = await sponsors.route(req);
		expect(done?.status).toBe(303);
		expect(await done?.text()).not.toContain("not-a-real-key");
		expect(passes.identify(req)).toBeUndefined();
		expect(sponsors.forUser(`guest:${pass.id}`)?.ask).toBeFunction();
		expect(sponsors.forUser(`guest:${other.id}`)).toBeUndefined();
		passes.revoke(pass.id);
		sponsors.sweep();
		expect(sponsors.forUser(`guest:${pass.id}`)).toBeUndefined();
	} finally {
		passes.close();
		rmSync(root, { recursive: true, force: true });
	}
});
test("guest access starts on explicit acceptance, survives a restart, and can be withdrawn", async () => {
	const root = mkdtempSync(join(tmpdir(), "guest-tests-"));
	let now = Date.now();
	const passes = new Invites(root, () => now);
	const operator = new Invites(root, () => now);
	try {
		const serve = await handler({
			root,
			hosted: true,
			origin,
			invites: passes,
			key: "not-available-to-guests",
		});
		const get = (path: string, cookie = "") =>
			serve(
				new Request(origin + path, {
					headers: { "x-forwarded-host": host, "x-exedev-userid": "unused", cookie },
				}),
			);
		const claim = (body: string) =>
			serve(
				new Request(`${origin}/claim`, {
					method: "POST",
					body,
					headers: {
						"x-forwarded-host": host,
						origin,
						"x-film-room": "1",
						"content-length": String(body.length),
					},
				}),
			);
		const invitation = operator.create();
		expect(await (await get("/invite")).text()).toContain("Accept invite");
		expect((await get("/invite.js")).status).toBe(200);
		expect((await get("/api")).status).toBe(401);
		expect((await get("/studio.js")).status).toBe(401);
		expect((await claim("")).status).toBe(400);
		const results = await Promise.all([claim(invitation.code), claim(invitation.code)]);
		expect(results.map((r) => r.status).sort()).toEqual([204, 410]);
		const session = results.find((r) => r.ok)?.headers.get("set-cookie") ?? "";
		expect(session).toContain("Secure; HttpOnly; SameSite=Lax");
		const cookie = session.split(";")[0] ?? "";
		expect(await (await get("/api", cookie)).json()).toEqual({ sessions: [], connected: false });
		expect((await get("/invite", cookie)).status).toBe(303);
		expect(operator.list()).toMatchObject([{ id: invitation.id, accepted: 1 }]);
		const fresh = new Invites(root, () => now);
		expect(fresh.identify(new Request(origin, { headers: { cookie } }))).toBe(invitation.id);
		fresh.close();
		const next = operator.create();
		now += 4 * day;
		expect((await claim(next.code)).status).toBe(410);
		expect(operator.revoke(invitation.id)).toBe(true);
		expect((await get("/api", cookie)).status).toBe(401);
		const last = await claim(operator.create().code);
		now += 31 * day;
		expect((await get("/api", last.headers.get("set-cookie") ?? "")).status).toBe(401);
	} finally {
		passes.close();
		operator.close();
		rmSync(root, { recursive: true, force: true });
	}
});
