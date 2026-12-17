/**
 * The CLI output contract (docs/cli.md). Commands return data; this module
 * alone decides how it reaches the terminal:
 *   - human mode: text on stdout, `✗ message` + hint on stderr
 *   - --json: exactly one envelope document on stdout, errors included
 */

import { Chalk, type ChalkInstance } from "chalk";
import { AppError, type ErrorCode } from "../index.ts";

/** Stable exit codes. Scripts and agents branch on these; never renumber. */
export const EXIT = { ok: 0, error: 1, usage: 2, notFound: 3, conflict: 4, invalid: 5 } as const;

const EXIT_BY_CODE: Record<ErrorCode, number> = {
	not_found: EXIT.notFound,
	conflict: EXIT.conflict,
	invalid: EXIT.invalid,
};

export interface Io {
	stdout(text: string): void;
	stderr(text: string): void;
	color: boolean;
}

export interface Ctx {
	io: Io;
	command: string;
	json: boolean;
	quiet: boolean;
	verbose: boolean;
	style: ChalkInstance;
}

export function makeCtx(io: Io, flags: { json: boolean; quiet: boolean; verbose: boolean }): Ctx {
	const level = io.color && !flags.json ? 1 : 0;
	return { io, command: "", ...flags, style: new Chalk({ level }) };
}

/** A command's result: `data` for --json, `human` for the terminal. */
export interface Output {
	data: Record<string, unknown>;
	human: string;
}

export function emit(ctx: Ctx, out: Output): number {
	if (ctx.json) writeJson(ctx, { success: true, command: ctx.command, ...out.data });
	else if (out.human !== "") ctx.io.stdout(`${out.human}\n`);
	return EXIT.ok;
}

/** Progress and confirmations; --quiet and --json silence them. */
export function info(ctx: Ctx, message: string): void {
	if (!ctx.quiet && !ctx.json) ctx.io.stderr(`${message}\n`);
}

/** Diagnostics shown only with --verbose. */
export function debug(ctx: Ctx, message: string): void {
	if (ctx.verbose) ctx.io.stderr(`${ctx.style.dim(message)}\n`);
}

export class UsageError extends Error {}

type Failure = { code: string; message: string; hint: string | undefined; exit: number };

function classify(err: unknown): Failure {
	if (err instanceof AppError) {
		return { code: err.code, message: err.message, hint: err.hint, exit: EXIT_BY_CODE[err.code] };
	}
	if (err instanceof UsageError) {
		return { code: "usage", message: err.message, hint: undefined, exit: EXIT.usage };
	}
	const message = err instanceof Error ? err.message : String(err);
	return { code: "internal", message, hint: undefined, exit: EXIT.error };
}

export function fail(ctx: Ctx, err: unknown, hint?: string): number {
	const f = classify(err);
	const fullHint = f.hint ?? hint;
	if (ctx.json) {
		writeJson(ctx, {
			success: false,
			command: ctx.command,
			error: f.message,
			code: f.code,
			...(fullHint ? { hint: fullHint } : {}),
		});
	} else {
		ctx.io.stderr(`${ctx.style.red("✗")} ${f.message}\n`);
		if (fullHint) ctx.io.stderr(`  ${ctx.style.dim(fullHint)}\n`);
	}
	return f.exit;
}

function writeJson(ctx: Ctx, doc: Record<string, unknown>): void {
	ctx.io.stdout(`${JSON.stringify(doc, null, 2)}\n`);
}
