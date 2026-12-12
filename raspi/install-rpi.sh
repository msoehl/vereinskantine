#!/bin/bash
# Installation von VereinsKantine auf dem Raspberry Pi (Raspberry Pi OS Lite oder Desktop).
# Mehrfaches Ausführen ist unbedenklich.
#
# Optionen:
#   --no-reboot   am Ende nicht neu starten
#
# Der Kiosk-Browser läuft unter cage (Wayland) direkt auf tty1, ein Display Manager
# ist nicht nötig. Beim Installieren wird deshalb auf multi-user.target umgestellt.

set -euo pipefail

REBOOT=1
for arg in "$@"; do
  case "$arg" in
    --no-reboot) REBOOT=0 ;;
    *) echo "Unbekannte Option: $arg"; exit 1 ;;
  esac
done

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(dirname "$SCRIPT_DIR")"
cd "$PROJECT_ROOT"

APP_USER="${SUDO_USER:-$USER}"
if [ "$APP_USER" = root ] || ! [[ "$APP_USER" =~ ^[a-z_][a-z0-9_-]{0,31}$ ]]; then
  echo "FEHLER: Bitte als normaler Benutzer ausführen (nicht als root), der sudo nutzen darf."
  exit 1
fi
APP_HOME=$(getent passwd "$APP_USER" | cut -d: -f6)
if ! [[ "$PROJECT_ROOT" =~ ^/[A-Za-z0-9/._-]+$ ]]; then
  echo "FEHLER: Pfad '$PROJECT_ROOT' enthält unerlaubte Zeichen (erlaubt: A-Z a-z 0-9 / . _ -)."
  exit 1
fi
if [ ! -d "$PROJECT_ROOT/Backend/frontend" ]; then
  echo "FEHLER: $PROJECT_ROOT/Backend/frontend fehlt. Installiere aus dem Release-Paket (raspi/bootstrap.sh)"
  echo "        oder baue das Frontend vorher (cd kantine-web && npm ci && npm run build)."
  exit 1
fi

echo "VereinsKantine installieren: $PROJECT_ROOT für Benutzer $APP_USER"

echo "[1/6] Pakete installieren..."
sudo apt-get update -q
sudo apt-get install -y -q python3 python3-venv curl chromium cage polkitd fonts-noto-color-emoji

echo "[2/6] Python-Umgebung..."
[ -x "$PROJECT_ROOT/.venv/bin/python" ] || python3 -m venv "$PROJECT_ROOT/.venv"
"$PROJECT_ROOT/.venv/bin/pip" install -q --upgrade pip
"$PROJECT_ROOT/.venv/bin/pip" install -q -r "$PROJECT_ROOT/requirements.txt"
chmod +x "$SCRIPT_DIR"/*.sh
mkdir -p "$APP_HOME/.kantine"
[ -f "$PROJECT_ROOT/Backend/kantine.db" ] && cp -n "$PROJECT_ROOT/Backend/kantine.db" "$APP_HOME/.kantine/" || true

echo "[3/6] Dienste einrichten..."
UNITS=(kantine-kiosk.service kantine-browser.service kantine-autoupdate.service)
for u in "${UNITS[@]}"; do
  sudo install -o root -g root -m 644 "$SCRIPT_DIR/$u" "/etc/systemd/system/$u"
  sudo install -d -m 755 "/etc/systemd/system/$u.d"
  sudo tee "/etc/systemd/system/$u.d/10-install.conf" > /dev/null <<DROPIN
[Service]
User=$APP_USER
Group=$APP_USER
Environment=KANTINE_ROOT=$PROJECT_ROOT
DROPIN
done
sudo install -o root -g root -m 644 "$SCRIPT_DIR/kantine-autoupdate.timer" /etc/systemd/system/
sudo usermod -aG video,render,input "$APP_USER"

echo "[4/6] Rechte: nur Start/Neustart der drei Dienste (polkit)..."
sed "s/__APP_USER__/$APP_USER/" "$SCRIPT_DIR/kantine-polkit.rules" \
  | sudo tee /etc/polkit-1/rules.d/50-vereinskantine.rules > /dev/null
sudo chmod 644 /etc/polkit-1/rules.d/50-vereinskantine.rules
# Reste der älteren Installation (sudoers) entfernen
sudo rm -f /etc/sudoers.d/vereinskantine /usr/local/sbin/kantine-setup-privileges

echo "[5/6] Kiosk-Start ohne Display Manager..."
sudo systemctl set-default multi-user.target
for dm in gdm3 lightdm; do
  sudo systemctl disable "$dm.service" 2>/dev/null || true
done

echo "[6/6] Dienste starten..."
sudo systemctl daemon-reload
sudo systemctl enable kantine-kiosk.service kantine-browser.service
sudo systemctl enable --now kantine-autoupdate.timer
sudo systemctl restart kantine-kiosk.service

echo ""
echo "Installation abgeschlossen."
echo "Verwaltung: http://<IP-des-Pi>:8000/  (der Einrichtungsassistent fragt beim ersten Aufruf nach dem Admin-Passwort)"

if [ "$REBOOT" -eq 1 ]; then
  echo "Neustart in 10 Sekunden (Strg+C zum Abbrechen)..."
  sleep 10
  sudo reboot
else
  echo "Der Kiosk-Browser startet nach dem nächsten Neustart (sudo reboot)."
fi
