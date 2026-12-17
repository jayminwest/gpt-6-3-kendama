# Architecture

Read this before you change a contract. Update it in the same commit.

## Layers

```
src/          core: domain logic, typed errors (src/errors.ts). No terminal IO.
src/cli/      argv -> core calls -> output contract (docs/cli.md). No domain logic.
scripts/      quality gates and git hooks. Not shipped.
```

## Boundaries

- Dependencies point inward. Front ends depend on the core. The core never
  depends on a front end.
- Each capability has one implementation, in the core. A front end that
  reimplements logic is a bug.
- Every failure a caller can act on is a typed error with a stable code.
  Front ends map codes to exit codes or statuses. They never parse messages.

## Coaching pipeline

`coach(file, options)` in `src/index.ts` locks a content-addressed job directory.
The key includes the clip bytes, selection, sample count, prompt, sampling version
and exact model. `src/media.ts` probes the displayed aspect and samples a fixed
number of nominal bin centers, not a fixed rate. `src/astra.ts` is the only
model boundary: Pi ModelRuntime, one multimodal turn, no tools or prior session.
`src/plan.ts` validates both model output and subsequent human edits. A plan
on disk takes precedence over another paid call, even if it needs repair.

`src/graphics.ts` rasterizes captions, suggested targets and optional estimated
paths. `src/film.ts` owns the 30 Hz timeline: full-speed selection, nine seconds
per study (quarter speed around the anchor plus a three-second hold), then the
card. Each view seeks independently so different attempts can share a hold.
Source audio plays only during the full-speed selection. FFmpeg gets argv, not
shell commands. Only a complete movie replaces an earlier export.

Tests run the actual Pi SDK with a local simulated fetch and FFmpeg on generated
footage. CI and pre-commit need FFmpeg, libx264, ffprobe and a sans-serif font;
no API credentials or network inference. `--offline` and `--preview` never load Pi.

## Studio

`src/studio/server.ts` serves static assets and a small private HTTP API. Local mode binds only loopback. The optional hosted mode trusts the private exe.dev proxy for identity and requires the configured forwarded host. Each proxy user has a separate storage root and `Access` instance. OpenRouter's authorization-code flow uses S256 PKCE, a single-use state and an in-memory key. No key or verifier travels to the browser or renderer.

`Library` owns media and job state. Uploads are addressed by content; preview and offline render use the same `coach` interface as the CLI in a subprocess so FFmpeg doesn't block playback. A paid submission must reference the active preview key. `analyzePreview` sends the stored sheets, not re-sampled footage. An existing response blocks a second charge. There is one active job per workspace, no distributed queue. A process restart ends active work; completed plans and films persist. The browser uses same-origin requests and range reads, never a direct model call. The session index exposes the last selection per clip; earlier plans stay in the content cache.

## Guest deployment

Guest mode runs on a separate origin and data root, never on the owner proxy. `Invites` owns the SQLite pass ledger. Random invitation, sponsor and browser values are stored only as digests. An explicit acceptance atomically replaces an invitation with a new browser cookie. The API revalidates the pass before selecting a room. A separate single-use sponsor link authorizes a dedicated OpenRouter key via `Sponsors` and `Access`; it cannot grant room membership. Sponsorship is limited to the corresponding pass and does not fall back to a server key.

## Adding things

- **A capability:** add it to the core with tests. Then expose it from each
  front end that needs it.
- **A command:** see "Adding a command" in `docs/cli.md`.
- **A front end:** add it as a new consumer of the core. Do
  not move logic out of the core to make that easier.
- **A boundary:** add a rule to `budgets/layer-rules.json`, or a test, and a
  row to the table above.
