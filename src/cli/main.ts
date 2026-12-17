#!/usr/bin/env bun
import { run } from "./run.ts";

// `gpt-6-3-kendama ... | head` closes stdout early; that is success, not a crash.
process.stdout.on("error", (err: NodeJS.ErrnoException) => {
	if (err.code === "EPIPE") process.exit(0);
	throw err;
});

const color =
	!process.env.NO_COLOR &&
	(Boolean(process.env.FORCE_COLOR && process.env.FORCE_COLOR !== "0") || process.stdout.isTTY);

process.exitCode = await run(process.argv.slice(2), {
	stdout: (text) => process.stdout.write(text),
	stderr: (text) => process.stderr.write(text),
	color: Boolean(color),
});
