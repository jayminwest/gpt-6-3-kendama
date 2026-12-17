#!/usr/bin/env bun
/**
 * Per-file size guard.
 *
 * Production `.ts`/`.tsx` files count non-blank, non-comment SLOC against
 * `threshold` (with an absolute ceiling of `hardCap`). Test files
 * (`.test.ts`, `.test.tsx`, `.spec.ts`, `.spec.tsx`, or under `__tests__/`)
 * count raw lines against `testThreshold`.
 *
 * Files over their default need a `{ limit, reason }` entry in
 * `budgets/file-size-budgets.json`. The ratchet only goes down; adding or
 * raising an entry requires human review. Stale entries fail.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const SCRIPT_DIR = import.meta.dir;
const DEFAULT_REPO_ROOT = resolve(SCRIPT_DIR, "..");
const DEFAULT_BUDGETS_PATH = resolve(SCRIPT_DIR, "..", "budgets", "file-size-budgets.json");
const DEFAULT_SCAN_ROOTS = ["src", "scripts"] as const;
const EXTENSIONS = [".ts", ".tsx"] as const;
const EXCLUDE_DIR_SEGMENTS = ["node_modules", "__golden__"] as const;
const DEFAULT_EXCLUDE_PATH_PREFIXES: readonly string[] = [];

export interface BudgetEntry {
	limit: number;
	reason: string;
}

export interface BudgetsFile {
	threshold: number;
	hardCap: number;
	testThreshold: number;
	budgets: Record<string, BudgetEntry>;
}

export interface ScanOptions {
	repoRoot?: string;
	budgetsPath?: string;
	scanRoots?: readonly string[];
	excludePathPrefixes?: readonly string[];
}

export interface Failure {
	path: string;
	lines: number;
	budget: number;
	reason: string;
}

export interface ScanResult {
	failures: Failure[];
	staleBudgetEntries: string[];
}

function positiveInt(raw: Record<string, unknown>, key: string, path: string): number {
	const value = raw[key];
	if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
		throw new Error(`${path}: "${key}" must be a positive integer`);
	}
	return value;
}

function parseBudgetEntry(path: string, file: string, value: unknown): BudgetEntry {
	if (value === null || typeof value !== "object" || Array.isArray(value)) {
		throw new Error(`${path}: budgets["${file}"] must be { limit, reason }`);
	}
	const entry = value as Record<string, unknown>;
	const limit = entry.limit;
	if (typeof limit !== "number" || !Number.isInteger(limit) || limit <= 0) {
		throw new Error(`${path}: budgets["${file}"].limit must be a positive integer`);
	}
	const reason = typeof entry.reason === "string" ? entry.reason.trim() : "";
	if (reason.length === 0) {
		throw new Error(`${path}: budgets["${file}"].reason must be a non-empty string`);
	}
	return { limit, reason };
}

export function loadBudgets(path: string): BudgetsFile {
	const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
	const threshold = positiveInt(raw, "threshold", path);
	const hardCap = positiveInt(raw, "hardCap", path);
	const testThreshold = positiveInt(raw, "testThreshold", path);
	if (hardCap < threshold) {
		throw new Error(`${path}: "hardCap" (${hardCap}) must be >= "threshold" (${threshold})`);
	}
	const budgets = raw.budgets;
	if (budgets === null || typeof budgets !== "object" || Array.isArray(budgets)) {
		throw new Error(`${path}: "budgets" must be an object`);
	}
	const normalized: Record<string, BudgetEntry> = {};
	for (const [file, value] of Object.entries(budgets)) {
		normalized[file] = parseBudgetEntry(path, file, value);
	}
	return { threshold, hardCap, testThreshold, budgets: normalized };
}

export function isTestFile(relPath: string): boolean {
	if (relPath.split("/").includes("__tests__")) return true;
	return (
		relPath.endsWith(".test.ts") ||
		relPath.endsWith(".test.tsx") ||
		relPath.endsWith(".spec.ts") ||
		relPath.endsWith(".spec.tsx")
	);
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

export function countLines(filePath: string): number {
	const buf = readFileSync(filePath);
	if (buf.length === 0) return 0;
	let count = 0;
	for (let i = 0; i < buf.length; i++) {
		if (buf[i] === 0x0a) count++;
	}
	if (buf[buf.length - 1] !== 0x0a) count++;
	return count;
}

type Mode = "code" | "block" | "single" | "double" | "template";

interface ScanState {
	src: string;
	i: number;
	mode: Mode;
	exprDepths: number[];
	braceDepth: number;
	lineHasCode: boolean;
	sloc: number;
}

function flush(s: ScanState): void {
	if (s.lineHasCode) {
		s.sloc++;
		s.lineHasCode = false;
	}
}

function stepQuote(s: ScanState, quote: string): void {
	const ch = s.src[s.i];
	if (ch === "\\" && s.i + 1 < s.src.length) {
		const nl = s.src[s.i + 1] === "\n";
		s.lineHasCode = true;
		s.i += 2;
		if (nl) flush(s);
		return;
	}
	s.i++;
	if (ch === "\n") {
		flush(s);
	} else if (ch === quote) {
		s.lineHasCode = true;
		s.mode = "code";
	} else if (ch !== " " && ch !== "\t" && ch !== "\r") {
		s.lineHasCode = true;
	}
}

function stepTemplate(s: ScanState): void {
	const ch = s.src[s.i];
	if (ch === "\\" && s.i + 1 < s.src.length) {
		const nl = s.src[s.i + 1] === "\n";
		s.lineHasCode = true;
		s.i += 2;
		if (nl) flush(s);
		return;
	}
	if (ch === "$" && s.src[s.i + 1] === "{") {
		s.lineHasCode = true;
		s.exprDepths.push(s.braceDepth);
		s.braceDepth++;
		s.i += 2;
		s.mode = "code";
		return;
	}
	stepQuote(s, "`");
}

function stepBlock(s: ScanState): void {
	if (s.src[s.i] === "*" && s.src[s.i + 1] === "/") {
		s.i += 2;
		s.mode = "code";
		return;
	}
	const nl = s.src[s.i] === "\n";
	s.i++;
	if (nl) flush(s);
}

function startComment(s: ScanState): boolean {
	const ch = s.src[s.i];
	const next = s.src[s.i + 1];
	if (ch === "/" && next === "/") {
		while (s.i < s.src.length && s.src[s.i] !== "\n") s.i++;
		return true;
	}
	if (ch === "/" && next === "*") {
		s.i += 2;
		s.mode = "block";
		return true;
	}
	return false;
}

function quoteMode(ch: string | undefined): Mode | undefined {
	if (ch === "'") return "single";
	if (ch === '"') return "double";
	if (ch === "`") return "template";
	return undefined;
}

function onCloseBrace(s: ScanState): void {
	s.lineHasCode = true;
	s.braceDepth = Math.max(0, s.braceDepth - 1);
	if (s.exprDepths.at(-1) === s.braceDepth) {
		s.exprDepths.pop();
		s.mode = "template";
	}
}

function stepCode(s: ScanState): void {
	if (startComment(s)) return;
	const ch = s.src[s.i];
	s.i++;
	if (ch === "\n") {
		flush(s);
		return;
	}
	if (ch === " " || ch === "\t" || ch === "\r") return;
	const quote = quoteMode(ch);
	if (quote) {
		s.lineHasCode = true;
		s.mode = quote;
	} else if (ch === "{") {
		s.lineHasCode = true;
		s.braceDepth++;
	} else if (ch === "}") {
		onCloseBrace(s);
	} else {
		s.lineHasCode = true;
	}
}

export function countSloc(source: string): number {
	const s: ScanState = {
		src: source,
		i: 0,
		mode: "code",
		exprDepths: [],
		braceDepth: 0,
		lineHasCode: false,
		sloc: 0,
	};
	while (s.i < s.src.length) {
		if (s.mode === "code") stepCode(s);
		else if (s.mode === "block") stepBlock(s);
		else if (s.mode === "single") stepQuote(s, "'");
		else if (s.mode === "double") stepQuote(s, '"');
		else stepTemplate(s);
	}
	flush(s);
	return s.sloc;
}

function isTsFile(name: string): boolean {
	return EXTENSIONS.some((ext) => name.endsWith(ext));
}

function tsFiles(
	repoRoot: string,
	roots: readonly string[],
	excludePrefixes: readonly string[],
): { abs: string; rel: string }[] {
	const out: { abs: string; rel: string }[] = [];
	for (const r of roots) {
		for (const abs of walk(resolve(repoRoot, r))) {
			const rel = relative(repoRoot, abs).replaceAll("\\", "/");
			if (isTsFile(rel) && !excludePrefixes.some((p) => rel.startsWith(p))) out.push({ abs, rel });
		}
	}
	return out;
}

function checkFile(
	path: string,
	count: number,
	isTest: boolean,
	explicit: BudgetEntry | undefined,
	cfg: BudgetsFile,
): Failure | undefined {
	const defaultLimit = isTest ? cfg.testThreshold : cfg.threshold;
	const unit = isTest ? "lines" : "SLOC";
	if (explicit !== undefined) {
		if (!isTest && explicit.limit > cfg.hardCap) {
			return {
				path,
				lines: count,
				budget: cfg.hardCap,
				reason: `budget ${explicit.limit} exceeds hardCap (${cfg.hardCap} SLOC)`,
			};
		}
		if (count <= explicit.limit) return undefined;
		return {
			path,
			lines: count,
			budget: explicit.limit,
			reason: `exceeds budget (${count} > ${explicit.limit} ${unit}); extract a cohesive module`,
		};
	}
	if (count <= defaultLimit) return undefined;
	return {
		path,
		lines: count,
		budget: defaultLimit,
		reason: `exceeds default limit (${count} > ${defaultLimit} ${unit}); extract a cohesive module`,
	};
}

export function scan(options: ScanOptions = {}): ScanResult {
	const repoRoot = options.repoRoot ?? DEFAULT_REPO_ROOT;
	const budgetsPath = options.budgetsPath ?? DEFAULT_BUDGETS_PATH;
	const scanRoots = options.scanRoots ?? DEFAULT_SCAN_ROOTS;
	const excludePathPrefixes = options.excludePathPrefixes ?? DEFAULT_EXCLUDE_PATH_PREFIXES;

	const cfg = loadBudgets(budgetsPath);
	const failures: Failure[] = [];
	const counts = new Map<string, { count: number; isTest: boolean }>();

	for (const { abs, rel } of tsFiles(repoRoot, scanRoots, excludePathPrefixes)) {
		const isTest = isTestFile(rel);
		const count = isTest ? countLines(abs) : countSloc(readFileSync(abs, "utf8"));
		counts.set(rel, { count, isTest });
		const failure = checkFile(rel, count, isTest, cfg.budgets[rel], cfg);
		if (failure) failures.push(failure);
	}

	const staleBudgetEntries: string[] = [];
	for (const p of Object.keys(cfg.budgets)) {
		const seen = counts.get(p);
		const defaultLimit = isTestFile(p) ? cfg.testThreshold : cfg.threshold;
		if (!seen || seen.count <= defaultLimit) staleBudgetEntries.push(p);
	}

	return { failures, staleBudgetEntries };
}

interface ParsedArgs {
	budgetsPath?: string;
	repoRoot?: string;
	scanRoots: string[];
}

function parseArgs(argv: readonly string[]): ParsedArgs {
	const out: ParsedArgs = { scanRoots: [] };
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (a === "--budget") {
			out.budgetsPath = argv[++i];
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
	if (args.budgetsPath) options.budgetsPath = resolve(args.budgetsPath);
	if (args.repoRoot) options.repoRoot = resolve(args.repoRoot);
	if (args.scanRoots.length > 0) options.scanRoots = args.scanRoots;

	const { failures, staleBudgetEntries } = scan(options);

	if (staleBudgetEntries.length > 0) {
		console.error("file-size budget has stale entries (missing or already within default limit):");
		for (const p of staleBudgetEntries) console.error(`  - ${p}`);
		console.error("Remove these entries to keep the budget honest.\n");
	}

	if (failures.length > 0) {
		console.error("File-size guard failed:");
		for (const f of failures) console.error(`  ${f.path}: ${f.reason}`);
		console.error(
			"\nTip: the ratchet only goes down. Extract a cohesive domain module rather than raising budgets.",
		);
		process.exit(1);
	}

	if (staleBudgetEntries.length > 0) process.exit(1);

	console.log("File-size guard ok.");
}

if (import.meta.main) main();
