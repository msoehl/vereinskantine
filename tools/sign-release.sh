#!/bin/bash
# Baut das Update-Paket aus einem Git-Tag und signiert es (Git Bash oder Linux).
#   tools/sign-release.sh --init             einmalig: Schlüsselpaar anlegen
#   tools/sign-release.sh --publish v1.2.0   alles in einem: Tag auf origin/main, bauen, signieren,
#                                            hochladen, veröffentlichen (braucht die GitHub CLI "gh")
#   tools/sign-release.sh v1.2.0             nur Paket und Signatur nach dist/ schreiben
# Anderer Schlüsselpfad: RELEASE_KEY=/pfad tools/sign-release.sh ...

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
KEY="${RELEASE_KEY:-$HOME/.ssh/vereinskantine-release}"
SIGNERS="$ROOT/raspi/release-signers"
PACKAGE="raspberry-package.tar.gz"

die() { echo "$*" >&2; exit 1; }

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

PUBLISH=0
if [ "${1:-}" = "--publish" ]; then
  PUBLISH=1
  shift
fi

TAG="${1:?Aufruf: tools/sign-release.sh [--publish] <tag> | --init}"
[[ "$TAG" =~ ^v[A-Za-z0-9._-]+$ ]] || die "Tag muss wie v1.2.0 aussehen."
[ -f "$KEY" ] || die "Kein Schlüssel unter $KEY. Erst: tools/sign-release.sh --init"

# Tag anlegen, pushen und warten, bis GitHub (nach den Tests) den Release-Entwurf angelegt hat
prepare_release() {
  command -v gh > /dev/null || die "GitHub CLI fehlt: winget install GitHub.cli, dann neues Terminal und: gh auth login"
  gh auth status > /dev/null 2>&1 || die "Nicht bei GitHub angemeldet: gh auth login"
  cd "$ROOT"
  [ "$(gh release view "$TAG" --json isDraft -q .isDraft 2>/dev/null || true)" != "false" ] \
    || die "Release $TAG ist schon veröffentlicht."

  git fetch -q origin main
  # Ein vorhandenes Tag bleibt, wie es ist: So lässt sich ein abgebrochener Lauf wiederholen
  local ref="refs/tags/$TAG"
  git rev-parse -q --verify "$ref" > /dev/null || ref=origin/main
  echo "Release $TAG aus: $(git log -1 --format='%h %s' "$ref")"
  read -r -p "Bauen, signieren und VERÖFFENTLICHEN? Installationen holen sich das Update dann. [j/N] " answer
  [[ "$answer" =~ ^[jJ]$ ]] || die "Abgebrochen – nichts geändert."

  [ "$ref" != origin/main ] || git tag "$TAG" origin/main
  git push -q origin "refs/tags/$TAG"

  echo "Warte auf Tests und Release-Entwurf bei GitHub..."
  for _ in $(seq 1 120); do
    gh release view "$TAG" > /dev/null 2>&1 && return 0
    case "$(gh run list --workflow release.yml --branch "$TAG" --limit 1 --json conclusion -q '.[0].conclusion' 2>/dev/null || true)" in
      failure|cancelled|timed_out) die "Release-Workflow für $TAG ist fehlgeschlagen. Details: gh run list --workflow release.yml" ;;
    esac
    sleep 10
  done
  die "Nach 20 Minuten gibt es keinen Release-Entwurf für $TAG. Später erneut aufrufen."
}

if [ "$PUBLISH" -eq 1 ]; then
  prepare_release
fi

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
mkdir "$WORK/src" "$WORK/vereinskantine"

# Aus dem Tag bauen, nicht aus dem Arbeitsordner. Zeilenenden fest auf LF (Git unter Windows).
git -C "$ROOT" -c core.autocrlf=false -c core.eol=lf archive "refs/tags/$TAG" | tar -x -C "$WORK/src"
if ! cmp -s <(tr -d '\r' < "$SIGNERS") <(tr -d '\r' < "$WORK/src/raspi/release-signers" 2>/dev/null); then
  die "raspi/release-signers im Tag $TAG fehlt oder weicht ab. Erst committen, dann taggen."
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
if [ "$PUBLISH" -eq 1 ]; then
  gh release upload "$TAG" "$ROOT/dist/$PACKAGE" "$ROOT/dist/$PACKAGE.sig" --clobber
  gh release edit "$TAG" --draft=false
  echo "Release $TAG ist veröffentlicht."
else
  echo "Fertig. Beide Dateien aus dist/ an den Release-Entwurf $TAG hängen und ihn veröffentlichen."
fi
