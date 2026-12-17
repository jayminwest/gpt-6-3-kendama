#!/usr/bin/env bash
# Install the committed CLI and optionally serve the private studio via exe.dev.
set -euo pipefail
cd "$(dirname "$0")/.."
host=${1:?usage: scripts/deploy.sh my-vm.exe.xyz [--studio|--guests]}
mode=${2:-cli}
[[ "$mode" == cli || "$mode" == --studio || "$mode" == --guests ]] || exit 2
[[ "$host" =~ ^[a-z0-9][a-z0-9-]*\.exe\.xyz$ ]] || { echo 'Expected an exe.xyz hostname' >&2; exit 2; }
if [[ "$mode" != cli ]]; then
  ssh exe.dev share show "${host%.exe.xyz}" --json | jq -e --arg mode "$mode" '(.status == "private" or $mode == "--guests") and .port == 8000 and (.links|length) == 0' >/dev/null || {
    echo 'Check proxy visibility, port 8000 and share links.' >&2; exit 1;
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
bun test src/index.test.ts src/studio/*.test.ts
mkdir -p "$HOME/.local/bin"
launcher="$HOME/.local/bin/gpt-6-3-kendama"
printf '%s\n' '#!/bin/sh' "exec \"$(command -v bun)\" \"$PWD/src/cli/main.ts\" \"\$@\"" > "$launcher.next"
chmod 755 "$launcher.next"
mv "$launcher.next" "$launcher"
"$launcher" --version --json
if [ "$2" != cli ]; then
  mkdir -p "$HOME/.config/systemd/user"
  guest=0
  data="$HOME/.local/share/kendama-films"
  if [ "$2" = --guests ]; then
    if [ -d "$data" ]; then echo 'Use a separate guest VM.' >&2; exit 1; fi
    guest=1
    data="$HOME/.local/share/kendama-guest-films"
    mkdir -p -m 700 "$data"
    cat > "$HOME/.local/bin/film-invite" <<LAUNCHER
#!/bin/sh
umask 077
export KENDAMA_DATA="$data" KENDAMA_ORIGIN="https://$3" KENDAMA_GUESTS=1
exec "$(command -v bun)" "$PWD/src/studio/invites.ts" "\$@"
LAUNCHER
    chmod 700 "$HOME/.local/bin/film-invite"
  elif [ -e "$HOME/.local/bin/film-invite" ]; then
    echo 'Cannot install the owner studio on the guest VM.' >&2; exit 1
  fi
  cat > "$HOME/.config/systemd/user/kendama-studio.service" <<UNIT
[Unit]
Description=Kendama Film Room
After=network.target

[Service]
WorkingDirectory=$PWD
ExecStart=$(command -v bun) src/studio/server.ts
Environment=KENDAMA_ORIGIN=https://$3
Environment=PORT=8000
Environment=KENDAMA_GUESTS=$guest
Environment=KENDAMA_DATA=$data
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
