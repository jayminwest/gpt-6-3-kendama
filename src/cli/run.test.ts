import { describe, expect, test } from "bun:test";
import { VERSION } from "../index.ts";
import { EXIT, type Io } from "./output.ts";
import { run } from "./run.ts";

function capture(): Io & { out: string; err: string } {
	const io = {
		out: "",
		err: "",
		color: false,
		stdout: (t: string) => {
			io.out += t;
		},
		stderr: (t: string) => {
			io.err += t;
		},
	};
	return io;
}

async function cli(...argv: string[]) {
	const io = capture();
	const code = await run(argv, io);
	return { code, out: io.out, err: io.err };
}

describe("run", () => {
	test("prints help with no arguments", async () => {
		const r = await cli();
		expect(r.code).toBe(EXIT.ok);
		expect(r.out).toContain(`v${VERSION}`);
		expect(r.out).toContain("coach");
	});

	test("prints help for --help", async () => {
		const r = await cli("--help");
		expect(r.code).toBe(EXIT.ok);
		expect(r.out).toContain("Commands:");
	});

	test("prints command help", async () => {
		const r = await cli("coach", "--help");
		expect(r.code).toBe(EXIT.ok);
		expect(r.out).toContain("Arguments:");
	});

	test("prints bare semver for -v", async () => {
		expect((await cli("-v")).out).toBe(`${VERSION}\n`);
	});

	test("prints version metadata for --version --json", async () => {
		const doc = JSON.parse((await cli("--version", "--json")).out);
		expect(doc).toMatchObject({ success: true, command: "version", version: VERSION });
	});

	test("rejects unbounded frame requests before opening media", async () => {
		const r = await cli("coach", "missing.mov", "--frames", "97");
		expect(r.code).toBe(EXIT.invalid);
		expect(r.err).toContain("frame budget");
	});

	test("maps a typed error to its exit code and stderr", async () => {
		const r = await cli("coach", "missing.mov", "--offline");
		expect(r.code).toBe(EXIT.notFound);
		expect(r.out).toBe("");
		expect(r.err).toContain("✗ No clip");
	});

	test("puts JSON errors on stdout with a code", async () => {
		const r = await cli("coach", "unused.mov", "--start", "invalid", "--json");
		expect(r.code).toBe(EXIT.invalid);
		expect(JSON.parse(r.out)).toMatchObject({ success: false, command: "coach", code: "invalid" });
	});

	test("treats an unknown command as a usage error", async () => {
		const r = await cli("helo");
		expect(r.code).toBe(EXIT.usage);
		expect(r.err).toContain("unknown command");
	});

	test("treats an unknown option as a usage error in JSON", async () => {
		const r = await cli("coach", "--nope", "--json");
		expect(r.code).toBe(EXIT.usage);
		expect(JSON.parse(r.out)).toMatchObject({ success: false, code: "usage" });
	});
});
