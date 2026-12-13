#!/bin/bash
# Einzeiler-Installation aus dem neuesten GitHub-Release (kein Git, kein Node nötig):
#   curl -fsSL https://raw.githubusercontent.com/msoehl/vereinskantine/main/raspi/bootstrap.sh | bash
# Weitere Optionen gehen an install-rpi.sh:
#   curl -fsSL ... | bash -s -- --no-reboot
# Zielordner ändern: KANTINE_DIR=/pfad bash bootstrap.sh

set -euo pipefail

REPO="msoehl/vereinskantine"
PACKAGE="raspberry-package.tar.gz"
TARGET="${KANTINE_DIR:-$HOME/vereinskantine}"

if [ "$(id -u)" -eq 0 ]; then
  echo "FEHLER: Nicht als root starten, sondern als normaler Benutzer mit sudo-Rechten."
  exit 1
fi
if [ "$(getconf LONG_BIT)" != 64 ]; then
  echo "FEHLER: VereinsKantine braucht ein 64-Bit-Raspberry-Pi-OS (ab Pi 3 oder Zero 2 W)."
  exit 1
fi
command -v curl > /dev/null || { sudo apt-get update -q && sudo apt-get install -y -q curl ca-certificates; }

TAG=$(curl -sf --max-time 20 -H "User-Agent: vereinskantine-bootstrap" \
  "https://api.github.com/repos/$REPO/releases/latest" | grep -o '"tag_name": *"[^"]*"' | head -n 1 | cut -d'"' -f4 || true)
if ! [[ "$TAG" =~ ^v[A-Za-z0-9._-]+$ ]]; then
  echo "FEHLER: Kein Release gefunden (Netz prüfen)."
  exit 1
fi
echo "Lade $TAG..."

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
curl -fL --max-time 300 -o "$TMP/$PACKAGE" "https://github.com/$REPO/releases/download/$TAG/$PACKAGE"
tar -tzf "$TMP/$PACKAGE" > /dev/null

mkdir -p "$TARGET"
# Bei erneutem Lauf Nutzerdaten behalten (wie der Auto-Updater)
tar -xzf "$TMP/$PACKAGE" -C "$TARGET" --strip-components=1 \
  --exclude='*/Backend/kantine.db*' --exclude='*/Backend/settings.json' --exclude='*/Backend/.env' \
  --exclude='*/Backend/product-images' --exclude='*/Backend/branding' \
  --exclude='*/Backend/voucher-templates' \
  --exclude='*/Backend/.kiosk_secret' --exclude='*/Backend/admin-recovery.txt'
echo "$TAG" > "$TARGET/VERSION"

exec bash "$TARGET/raspi/install-rpi.sh" "$@"
