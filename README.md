# gpt-6-3-kendama

Turn a kendama clip into a slow-motion coaching film with GPT-6.3 Astra and local video processing.

## Why

A fast exchange can be hard to diagnose at full speed, but sending every frame to a model is expensive. Use Astra to pick coaching moments from a small visual sample, then use the original recording locally for slow motion and comparison. Changing captions or replay timing shouldn't cost another model call.

## Film Room · mobile web studio

Install Bun 1.3.14+, FFmpeg with libx264 and ffprobe, and a sans-serif font. No global Pi installation or extension required.

```sh
bun install --frozen-lockfile
bun run studio
# Open http://localhost:8000
```

1. Choose a MOV, MP4 or WebM (up to 2 minutes, 4K and 256 MiB). Uploading stores the **whole recording on the machine running the studio**. Playback uses a normalized proxy. Frame steps use that proxy's rate, up to 60 fps; the render uses your original.
2. Mark in/out, choose a frame budget and preview the sheets and prompt. **No inference yet.** Use Compare to synchronize another attempt or recording at the trim start.
3. **Connect OpenRouter** via its approval page. The optional PKCE flow proposes a $2 key limit and 30-day expiry; check the actual settings before approving. The issued key stays in server memory for that workspace until restart or disconnect. Disconnecting does not revoke the key at OpenRouter. Localhost can alternatively use `OPENROUTER_API_KEY`.
4. Confirm **Run paid analysis** to send only the preview and prompt to GPT-6.3 Astra. Keep the session open or revisit it later. Review observations, drill suggestions and cost, then watch or download the film and card. Editing the plan re-renders without inference.

The library persists under `~/.local/share/kendama-films` or `KENDAMA_DATA`. Re-uploading identical bytes reopens the existing session. Recreate an earlier selection with the same options to reuse its saved plan. Delete a session to remove that clip and its cached results from the active workspace; host backups may have a separate retention policy. Keep this personal tool private. Do not expose the local port to untrusted users.

## CLI quickstart

Use Pi's OpenRouter login or set `OPENROUTER_API_KEY` on the machine running the command.

```sh
bun install --frozen-lockfile
bun link
# Free: inspect the actual pictures and prompt first.
gpt-6-3-kendama coach clip.mov --preview
# Billable only if no matching plan exists.
gpt-6-3-kendama coach clip.mov
# Edit the printed plan.json and re-render with zero model calls.
gpt-6-3-kendama coach clip.mov --offline
```

Without linking, substitute `bun src/cli/main.ts` for `gpt-6-3-kendama`. Use `--json` for paths, usage and source (`preview`, `astra`, `local`). `--analysis-only` stops before encoding.

## Spend frames where they matter

```sh
# One sheet for a short passage. Keep options unchanged to reuse its plan.
gpt-6-3-kendama coach clip.mov --start 3.5 --duration 2 --frames 16 --focus 'compare release and catch height'
# More temporal detail for a fast exchange, still just one call.
gpt-6-3-kendama coach clip.mov --start 6 --duration 1.5 --frames 48 --analysis-only
```

- The default **32 frames** makes at most two JPEG sheets. `--frames 1..96` sets a maximum across the whole selection, not per second. Only the prompt (including `--focus`) and sheets go to OpenRouter. No movie, audio, local paths, agent tools or chat history. Faces and backgrounds in the samples are visible to the provider.
- One Pi `completeSimple` request to `openrouter/openai/gpt-6.3-astra` on a miss, low reasoning, 1,800 completion tokens including reasoning, zero SDK retries. No fallback model or automatic JSON repair calls. This is **not a dollar cap**: input tokenization and provider charges vary. `usage.json` records token counts and cost; `cost.totalFromProvider` distinguishes a reported price from Pi's estimate.
- `--preview` and `--offline` never call Astra. A normal run uses the saved plan if present. Changing the content, selection, effective frame count, focus, prompt version or output root can cause a **new charge**. Use `--out DIR` to share a cache across file names, or a fresh root for a deliberate second opinion. A failed transport may still have been billed. No automatic retry.
- A 16 s clip at 32 frames samples roughly every 0.5 s. That can miss an entire triple. Trim to a short window for fast tricks; inspect the sheets before spending. Treat trick names, line notation, positions, comparisons and counts as hypotheses, not frame-by-frame tracking or biomechanics. This pipeline does not infer exact spin counts from sparse frames.

## Outputs and edits

Each `<file>.kendama/<job-id>/` contains the prompt, sheets, job metadata and, after analysis, an editable `plan.json` and usage receipt. The 1080p `film.mp4` plays the selection at speed with available audio, then one to three quarter-speed studies, synchronized pairs when applicable, and a `drills.png` practice card. Replay audio is muted. The gold geometry is an estimated path or position; mint is a proposed target, never an observed result. If geometry is unclear, the overlay is left off.

