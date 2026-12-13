#!/bin/bash
# Prüft ein Update-Paket vor der Installation: Signatur, Version im Paket, kein Rückschritt.
# Aufruf: verify-release.sh <paket> <signatur> <tag> <installierte Version>
# Der öffentliche Schlüssel liegt in raspi/release-signers der installierten Version,
# der private nur beim Herausgeber – nicht auf GitHub.

set -u

PKG="$1"; SIG="$2"; TAG="$3"; INSTALLED="$4"
SIGNERS="${RELEASE_SIGNERS:-$(dirname "${BASH_SOURCE[0]}")/release-signers}"

if ! ssh-keygen -Y verify -f "$SIGNERS" -I release -n vereinskantine-release -s "$SIG" < "$PKG" > /dev/null; then
  echo "Signatur ungültig: Das Paket stammt nicht vom Herausgeber oder wurde verändert."
  exit 1
fi

# Sonst ließe sich ein altes, echt signiertes Paket unter einem neuen Tag ausliefern
PACKAGED=$(tar -xzOf "$PKG" vereinskantine/VERSION 2>/dev/null)
if [ "$PACKAGED" != "$TAG" ]; then
  echo "Das Paket enthält Version '$PACKAGED', das Release heißt '$TAG'."
  exit 1
fi

if [[ "$INSTALLED" == v* ]] && [ "$(printf '%s\n%s\n' "$INSTALLED" "$TAG" | sort -V | tail -n 1)" != "$TAG" ]; then
  echo "'$TAG' ist älter als die installierte Version '$INSTALLED'."
  exit 1
fi
