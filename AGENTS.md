# gpt-6-3-kendama

Turn a kendama clip into a slow-motion coaching film with GPT-6.3 Astra and local video processing.

## Principles

Read `docs/PHILOSOPHY.md` before you change any design. In short:

- Deep modules with simple interfaces. Hide each design decision in one place.
- The domain logic lives in the core library. Front ends only translate input and output.
- Define errors out of existence. The errors that remain have a stable code and a hint.
- Text output by default, `--json` for machines. Say nothing extra on success. Fail loudly.
- Ratchets only tighten. Tests verify behavior, not calls to mocks.

## Layout

- `src/index.ts`: the core library's public surface. It has no terminal IO.
- `src/cli/`: the CLI. It is a thin layer over the core: `src/cli/run.ts` takes argv and returns an exit code, and `src/cli/output.ts` owns the output contract (`docs/cli.md`).
- `scripts/`: the quality gates and the git hooks. The budgets are in `budgets/`.
- `ARCHITECTURE.md`: the layers, the boundaries and how to add things. Update it in the same commit as any change to a contract.

## Commands

```bash
bun install                # also installs the pre-commit hook
bun run verify             # every gate (alias of check:all); pre-commit and CI run it too
bun run check:all --bail
bun test
bun run lint:fix
```

`CHECK_ALL_VERBOSE=1` streams the full gate output. On failure the runner prints each failing gate's error lines and how to re-run that gate.

## Conventions

- Run verify before every commit. Warnings fail.
- Never use `any`: use `unknown` and narrow it. Handle `undefined` from indexing. Use `.ts` import extensions, tabs and a line width of 100.
- Name files and directories in kebab-case.
- Throw `AppError` with a code for any failure a caller can act on.
- Keep production files within 450 SLOC (non-blank, non-comment code lines; hard cap 750) and test files within 1000 lines, and functions within 80 lines / cognitive complexity 15. Budgets live in `budgets/` and only tighten; agents never add entries to `budgets/file-size-budgets.json` without operator review—extract a cohesive domain module instead of a shallow `helpers`/`utils` split.
- Every TODO/FIXME/HACK/XXX cites a tracker id (`gpt-6-3-kendama-xxxx`), an issue (`#N`) or a URL on the same line.
- Commits use conventional messages: `type(scope): summary (gpt-6-3-kendama-xxxx)`.
- CHANGELOG entries go under `## [Unreleased]`, written for users.
- Release: follow `.agents/skills/release/SKILL.md`.

<!-- seeds:start -->
## Issue Tracking (Seeds)
<!-- seeds-onboard:v0.7.0 -->
<!-- seeds-onboard-schema:8 -->

This project uses [Seeds](https://github.com/jayminwest/seeds) v0.7.0 (`sd`) for git-native issue tracking. Run `sd prime` at session start for the workflow and live state (in-progress and ready issues), or run `sd setup claude` once to do it automatically.

- `sd ready` — Find unblocked work
- `sd update <id> --claim` — Claim work (atomic)
- `sd create --title "..." [--from <id>]` — File work
- `sd close <id>` — Complete work
- `sd plan prompt <id>` — Decompose large or ambiguous work
- `sd sync` — Commit `.seeds/` changes

Never hand-edit `.seeds/*.jsonl`; `sd` locks and validates the store.
<!-- seeds:end -->
