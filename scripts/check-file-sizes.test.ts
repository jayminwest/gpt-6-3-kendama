import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
	type BudgetEntry,
	countLines,
	countSloc,
	isTestFile,
	loadBudgets,
	scan,
} from "./check-file-sizes.ts";

const TOOLKIT_ROOT = resolve(import.meta.dir, "..");

function makeFixture(): { root: string; cleanup: () => void } {
	const root = mkdtempSync(join(tmpdir(), "check-file-sizes-"));
	const cleanup = () => rmSync(root, { recursive: true, force: true });
	return { root, cleanup };
}

function writeFileTree(root: string, files: Record<string, string>): void {
	for (const [rel, content] of Object.entries(files)) {
		const full = join(root, rel);
		mkdirSync(join(full, ".."), { recursive: true });
		writeFileSync(full, content);
	}
}

function writeBudget(
	path: string,
	threshold: number,
	budgets: Record<string, BudgetEntry> = {},
	hardCap = 750,
	testThreshold = 1000,
): void {
	writeFileSync(path, JSON.stringify({ threshold, hardCap, testThreshold, budgets }));
}

describe("loadBudgets", () => {
	test("parses a valid budget JSON", () => {
		const { root, cleanup } = makeFixture();
		try {
			const p = join(root, "b.json");
			writeBudget(p, 450, { "src/foo.ts": { limit: 600, reason: "single state machine" } });
			const parsed = loadBudgets(p);
			expect(parsed.threshold).toBe(450);
			expect(parsed.hardCap).toBe(750);
			expect(parsed.testThreshold).toBe(1000);
			expect(parsed.budgets["src/foo.ts"]).toEqual({ limit: 600, reason: "single state machine" });
		} finally {
			cleanup();
		}
	});

	test("rejects non-positive threshold, bad hardCap, or missing reason", () => {
		const { root, cleanup } = makeFixture();
		try {
			const p = join(root, "b.json");
			writeFileSync(
				p,
				JSON.stringify({ threshold: 0, hardCap: 750, testThreshold: 1000, budgets: {} }),
			);
			expect(() => loadBudgets(p)).toThrow(/threshold/);

			writeFileSync(
				p,
				JSON.stringify({ threshold: 500, hardCap: 400, testThreshold: 1000, budgets: {} }),
			);
			expect(() => loadBudgets(p)).toThrow(/hardCap/);

			writeFileSync(
				p,
				JSON.stringify({
					threshold: 450,
					hardCap: 750,
					testThreshold: 1000,
					budgets: { "src/a.ts": { limit: 500, reason: "   " } },
				}),
			);
			expect(() => loadBudgets(p)).toThrow(/reason/);
		} finally {
			cleanup();
		}
	});
});

describe("countSloc & isTestFile", () => {
	test("ignores blanks and comments while respecting strings and template literals", () => {
		const interp = "$" + "{/* inline comment */ 'world'}";
		const src = [
			"// leading comment",
			"/* multi-line",
			"   block comment */",
			"",
			'export const a = "/* not a comment */ // still code";',
			`export const b = \`hello ${interp}\`;`,
			"export const c = 1; // trailing comment",
			"",
		].join("\n");
		expect(countSloc(src)).toBe(3);
	});

	test("classifies test files separately from production files", () => {
		expect(isTestFile("src/foo.test.ts")).toBe(true);
		expect(isTestFile("src/foo.spec.tsx")).toBe(true);
		expect(isTestFile("src/__tests__/foo.ts")).toBe(true);
		expect(isTestFile("src/testing.ts")).toBe(false);
	});
});

