import { describe, expect, test } from "bun:test";
import { debug, EXIT, fail, type Io, info, makeCtx } from "./output.ts";

function ctxWith(flags: { json?: boolean; quiet?: boolean; verbose?: boolean }) {
	const io: Io & { err: string; out: string } = {
		out: "",
		err: "",
		color: false,
		stdout: (t) => {
			io.out += t;
		},
		stderr: (t) => {
			io.err += t;
		},
	};
	const ctx = makeCtx(io, { json: false, quiet: false, verbose: false, ...flags });
	return { io, ctx };
}

describe("info", () => {
	test("writes to stderr", () => {
		const { io, ctx } = ctxWith({});
		info(ctx, "working");
		expect(io.err).toBe("working\n");
	});

	test("is silenced by --quiet and --json", () => {
		for (const flags of [{ quiet: true }, { json: true }]) {
			const { io, ctx } = ctxWith(flags);
			info(ctx, "working");
			expect(io.err).toBe("");
		}
	});
});

describe("debug", () => {
	test("writes only with --verbose", () => {
		const quiet = ctxWith({});
		debug(quiet.ctx, "detail");
		expect(quiet.io.err).toBe("");
		const loud = ctxWith({ verbose: true });
		debug(loud.ctx, "detail");
		expect(loud.io.err).toBe("detail\n");
	});
});

describe("fail", () => {
	test("reports an untyped error as internal with exit 1", () => {
		const { io, ctx } = ctxWith({ json: true });
		expect(fail(ctx, "boom")).toBe(EXIT.error);
		expect(JSON.parse(io.out)).toMatchObject({ success: false, code: "internal", error: "boom" });
	});

	test("prints a caller hint after the message", () => {
		const { io, ctx } = ctxWith({});
		fail(ctx, new Error("bad"), "try again");
		expect(io.err).toBe("✗ bad\n  try again\n");
	});
});
