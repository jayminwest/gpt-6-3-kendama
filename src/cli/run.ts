/**
 * Argv in, exit code out. All IO goes through `Io`, so tests drive the whole
 * CLI in-process. Add a command: write src/cli/commands/<name>.ts exporting
 * `register`, then list it in COMMANDS.
 */

import { Command, CommanderError, type Help } from "commander";
import { VERSION } from "../index.ts";
import { register as coach } from "./commands/coach.ts";
import { type Ctx, EXIT, emit, fail, type Io, makeCtx, type Output, UsageError } from "./output.ts";

const NAME = "gpt-6-3-kendama";
const TAGLINE =
	"Turn a kendama clip into a slow-motion coaching film with GPT-6.3 Astra and local video processing.";
const COL = 20;

type Action = <A extends unknown[]>(
	command: string,
	handler: (...args: A) => Output | Promise<Output>,
) => (...args: A) => Promise<void>;

export type Register = (program: Command, action: Action) => void;

const COMMANDS: readonly Register[] = [coach];

export async function run(argv: string[], io: Io): Promise<number> {
	const ctx = makeCtx(io, {
		json: argv.includes("--json"),
		quiet: argv.includes("-q") || argv.includes("--quiet"),
		verbose: argv.includes("--verbose"),
	});
	const positional = argv.filter((a) => !a.startsWith("-"));
	if (positional.length === 0 && (argv.includes("-v") || argv.includes("--version"))) {
		return printVersion(ctx);
	}

	let exit: number = EXIT.ok;
	const action: Action =
		(command, handler) =>
		async (...args) => {
			ctx.command = command;
			try {
				exit = emit(ctx, await handler(...args));
			} catch (err) {
				exit = fail(ctx, err);
			}
		};

	const program = buildProgram(ctx);
	for (const register of COMMANDS) register(program, action);
	if (positional.length === 0 && !argv.includes("-h") && !argv.includes("--help")) {
		io.stdout(program.helpInformation());
		return EXIT.ok;
	}

	try {
		await program.parseAsync(argv, { from: "user" });
	} catch (err) {
		if (!(err instanceof CommanderError)) return fail(ctx, err);
		if (err.code === "commander.helpDisplayed" || err.code === "commander.version") return EXIT.ok;
		return fail(ctx, new UsageError(err.message.replace(/^error: /, "")), `run '${NAME} --help'`);
	}
	return exit;
}

function printVersion(ctx: Ctx): number {
	if (!ctx.json) {
		ctx.io.stdout(`${VERSION}\n`);
		return EXIT.ok;
	}
	ctx.command = "version";
	return emit(ctx, {
		data: {
			name: NAME,
			version: VERSION,
			runtime: "bun",
			platform: `${process.platform}-${process.arch}`,
		},
		human: "",
	});
}

function buildProgram(ctx: Ctx): Command {
	return new Command(NAME)
		.description(TAGLINE)
		.option("--json", "Machine-readable JSON output")
		.option("-q, --quiet", "Silence progress and confirmations")
		.option("--verbose", "Extra diagnostics on stderr")
		.option("-v, --version", "Print the version")
		.helpOption("-h, --help", "Show help")
		.addHelpCommand(false)
		.showSuggestionAfterError(true)
		.exitOverride()
		.configureOutput({
			writeOut: (s) => ctx.io.stdout(s),
			writeErr: (s) => ctx.io.stderr(s),
			outputError: () => {},
		})
		.configureHelp({ formatHelp: (cmd, helper) => formatHelp(ctx, cmd, helper) });
}

/** Help screen: tool name and version first, then aligned sections. */
function formatHelp(ctx: Ctx, cmd: Command, helper: Help): string {
	const s = ctx.style;
	const row = (term: string, desc: string, paint: (t: string) => string) =>
		`  ${paint(term)}${" ".repeat(Math.max(2, COL - 2 - term.length))}${desc}`;
	const lines: string[] = [];
	if (cmd.parent) lines.push(cmd.description(), "");
	else lines.push(`${s.bold(NAME)} ${s.dim(`v${VERSION}`)} — ${TAGLINE}`, "");
	lines.push(`Usage: ${helper.commandUsage(cmd)}`, "");

	const args = helper.visibleArguments(cmd);
	if (args.length > 0) {
		lines.push("Arguments:");
		for (const a of args)
			lines.push(row(helper.argumentTerm(a), helper.argumentDescription(a), s.dim));
	}
	const commands = helper.visibleCommands(cmd);
	if (commands.length > 0) {
		lines.push("Commands:");
		for (const c of commands) {
			lines.push(row(helper.subcommandTerm(c), helper.subcommandDescription(c), s.green));
		}
	}
	lines.push("Options:");
	for (const o of helper.visibleOptions(cmd)) {
		lines.push(row(helper.optionTerm(o), helper.optionDescription(o), s.dim));
	}
	if (!cmd.parent) lines.push(`Run '${NAME} <command> --help' for command-specific help.`);
	return `${lines.join("\n")}\n`;
}
