# CLI contract

`gpt-6-3-kendama` follows this contract so that people, scripts and agents can rely
on it. Breaking it is a breaking change.

## Global flags

| Flag | Effect |
|---|---|
| `-h, --help` | Help for the tool or a command |
| `-v, --version` | Bare semver (`0.1.0`). With `--json`: `{name, version, platform}` |
| `--json` | Exactly one JSON document on stdout, errors included |
| `-q, --quiet` | Silence progress and confirmations. Never silences errors or a command's main output |
| `--verbose` | Extra diagnostics on stderr |
No arguments prints help. Unknown commands and flags are usage errors with
a "did you mean" suggestion.

## Output

- **stdout** carries the result and nothing else, so it pipes cleanly.
- **stderr** carries progress, diagnostics and human-readable errors.
- **Human errors:** `✗ message` and then an indented, dim hint that says
  what to do.
- **Color:** only when stdout is a TTY. `NO_COLOR` turns it off and
  `FORCE_COLOR` turns it on. `--json` never uses color.
- **Broken pipe** (`| head`) exits 0.

## JSON envelope

```json
{ "success": true,  "command": "coach", "source": "local", "film": "output/film.mp4", "usage": null }
{ "success": false, "command": "coach", "error": "Empty or invalid time range", "code": "invalid", "hint": "Use seconds within the recording" }
```

Examples omit some fields. `coach <file>` returns `dir`, `plan`, `sheets`, `film`, `card`, `start`, `duration`, `frames`, `model`, `maxTokens`, `source` and `usage`. A preview supplies the intended plan path even if not yet written. Film/card are null without a render, usage is null without a model request. See [the quickstart](../README.md) for billing behavior.

The data fields sit at the top level next to `success` and `command`. On
failure, `code` is stable and `error` is for people. Branch on `code`,
never on `error`.

## Exit codes

| Code | Name | Meaning |
|---|---|---|
| 0 | ok | Success |
| 1 | error | Unexpected or internal failure |
| 2 | usage | Bad arguments, unknown command or flag |
| 3 | not_found | A named thing does not exist |
| 4 | conflict | The thing exists or is in the wrong state |
| 5 | invalid | Input was understood but rejected |
Add a code only when a caller needs to tell the failure apart from the
others. Never renumber.

## Adding a command

1. Add the capability to the core (`src/`) with tests.
2. Add `src/cli/commands/<name>.ts` exporting `register`, and list it in `COMMANDS` in `src/cli/run.ts`.
3. Return `{ data, human }` from the handler. Throw `AppError` for failures.
4. Add in-process tests to `src/cli/run.test.ts`.
