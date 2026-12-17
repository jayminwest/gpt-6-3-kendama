#!/usr/bin/env bash
# Install the committed CLI and optionally serve the private studio via exe.dev.
set -euo pipefail
cd "$(dirname "$0")/.."
host=${1:?usage: scripts/deploy.sh my-vm.exe.xyz [--studio]}
mode=${2:-cli}
[[ "$mode" == cli || "$mode" == --studio ]] || exit 2
[[ "$host" =~ ^[a-z0-9][a-z0-9-]*\.exe\.xyz$ ]] || { echo 'Expected an exe.xyz hostname' >&2; exit 2; }
if [[ "$mode" == --studio ]]; then
  ssh exe.dev share show "${host%.exe.xyz}" --json | jq -e '.status == "private" and .port == 8000 and (.links|length) == 0' >/dev/null || {
    echo 'Studio needs a private VM proxy on port 8000 without share links.' >&2; exit 1;
  }
fi
revision=$(git rev-parse HEAD)
remote=".local/share/gpt-6-3-kendama/$revision"
# Do not upload the working tree, credentials, recordings, job caches or Git metadata.
git archive HEAD -- package.json bun.lock src README.md LICENSE | ssh -T "$host" "umask 077; mkdir -p $remote && tar -xf - -C $remote"
ssh -T "$host" sh -s -- "$remote" "$mode" "$host" <<'REMOTE'
set -eu
export PATH="$HOME/.bun/bin:$PATH"
cd "$HOME/$1"
command -v ffprobe >/dev/null
command -v ffmpeg >/dev/null
bun install --frozen-lockfile --ignore-scripts
bun test src/index.test.ts src/studio/studio.test.ts
mkdir -p "$HOME/.local/bin"
launcher="$HOME/.local/bin/gpt-6-3-kendama"
printf '%s\n' '#!/bin/sh' "exec \"$(command -v bun)\" \"$PWD/src/cli/main.ts\" \"\$@\"" > "$launcher.next"
chmod 755 "$launcher.next"
mv "$launcher.next" "$launcher"
"$launcher" --version --json
if [ "$2" = --studio ]; then
  mkdir -p "$HOME/.config/systemd/user"
  cat > "$HOME/.config/systemd/user/kendama-studio.service" <<UNIT
[Unit]
Description=Kendama Film Room
After=network.target

[Service]
WorkingDirectory=$PWD
ExecStart=$(command -v bun) src/studio/server.ts
Environment=KENDAMA_ORIGIN=https://$3
Environment=PORT=8000
UMask=0077
NoNewPrivileges=yes
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
UNIT
  systemctl --user daemon-reload
  systemctl --user enable kendama-studio.service
  systemctl --user restart kendama-studio.service
  systemctl --user is-active kendama-studio.service
fi
REMOTE
