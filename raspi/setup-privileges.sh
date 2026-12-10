#!/bin/bash
# Einmalig als root ausführen (install-rpi.sh macht das automatisch):
#   sudo bash ~/vereinskantine/raspi/setup-privileges.sh
# Danach liegt eine root-eigene Kopie unter /usr/local/sbin/kantine-setup-privileges.
# Spätere Läufe nur noch über diese Kopie:
#   sudo kantine-setup-privileges <PROJECT_ROOT>
#
# Gibt dem App-User genau die root-Rechte, die der Dienst braucht –
# kein pauschales sudo, da das Backend unter diesem User im Netz erreichbar ist.

set -e

if [ "$(id -u)" -ne 0 ]; then
  echo "Bitte mit sudo ausführen: sudo bash $0"
  exit 1
fi

if [ -n "${1:-}" ]; then
  # Optionales Argument: Projektverzeichnis (absolut, muss existieren)
  if ! [[ "$1" = /* ]] || [ ! -d "$1" ]; then
    echo "FEHLER: PROJECT_ROOT '$1' muss ein absoluter, existierender Pfad sein – nichts geändert."
    exit 1
  fi
  PROJECT_ROOT="$(cd "$1" && pwd)"
else
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  if [ "$SCRIPT_DIR" = /usr/local/sbin ]; then
    echo "FEHLER: Ohne Argument nicht aus /usr/local/sbin ausführbar – bitte PROJECT_ROOT angeben: sudo kantine-setup-privileges <PROJECT_ROOT>"
    exit 1
  fi
  PROJECT_ROOT="$(dirname "$SCRIPT_DIR")"
fi
ENV_FILE="$PROJECT_ROOT/Backend/.env"
APP_USER=$(stat -c %U "$PROJECT_ROOT")
APP_HOME=$(eval echo "~$APP_USER")

SERVICE_NAME=$(grep -E '^SERVICE_NAME=' "$ENV_FILE" 2>/dev/null | tail -n 1 | cut -d= -f2- | tr -d '"[:space:]' || true)
SERVICE_NAME="${SERVICE_NAME:-kantine-kiosk}"

# .env und Projektverzeichnis gehören dem App-User. Werte daraus landen unten in der
# sudoers-Regel und in einer systemd-Unit – nur strikt geprüfte Werte übernehmen, sonst
# könnte z.B. SERVICE_NAME=x,/bin/bash dem App-User beliebige root-Befehle freischalten.
if ! [[ "$SERVICE_NAME" =~ ^[A-Za-z0-9][A-Za-z0-9@._-]{0,63}$ ]]; then
  echo "FEHLER: Ungültiger SERVICE_NAME in $ENV_FILE – nichts geändert."
  exit 1
fi
if ! [[ "$APP_USER" =~ ^[a-z_][a-z0-9_-]{0,31}$ ]] || [ "$APP_USER" = "root" ]; then
  echo "FEHLER: Ungültiger App-User '$APP_USER' – nichts geändert."
  exit 1
fi
for p in "$PROJECT_ROOT" "$APP_HOME"; do
  if ! [[ "$p" =~ ^/[A-Za-z0-9/._-]+$ ]]; then
    echo "FEHLER: Pfad '$p' enthält unerlaubte Zeichen – nichts geändert."
    exit 1
  fi
done
SYSTEMCTL=$(command -v systemctl)
SUDOERS_FILE=/etc/sudoers.d/vereinskantine

echo "Rechte für Benutzer '$APP_USER' einrichten..."

# 1. sudoers-Regel (vor dem Aktivieren mit visudo prüfen)
TMP=$(mktemp)
cat > "$TMP" <<EOF
# VereinsKantine – erzeugt von raspi/setup-privileges.sh
Cmnd_Alias KANTINE_CMDS = \\
  $SYSTEMCTL restart $SERVICE_NAME, $SYSTEMCTL restart $SERVICE_NAME.service, \\
  $SYSTEMCTL start --no-block kantine-autoupdate.service
$APP_USER ALL=(root) NOPASSWD: KANTINE_CMDS
EOF
if visudo -cf "$TMP" >/dev/null; then
  install -o root -g root -m 440 "$TMP" "$SUDOERS_FILE"
  rm -f "$TMP"
else
  rm -f "$TMP"
  echo "FEHLER: sudoers-Regel ungültig – nichts geändert."
  exit 1
fi

# 2. Root-eigene Kopie dieses Skripts ablegen. root soll nie ein vom App-User beschreibbares
# Skript ausführen (das Projektverzeichnis gehört dem App-User) – spätere Läufe nutzen daher diese Kopie.
SELF_COPY=/usr/local/sbin/kantine-setup-privileges
if [ "$(readlink -f "$0")" != "$SELF_COPY" ]; then
  install -o root -g root -m 755 "$0" "$SELF_COPY"
fi

echo "Fertig."
echo "Spätere Läufe bitte über die root-eigene Kopie: sudo kantine-setup-privileges $PROJECT_ROOT"