describe("scan", () => {
	test("passes production SLOC, test files, and justified budgets within hardCap", () => {
		const { root, cleanup } = makeFixture();
		try {
			writeFileTree(root, {
				"src/commented.ts": `${"// doc\n".repeat(400)}${"export const x = 1;\n".repeat(50)}`,
				"src/suite.test.ts": `${"// test\n".repeat(800)}`,
				"src/big.ts": `${"const x = 1;\n".repeat(600)}`,
			});
			const budgetsPath = join(root, "budget.json");
			writeBudget(budgetsPath, 450, {
				"src/big.ts": { limit: 650, reason: "cohesive parser" },
			});
			const result = scan({
				repoRoot: root,
				budgetsPath,
				scanRoots: ["src"],
				excludePathPrefixes: [],
			});
			expect(result.failures).toEqual([]);
			expect(result.staleBudgetEntries).toEqual([]);
		} finally {
			cleanup();
		}
	});

	test("flags threshold, hardCap, budget overshoot, and stale entries", () => {
		const { root, cleanup } = makeFixture();
		try {
			writeFileTree(root, {
				"src/huge.ts": `${"const x = 1;\n".repeat(500)}`,
				"src/over-cap.ts": `${"const x = 1;\n".repeat(700)}`,
				"src/over-budget.ts": `${"const x = 1;\n".repeat(610)}`,
				"src/shrunk.ts": "export const ok = 1;\n",
			});
			const budgetsPath = join(root, "budget.json");
			writeBudget(budgetsPath, 450, {
				"src/over-cap.ts": { limit: 800, reason: "too big" },
				"src/over-budget.ts": { limit: 600, reason: "cohesive" },
				"src/shrunk.ts": { limit: 600, reason: "old" },
				"src/gone.ts": { limit: 600, reason: "deleted" },
			});
			const result = scan({
				repoRoot: root,
				budgetsPath,
				scanRoots: ["src"],
				excludePathPrefixes: [],
			});
			expect(result.failures.map((f) => f.path).sort()).toEqual([
				"src/huge.ts",
				"src/over-budget.ts",
				"src/over-cap.ts",
			]);
			expect(result.staleBudgetEntries.sort()).toEqual(["src/gone.ts", "src/shrunk.ts"]);
		} finally {
			cleanup();
		}
	});
});

describe("countLines", () => {
	test("counts empty, trailing newline, and non-trailing newline files", () => {
		const { root, cleanup } = makeFixture();
		try {
			const p = join(root, "f.ts");
			writeFileSync(p, "");
			expect(countLines(p)).toBe(0);
			writeFileSync(p, "a\nb\n");
			expect(countLines(p)).toBe(2);
			writeFileSync(p, "a\nb");
			expect(countLines(p)).toBe(2);
		} finally {
			cleanup();
		}
	});
});

describe("CLI integration", () => {
	test("CLI exits 0 on pass and 1 on violation", async () => {
		const { root, cleanup } = makeFixture();
		try {
			writeFileTree(root, { "src/a.ts": "const x = 1;\nconst y = 2;" });
			const budgetsPath = join(root, "budget.json");
			writeBudget(budgetsPath, 10);
			const pass = Bun.spawn(
				[
					"bun",
					"run",
					resolve(TOOLKIT_ROOT, "scripts/check-file-sizes.ts"),
					"--repo-root",
					root,
					"--budget",
					budgetsPath,
					"--root",
					"src",
				],
				{ stdout: "pipe", stderr: "pipe" },
			);
			expect(await pass.exited).toBe(0);

			writeBudget(budgetsPath, 1);
			const fail = Bun.spawn(
				[
					"bun",
					"run",
					resolve(TOOLKIT_ROOT, "scripts/check-file-sizes.ts"),
					"--repo-root",
					root,
					"--budget",
					budgetsPath,
					"--root",
					"src",
				],
				{ stdout: "pipe", stderr: "pipe" },
			);
			expect(await fail.exited).toBe(1);
		} finally {
			cleanup();
		}
	});
});

describe("template budget JSON", () => {
	test("budgets/file-size-budgets.json is well-formed", () => {
		const parsed = loadBudgets(resolve(TOOLKIT_ROOT, "budgets/file-size-budgets.json"));
		expect(parsed.threshold).toBe(450);
		expect(parsed.hardCap).toBe(750);
		expect(parsed.testThreshold).toBe(1000);
		expect(parsed.budgets).toEqual({});
	});
});
