#!/bin/bash
# Auto-Update für VereinsKantine: installiert das neueste GitHub-Release.
# Läuft als kantine-autoupdate.service – per Timer oder über den Button im Admin-Panel.

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(dirname "$SCRIPT_DIR")"
LOG_FILE="$PROJECT_ROOT/logs/autoupdate.log"
VERSION_FILE="$PROJECT_ROOT/VERSION"
SETTINGS_FILE="$PROJECT_ROOT/Backend/settings.json"
# Wird vom Backend angelegt, wenn jemand im Admin-Panel auf "Jetzt aktualisieren" klickt
REQUEST_FILE="$PROJECT_ROOT/Backend/.update-requested"
REPO="msoehl/vereinskantine"
PACKAGE="raspberry-package.tar.gz"

mkdir -p "$PROJECT_ROOT/logs"

SERVICE_NAME="kantine-kiosk"

# Dienst neu starten: per polkit-Regel (neue Installation), sonst über die alte sudoers-Regel
svc_restart() {
  systemctl --no-ask-password restart "$1" 2>/dev/null || sudo -n systemctl restart "$1"
}

{
  echo "=========================================="
  echo "Update-Prüfung: $(date)"

  # Ohne Klick im Admin-Panel nur, wenn automatische Updates eingeschaltet sind
  if [ -f "$REQUEST_FILE" ]; then
    rm -f "$REQUEST_FILE"
  elif ! python3 -c "
import json, sys
sys.exit(0 if json.load(open(sys.argv[1])).get('auto_update_enabled') is True else 1)
" "$SETTINGS_FILE" 2>/dev/null; then
    echo "Automatische Updates sind ausgeschaltet."
    exit 0
  fi

  INSTALLED=$(cat "$VERSION_FILE" 2>/dev/null || echo "unbekannt")
  echo "Installierte Version: $INSTALLED"

  RELEASE=$(curl -sf --max-time 15 \
    -H "Accept: application/vnd.github+json" \
    -H "User-Agent: vereinskantine-autoupdate" \
    "https://api.github.com/repos/$REPO/releases/latest" || true)

  if [ -z "$RELEASE" ]; then
    echo "Kein Release abrufbar (kein Netz oder noch keins veröffentlicht). Update übersprungen."
    exit 0
  fi

  LATEST=$(echo "$RELEASE" | python3 -c "import json,sys; print(json.load(sys.stdin).get('tag_name',''))" 2>/dev/null || true)

  # Der Tag landet in URLs und Dateinamen – nur harmlose Zeichen zulassen
  if ! [[ "$LATEST" =~ ^v[A-Za-z0-9._-]+$ ]]; then
    echo "Unerwarteter Release-Name '$LATEST'. Update übersprungen."
    exit 0
  fi

  echo "Neueste Version: $LATEST"

  if [ "$INSTALLED" = "$LATEST" ]; then
    echo "Bereits auf dem neuesten Stand."
    exit 0
  fi

  # Paket zuerst laden – schlägt das fehl, bleibt die Installation unberührt
  TMP_DIR=$(mktemp -d)
  trap 'rm -rf "$TMP_DIR"' EXIT
  TMP_PKG="$TMP_DIR/$PACKAGE"
  if ! curl -sfL --max-time 300 -o "$TMP_PKG" \
      "https://github.com/$REPO/releases/download/$LATEST/$PACKAGE" \
      || ! tar -tzf "$TMP_PKG" > /dev/null 2>&1; then
    echo "Download fehlgeschlagen oder Paket beschädigt. Update abgebrochen."
    exit 1
  fi

  # Herkunft prüfen, bevor irgendetwas angefasst wird
  if [ -s "$SCRIPT_DIR/release-signers" ]; then
    if ! curl -sfL --max-time 60 -o "$TMP_PKG.sig" \
        "https://github.com/$REPO/releases/download/$LATEST/$PACKAGE.sig"; then
      echo "Keine Signatur zum Release $LATEST. Update abgebrochen."
      exit 1
    fi
    if ! bash "$SCRIPT_DIR/verify-release.sh" "$TMP_PKG" "$TMP_PKG.sig" "$LATEST" "$INSTALLED"; then
      echo "Update abgebrochen."
      exit 1
    fi
    echo "Signatur geprüft."
  else
    echo "WARNUNG: Kein Schlüssel in raspi/release-signers – Herkunft des Pakets wird nicht geprüft."
  fi

  echo "Installiere $LATEST..."

  # ── Persistentes DB-Backup ───────────────────────────────────────────────
  DB_FILE="$PROJECT_ROOT/Backend/kantine.db"
  BACKUP_DIR="$PROJECT_ROOT/backups"
  BACKUP_FILE=""
  mkdir -p "$BACKUP_DIR"
  if [ -f "$DB_FILE" ]; then
    BACKUP_FILE="$BACKUP_DIR/kantine_$(date +%Y%m%d_%H%M%S)_vor_${LATEST}.db"
    # SQLite-Backup-API statt cp: das Backend läuft weiter, eine Dateikopie könnte mitten
    # in einem Schreibvorgang landen
    python3 -c "
import sqlite3, sys
src = sqlite3.connect(sys.argv[1]); dst = sqlite3.connect(sys.argv[2])
src.backup(dst); dst.close(); src.close()
" "$DB_FILE" "$BACKUP_FILE"
    echo "DB-Backup erstellt: $BACKUP_FILE"
    ls -t "$BACKUP_DIR"/kantine_*.db 2>/dev/null | tail -n +6 | xargs rm -f --
  fi

  # ── Programmstand sichern (für den Rollback) ─────────────────────────────
  # Enthält auch settings.json, .env und branding/ – die DB liegt im Backup oben.
  CODE_BACKUP="$TMP_DIR/code.tar.gz"
  # Exit-Code 1 = "Datei während des Lesens geändert" (laufendes Backend) – unkritisch
  tar -czf "$CODE_BACKUP" -C "$PROJECT_ROOT" \
    --exclude=./.git --exclude=./.venv --exclude=./kantine-web --exclude=./backups --exclude=./logs \
    --exclude='./Backend/kantine.db*' --exclude='./Backend/*.log*' \
    --exclude=./Backend/product-images --exclude=./Backend/voucher-templates . || [ $? -eq 1 ]
  NEW_VERSION_STARTED=0

  rollback() {
    echo "Update fehlgeschlagen – Rollback auf $INSTALLED wird durchgeführt"
    if tar -xzf "$CODE_BACKUP" -C "$PROJECT_ROOT"; then
      echo "Programmstand $INSTALLED wiederhergestellt."
    else
      echo "FEHLER: Programmstand konnte nicht wiederhergestellt werden."
    fi
    # DB nur zurückspielen, wenn die neue Version lief und sie migriert haben könnte.
    # Sonst ist sie unverändert, und ein Zurückspielen kostet die Buchungen seit dem Backup.
    if [ "$NEW_VERSION_STARTED" -eq 1 ] && [ -n "$BACKUP_FILE" ]; then
      cp "$BACKUP_FILE" "$DB_FILE"
      echo "Datenbank wiederhergestellt aus: $BACKUP_FILE"
    fi
    pip install -q -r "$PROJECT_ROOT/requirements.txt" || echo "WARNUNG: pip install beim Rollback fehlgeschlagen."
    # Ohne vorherige VERSION-Datei wieder keine anlegen
    if [ "$INSTALLED" = "unbekannt" ]; then
      rm -f "$VERSION_FILE"
    else
      echo "$INSTALLED" > "$VERSION_FILE"
    fi
    if svc_restart "$SERVICE_NAME"; then
      echo "Rollback abgeschlossen."
    else
      echo "Rollback: Neustart von $SERVICE_NAME fehlgeschlagen."
    fi
    exit 1
  }

  source "$PROJECT_ROOT/.venv/bin/activate"

  # Alte gebaute Dateien entfernen, sonst sammeln sie sich mit jedem Update an
  rm -rf "$PROJECT_ROOT/Backend/frontend/assets"

  # Entpacken – Nutzerdaten dabei nie überschreiben
  tar -xzf "$TMP_PKG" -C "$PROJECT_ROOT" --strip-components=1 \
    --exclude='*/Backend/kantine.db*' --exclude='*/Backend/settings.json' --exclude='*/Backend/.env' \
    --exclude='*/Backend/product-images' --exclude='*/Backend/branding' \
    --exclude='*/Backend/voucher-templates' \
    --exclude='*/Backend/.kiosk_secret' --exclude='*/Backend/admin-recovery.txt' \
    || rollback

  pip install -q -r "$PROJECT_ROOT/requirements.txt" || rollback

  echo "$LATEST" > "$VERSION_FILE"

  echo "Starte $SERVICE_NAME neu..."
  NEW_VERSION_STARTED=1
  svc_restart "$SERVICE_NAME" || rollback

  # Warten bis das Backend antwortet (-f: nur eine erfolgreiche Antwort zählt)
  BACKEND_OK=0
  for i in {1..30}; do
    if curl -sf http://localhost:8000/status/info > /dev/null 2>&1; then
      BACKEND_OK=1
      break
    fi
    sleep 1
  done

  [ "$BACKEND_OK" -eq 1 ] || rollback

  # Browser beenden: lwrespawn startet ihn neu und er lädt das neue Frontend
  pkill -u "$(id -u)" -f chromium 2>/dev/null || true

  echo "Update auf $LATEST abgeschlossen: $(date)"

} 2>&1 | tee -a "$LOG_FILE"
# Exit-Code des Update-Blocks weitergeben (sonst zählt nur tee) – systemd soll Fehlschläge sehen
exit "${PIPESTATUS[0]}"
