#!/bin/bash
# Baut das Update-Paket aus einem lokalen Git-Tag und signiert es (Git Bash oder Linux).
#   tools/sign-release.sh --init     einmalig: Schlüsselpaar anlegen
#   tools/sign-release.sh v1.2.0     Paket und Signatur nach dist/ schreiben
# Anderer Schlüsselpfad: RELEASE_KEY=/pfad tools/sign-release.sh ...

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
KEY="${RELEASE_KEY:-$HOME/.ssh/vereinskantine-release}"
SIGNERS="$ROOT/raspi/release-signers"
PACKAGE="raspberry-package.tar.gz"

if [ "${1:-}" = "--init" ]; then
  if [ -e "$KEY" ]; then
    echo "Schlüssel $KEY gibt es schon – nichts geändert."
  else
    mkdir -p "$(dirname "$KEY")"
    echo "Vergib eine Passphrase. Ohne den Schlüssel gibt es keine Updates mehr: sichere ihn getrennt."
    ssh-keygen -t ed25519 -f "$KEY" -C vereinskantine-release
  fi
  echo "release namespaces=\"vereinskantine-release\" $(cut -d' ' -f1,2 "$KEY.pub")" > "$SIGNERS"
  echo "Öffentlicher Schlüssel steht in raspi/release-signers. Bitte committen."
  exit 0
fi

TAG="${1:?Aufruf: tools/sign-release.sh <tag> | --init}"
[[ "$TAG" =~ ^v[A-Za-z0-9._-]+$ ]] || { echo "Tag muss wie v1.2.0 aussehen."; exit 1; }
[ -f "$KEY" ] || { echo "Kein Schlüssel unter $KEY. Erst: tools/sign-release.sh --init"; exit 1; }

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
mkdir "$WORK/src" "$WORK/vereinskantine"

# Aus dem Tag bauen, nicht aus dem Arbeitsordner. Zeilenenden fest auf LF (Git unter Windows).
git -C "$ROOT" -c core.autocrlf=false -c core.eol=lf archive "refs/tags/$TAG" | tar -x -C "$WORK/src"
if ! cmp -s <(tr -d '\r' < "$SIGNERS") <(tr -d '\r' < "$WORK/src/raspi/release-signers" 2>/dev/null); then
  echo "raspi/release-signers im Tag $TAG fehlt oder weicht ab. Erst committen, dann taggen."
  exit 1
fi

(cd "$WORK/src/kantine-web" && npm ci && npm run build)

cp -r "$WORK/src/Backend" "$WORK/src/raspi" "$WORK/src/requirements.txt" "$WORK/src/LICENSE" \
  "$WORK/src/README.md" "$WORK/vereinskantine/"
echo "$TAG" > "$WORK/vereinskantine/VERSION"

mkdir -p "$ROOT/dist"
rm -f "$ROOT/dist/$PACKAGE" "$ROOT/dist/$PACKAGE.sig"
tar -czf "$ROOT/dist/$PACKAGE" -C "$WORK" vereinskantine
ssh-keygen -Y sign -f "$KEY" -n vereinskantine-release "$ROOT/dist/$PACKAGE"
bash "$ROOT/raspi/verify-release.sh" "$ROOT/dist/$PACKAGE" "$ROOT/dist/$PACKAGE.sig" "$TAG" unbekannt

echo
echo "Fertig. Beide Dateien aus dist/ an den Release-Entwurf $TAG hängen und ihn veröffentlichen."
