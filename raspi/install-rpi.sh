#!/bin/bash
# Installation von VereinsKantine auf dem Raspberry Pi (Raspberry Pi OS mit Desktop).
# Mehrfaches Ausführen ist unbedenklich.
#
# Optionen:
#   --no-reboot   am Ende nicht neu starten
#
# Das Backend läuft als Dienst. Der Kiosk-Browser startet in der Desktop-Sitzung
# (Autologin, labwc) über ~/.config/autostart. Drehung und Touch-Zuordnung des Displays
# übernimmt Pi OS (Einstellungen → Bildschirmkonfiguration), z. B. beim quer montierten Pi-Touch-Display.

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
if [ ! -f /usr/share/wayland-sessions/rpd-labwc.desktop ] && [ ! -f /usr/share/wayland-sessions/labwc.desktop ]; then
  echo "FEHLER: Keine labwc-Desktop-Sitzung gefunden. Bitte Raspberry Pi OS mit Desktop installieren."
  exit 1
fi

if [ "$(getconf LONG_BIT)" != 64 ]; then
  echo "FEHLER: VereinsKantine braucht ein 64-Bit-Raspberry-Pi-OS (ab Pi 3 oder Zero 2 W)."
  exit 1
fi

echo "VereinsKantine installieren: $PROJECT_ROOT für Benutzer $APP_USER"

echo "[1/6] Pakete installieren..."
sudo apt-get update -q
sudo apt-get install -y -q python3 python3-venv python3-rpi-lgpio curl openssh-client chromium polkitd fonts-noto-color-emoji

echo "[2/6] Python-Umgebung..."
[ -x "$PROJECT_ROOT/.venv/bin/python" ] || python3 -m venv "$PROJECT_ROOT/.venv"
"$PROJECT_ROOT/.venv/bin/pip" install -q --upgrade pip
"$PROJECT_ROOT/.venv/bin/pip" install -q -r "$PROJECT_ROOT/requirements.txt"
chmod +x "$SCRIPT_DIR"/*.sh
mkdir -p "$APP_HOME/.kantine"
[ -f "$PROJECT_ROOT/Backend/kantine.db" ] && cp -n "$PROJECT_ROOT/Backend/kantine.db" "$APP_HOME/.kantine/" || true

echo "[3/6] Dienste einrichten..."
UNITS=(kantine-kiosk.service kantine-autoupdate.service)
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
# Reste früherer Installationen (cage-Dienst) entfernen
sudo systemctl disable --now kantine-browser.service 2>/dev/null || true
sudo rm -rf /etc/systemd/system/kantine-browser.service /etc/systemd/system/kantine-browser.service.d

echo "[4/6] Rechte: nur Start/Neustart der Dienste (polkit)..."
sed "s/__APP_USER__/$APP_USER/" "$SCRIPT_DIR/kantine-polkit.rules" \
  | sudo tee /etc/polkit-1/rules.d/50-vereinskantine.rules > /dev/null
sudo chmod 644 /etc/polkit-1/rules.d/50-vereinskantine.rules
# Reste der älteren Installation (sudoers) entfernen
sudo rm -f /etc/sudoers.d/vereinskantine /usr/local/sbin/kantine-setup-privileges

echo "[5/6] Kiosk-Browser und Autologin..."
sudo -u "$APP_USER" mkdir -p "$APP_HOME/.config/autostart"
sudo -u "$APP_USER" tee "$APP_HOME/.config/autostart/kantine-kiosk.desktop" > /dev/null <<DESKTOP
[Desktop Entry]
Type=Application
Name=VereinsKantine Kasse
Exec=/usr/bin/lwrespawn /bin/bash $PROJECT_ROOT/raspi/run-kiosk.sh
DESKTOP
if ! grep -rqs "^autologin-user=$APP_USER" /etc/lightdm/; then
  if command -v raspi-config > /dev/null; then
    sudo raspi-config nonint do_boot_behaviour B4
  else
    echo "   Hinweis: Autologin bitte selbst einrichten (Desktop mit Autologin für $APP_USER)."
  fi
fi
sudo systemctl set-default graphical.target
# Display Manager einschalten (ein früherer Installationsstand hat ihn deaktiviert)
for dm in lightdm gdm3; do
  systemctl cat "$dm.service" > /dev/null 2>&1 && sudo systemctl enable "$dm.service" 2>/dev/null || true
done

echo "[6/6] Dienste starten..."
sudo systemctl daemon-reload
sudo systemctl enable kantine-kiosk.service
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