You can also author a plan after `--preview`. Save it as `plan.json` beside `request.txt`, then run the same command with `--offline` instead of `--preview`. Example for a selection longer than 1.6 seconds:

```json
{
  "title": "Swap setup",
  "line": "Juggle to late flip?",
  "moments": [{
    "name": "Short toss",
    "at": 0.45,
    "compare": 1.6,
    "observation": "The first catch is farther from the hip.",
    "cue": "Lift before reaching.",
    "drill": "Try 10 swaps. Count catches with a bent elbow.",
    "path": [[320,510],[415,380]],
    "target": [325,380]
  }]
}
```

`at` and optional `compare` use seconds **from the selection start**. `path` holds up to six `[x,y]` pairs on the first view, ending at `at`, scaled 0–1000 from the upper left. Omit `target` and `path` if unsure. Keep text short (see `request.txt`). If Astra returns malformed JSON, fix the saved text in place. Remove the job folder when you no longer need the local media and analysis.

## Private SSH deployment

On an exe.dev VM with Bun, FFmpeg and fonts installed, run `bash scripts/deploy.sh my-vm.exe.xyz` **from the local repo**. It installs the committed revision only, runs the synthetic integration tests and switches `~/.local/bin/gpt-6-3-kendama` on success. No login material is deployed. To also start Film Room, use `bash scripts/deploy.sh my-vm.exe.xyz --studio` with `jq` locally, user systemd and lingering enabled on the VM, and a private exe.dev proxy on port 8000. This serves the app behind exe.dev login and separates libraries by proxy identity. Never open the raw port or change the proxy to public. The hosted app uses OpenRouter authorization, not the VM's CLI credentials.

To run the paid analysis on your own machine and only render a selected clip on the VM, use the same flags and transfer the plan alongside the source:

```sh
gpt-6-3-kendama coach clip.mov --analysis-only
# Use a private directory and transfer only the intended clip and its saved plan.
ssh my-vm.exe.xyz 'mkdir -p -m 700 kendama'
scp clip.mov my-vm.exe.xyz:kendama/
scp -r clip.mov.kendama my-vm.exe.xyz:kendama/
ssh my-vm.exe.xyz '~/.local/bin/gpt-6-3-kendama coach kendama/clip.mov --offline'
# Copy back the printed film path with scp.
```

This explicitly transfers the full clip and job folder to the VM. Skip that step to keep video on your machine. For new analyses performed directly on the VM, configure OpenRouter there separately. You can use `--preview` and `--offline` without credentials.

## Invite a friend without an account

Keep the owner VM private. Use a **separate, empty** exe.dev VM for guests with the same dependencies. Deploy with `scripts/deploy.sh my-guest.exe.xyz --guests`. Check that the guest service is active and the guest gate is enabled before using `ssh exe.dev share set-public my-guest` **only for that dedicated guest VM**. The guest landing page is public; the studio, media and API require an accepted invitation. Never switch the owner proxy to public.

```sh
ssh my-guest.exe.xyz '~/.local/bin/film-invite create'
ssh my-guest.exe.xyz '~/.local/bin/film-invite list'
ssh my-guest.exe.xyz '~/.local/bin/film-invite sponsor PASS_ID'
ssh my-guest.exe.xyz '~/.local/bin/film-invite revoke PASS_ID'
```

Send only the `create` URL. The first person to press Accept gets a separate workspace in that browser for 30 days. Unused links expire after 72 hours. Link previews do not accept an invitation. Use a normal browser, not an in-app preview; clearing cookies loses access. Revoking a pass ends access on the next request, not an already-running job, and does not erase files or revoke a provider key.

**Optional sponsorship:** Open the separate `sponsor` URL yourself. Verify the proposed $2 total key limit and 30-day expiry in OpenRouter before approving. The resulting dedicated key is held only in guest server memory and pays for Astra requests confirmed by this guest, not other workspaces. It does not give the sponsor a guest login or give the guest the key. Refresh the guest page after approval. Service restart clears sponsorship. To stop charges revoke the guest key at [OpenRouter](https://openrouter.ai/keys); generate another sponsor link to reconnect. Without sponsorship, replay, preview, comparisons and manual rendering still work without signup.

## Development

`bun run verify` runs the same gates as the hook and CI, including an offline Pi request test and real FFmpeg export. See [architecture](ARCHITECTURE.md), [CLI contract](docs/cli.md), [agent instructions](AGENTS.md) and [changelog](CHANGELOG.md). [MIT](LICENSE).
