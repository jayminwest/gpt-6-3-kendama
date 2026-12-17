#!/usr/bin/env bun
/**
 * Debt-marker scanner.
 *
 * Walks every TypeScript file under the configured scan roots (default:
 * `src/` and `scripts/`) and flags any TODO / FIXME / HACK / XXX marker
 * that is not paired with a tracker reference on the same line.
 *
 * Tracker regex patterns are sourced from `budgets/debt-markers-budget.json`
 * under the `trackerPatterns` key. Patterns are JavaScript regex sources,
 * matched case-insensitively. Defaults cover the
 * repo's seeds prefix, GitHub-style `#NNN` references, and any URL.
 *
 * Untracked markers must either be removed, paired with a tracker
 * reference, or — as an escape hatch — grandfathered in the budget's
 * `allowlist`. Each allowlist entry is a `path:line` string that must
 * match an existing untracked marker. The ratchet only goes DOWN: entries
 * should be removed as debt is paid off. This script never auto-edits its
 * own budget; loosening requires an explicit commit by a human.
 *
 * CLI:
 *   bun run scripts/check-debt-markers.ts                            # scan defaults
 *   bun run scripts/check-debt-markers.ts --budget P.json --root src --root scripts
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const SCRIPT_DIR = import.meta.dir;
const DEFAULT_REPO_ROOT = resolve(SCRIPT_DIR, "..");
const DEFAULT_BUDGET_PATH = resolve(SCRIPT_DIR, "..", "budgets", "debt-markers-budget.json");
const DEFAULT_SCAN_ROOTS = ["src", "scripts"] as const;
const EXTENSIONS = [".ts", ".tsx"] as const;
const EXCLUDE_DIR_SEGMENTS = ["node_modules", "__golden__"] as const;
const DEFAULT_EXCLUDE_PATH_PREFIXES: readonly string[] = [];
const SELF_EXCLUDE: ReadonlySet<string> = new Set([
	"scripts/check-debt-markers.ts",
	"scripts/check-debt-markers.test.ts",
]);

const MARKER_RE = /\b(TODO|FIXME|HACK|XXX)\b/;

export interface BudgetFile {
	trackerPatterns: string[];
	allowlist: string[];
}

export interface AllowlistEntry {
	path: string;
	line: number;
}

export interface Marker {
	path: string;
	line: number;
	marker: string;
	text: string;
}

export interface ScanOptions {
	repoRoot?: string;
	budgetPath?: string;
	scanRoots?: readonly string[];
	excludePathPrefixes?: readonly string[];
	selfExclude?: ReadonlySet<string>;
}

export interface ScanResult {
	untracked: Marker[];
	staleAllowlistEntries: string[];
	allowedSilenced: Marker[];
}

export function loadBudget(path: string): {
	trackerRegexes: RegExp[];
	allowlist: AllowlistEntry[];
	rawAllowlist: string[];
} {
	const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
	const patterns = raw.trackerPatterns;
	const allowlist = raw.allowlist;
	if (!Array.isArray(patterns)) {
		throw new Error(`${path}: "trackerPatterns" must be an array of regex source strings`);
	}
	const trackerRegexes: RegExp[] = [];
	for (const p of patterns) {
		if (typeof p !== "string") {
			throw new Error(`${path}: each trackerPatterns entry must be a string`);
		}
		trackerRegexes.push(new RegExp(p, "i"));
	}
	if (!Array.isArray(allowlist)) {
		throw new Error(`${path}: "allowlist" must be an array of "path:line" strings`);
	}
	const entries: AllowlistEntry[] = [];
	const rawAllowlist: string[] = [];
	for (const item of allowlist) {
		if (typeof item !== "string") {
			throw new Error(`${path}: allowlist entries must be strings ("path:line")`);
		}
		const idx = item.lastIndexOf(":");
		if (idx < 0) {
			throw new Error(`${path}: "${item}" is not formatted as "path:line"`);
		}
		const p = item.slice(0, idx);
		const lineNo = Number.parseInt(item.slice(idx + 1), 10);
		if (!p || !Number.isInteger(lineNo) || lineNo <= 0) {
			throw new Error(`${path}: "${item}" is not a valid "path:line" entry`);
		}
		entries.push({ path: p, line: lineNo });
		rawAllowlist.push(item);
	}
	return { trackerRegexes, allowlist: entries, rawAllowlist };
}

function* walk(dir: string): Generator<string> {
	if (!existsSync(dir)) return;
	for (const entry of readdirSync(dir)) {
		if ((EXCLUDE_DIR_SEGMENTS as readonly string[]).includes(entry)) continue;
		const full = join(dir, entry);
		const st = statSync(full);
		if (st.isDirectory()) {
			yield* walk(full);
		} else if (st.isFile()) {
			yield full;
		}
	}
}

function isTsFile(name: string): boolean {
	return EXTENSIONS.some((ext) => name.endsWith(ext));
}

function lineHasTracker(line: string, trackerRegexes: RegExp[]): boolean {
	for (const re of trackerRegexes) {
		if (re.test(line)) return true;
	}
	return false;
}

function tsFiles(
	repoRoot: string,
	roots: readonly string[],
	exclude: (rel: string) => boolean,
): { abs: string; rel: string }[] {
	const out: { abs: string; rel: string }[] = [];
	for (const r of roots) {
		for (const abs of walk(resolve(repoRoot, r))) {
			const rel = relative(repoRoot, abs).replaceAll("\\", "/");
			if (isTsFile(rel) && !exclude(rel)) out.push({ abs, rel });
		}
	}
	return out;
}

function untrackedMarkers(rel: string, content: string, trackerRegexes: RegExp[]): Marker[] {
	const out: Marker[] = [];
	content.split("\n").forEach((line, i) => {
		const match = line.match(MARKER_RE);
		if (!match || lineHasTracker(line, trackerRegexes)) return;
		out.push({ path: rel, line: i + 1, marker: match[1] ?? match[0], text: line.trim() });
	});
	return out;
}

export function scan(options: ScanOptions = {}): ScanResult {
	const repoRoot = options.repoRoot ?? DEFAULT_REPO_ROOT;
	const budgetPath = options.budgetPath ?? DEFAULT_BUDGET_PATH;
	const scanRoots = options.scanRoots ?? DEFAULT_SCAN_ROOTS;
	const excludePathPrefixes = options.excludePathPrefixes ?? DEFAULT_EXCLUDE_PATH_PREFIXES;
	const selfExclude = options.selfExclude ?? SELF_EXCLUDE;

	const { trackerRegexes, allowlist, rawAllowlist } = loadBudget(budgetPath);
	const allowSet = new Set(rawAllowlist);
	const matchedAllow = new Set<string>();

	const shouldExclude = (relPath: string): boolean =>
		selfExclude.has(relPath) || excludePathPrefixes.some((p) => relPath.startsWith(p));

	const untracked: Marker[] = [];
	const allowedSilenced: Marker[] = [];

	for (const { abs, rel } of tsFiles(repoRoot, scanRoots, shouldExclude)) {
		for (const marker of untrackedMarkers(rel, readFileSync(abs, "utf8"), trackerRegexes)) {
			const key = `${marker.path}:${marker.line}`;
			if (allowSet.has(key)) {
				matchedAllow.add(key);
				allowedSilenced.push(marker);
			} else {
				untracked.push(marker);
			}
		}
	}

	const staleAllowlistEntries: string[] = [];
	for (const entry of allowlist) {
		const key = `${entry.path}:${entry.line}`;
		if (!matchedAllow.has(key)) staleAllowlistEntries.push(key);
	}

	return { untracked, staleAllowlistEntries, allowedSilenced };
}

interface ParsedArgs {
	budgetPath?: string;
	repoRoot?: string;
	scanRoots: string[];
}

function parseArgs(argv: readonly string[]): ParsedArgs {
	const out: ParsedArgs = { scanRoots: [] };
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (a === "--budget") {
			out.budgetPath = argv[++i];
		} else if (a === "--root") {
			const v = argv[++i];
			if (v) out.scanRoots.push(v);
		} else if (a === "--repo-root") {
			out.repoRoot = argv[++i];
		}
	}
	return out;
}

function main(): void {
	const args = parseArgs(process.argv.slice(2));
	const options: ScanOptions = {};
	if (args.budgetPath) options.budgetPath = resolve(args.budgetPath);
	if (args.repoRoot) options.repoRoot = resolve(args.repoRoot);
	if (args.scanRoots.length > 0) options.scanRoots = args.scanRoots;

	const { untracked, staleAllowlistEntries } = scan(options);

	if (staleAllowlistEntries.length > 0) {
		console.error("debt-markers allowlist has entries that no longer match an untracked marker:");
		for (const k of staleAllowlistEntries) console.error(`  - ${k}`);
		console.error("Remove these entries — the ratchet only goes down.");
		console.error("");
	}

	if (untracked.length > 0) {
		console.error("Untracked debt markers found:");
		for (const m of untracked) {
			console.error(`  ${m.path}:${m.line}  ${m.marker}: ${m.text}`);
		}
		console.error("");
		console.error(
			"Pair each marker with a tracker reference on the same line, remove it, " +
				"or — only with justification — add it to the budget's allowlist.",
		);
		process.exit(1);
	}

	if (staleAllowlistEntries.length > 0) process.exit(1);

	console.log("Debt-marker guard ok.");
}

if (import.meta.main) main();
