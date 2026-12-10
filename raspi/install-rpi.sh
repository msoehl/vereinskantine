#!/bin/bash
# Installationsscript für VereinsKantine auf Raspberry Pi
# Das Frontend muss vorher gebaut sein (siehe README).

set -e

echo "🚀 VereinsKantine Raspberry Pi Installationsscript"
echo "=================================================="

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(dirname "$SCRIPT_DIR")"
cd "$PROJECT_ROOT"
echo "📁 Projekt-Root: $PROJECT_ROOT"

CURRENT_USER="${SUDO_USER:-$USER}"
CURRENT_HOME=$(eval echo "~$CURRENT_USER")
echo "👤 Installiere für Benutzer: $CURRENT_USER (Home: $CURRENT_HOME)"

# 1. System-Abhängigkeiten (kein Node/npm nötig – Frontend ist vorgebaut)
echo "📦 System-Abhängigkeiten installieren..."
sudo apt-get update -y -q
sudo apt-get install -y -q \
  python3 \
  python3-pip \
  python3-venv \
  curl \
  chromium \
  xserver-xorg \
  x11-xserver-utils \
  xinit \
  matchbox-window-manager \
  unclutter \
  fonts-noto-color-emoji

# 2. Virtuelle Python-Umgebung
echo "🐍 Virtuelle Python-Umgebung erstellen..."
python3 -m venv "$PROJECT_ROOT/.venv"
source "$PROJECT_ROOT/.venv/bin/activate"

# 3. Python-Abhängigkeiten
echo "📦 Python-Pakete installieren..."
pip install --upgrade pip -q
pip install -r "$PROJECT_ROOT/requirements.txt" -q

# 4. Skript-Berechtigungen
echo "🔧 Permissions setzen..."
chmod +x "$PROJECT_ROOT/raspi/start-kantine.sh"
chmod +x "$PROJECT_ROOT/raspi/run-kiosk.sh"
chmod +x "$PROJECT_ROOT/raspi/auto-update.sh"
chmod +x "$PROJECT_ROOT/raspi/setup-privileges.sh"

# 5. Systemd Services installieren
echo "⚙️  Systemd Services installieren..."
sed "s|/home/kantine/vereinskantine|$PROJECT_ROOT|g; s|User=kantine|User=$CURRENT_USER|g; s|Group=kantine|Group=$CURRENT_USER|g; s|/home/kantine/.Xauthority|$CURRENT_HOME/.Xauthority|g" \
  "$PROJECT_ROOT/raspi/kantine-kiosk.service" | sudo tee /etc/systemd/system/kantine-kiosk.service > /dev/null
sed "s|/home/kantine/vereinskantine|$PROJECT_ROOT|g; s|User=kantine|User=$CURRENT_USER|g; s|Group=kantine|Group=$CURRENT_USER|g" \
  "$PROJECT_ROOT/raspi/kantine-autoupdate.service" | sudo tee /etc/systemd/system/kantine-autoupdate.service > /dev/null
sudo cp "$PROJECT_ROOT/raspi/kantine-autoupdate.timer" /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable kantine-kiosk.service
sudo systemctl enable --now kantine-autoupdate.timer
sudo systemctl start  kantine-kiosk.service

# 6. Eingeschränkte root-Rechte (sudoers, apt-Helper)
sudo bash "$PROJECT_ROOT/raspi/setup-privileges.sh" "$PROJECT_ROOT"

# 7. Konfigurationsverzeichnis
echo "📂 Konfigurationsverzeichnis anlegen..."
mkdir -p "$CURRENT_HOME/.kantine"
[ -f "$PROJECT_ROOT/Backend/kantine.db" ] && cp "$PROJECT_ROOT/Backend/kantine.db" "$CURRENT_HOME/.kantine/" || true

# 8. Autologin konfigurieren (GDM oder LightDM)
echo "🖥️  Autologin für $CURRENT_USER konfigurieren..."
if [ -f /etc/gdm3/custom.conf ]; then
  sudo bash -c "cat > /etc/gdm3/custom.conf" << GDMEOF
[daemon]
AutomaticLoginEnable=true
AutomaticLogin=$CURRENT_USER
WaylandEnable=false
GDMEOF
  echo "   GDM: Autologin + X11 (kein Wayland) für $CURRENT_USER gesetzt."
elif [ -f /etc/lightdm/lightdm.conf ]; then
  sudo sed -i "s/^#*autologin-user=.*/autologin-user=$CURRENT_USER/" /etc/lightdm/lightdm.conf
  sudo sed -i "s/^#*autologin-user-timeout=.*/autologin-user-timeout=0/" /etc/lightdm/lightdm.conf
  echo "   LightDM: Autologin für $CURRENT_USER gesetzt."
else
  echo "   ⚠️  Kein bekannter Display Manager gefunden – Autologin bitte manuell einrichten."
fi

echo ""
echo "✅ Installation abgeschlossen!"
echo ""
echo "Admin-Panel: http://localhost:8000  (admin / admin)"
echo ""
echo "🔄 Neustart in 10 Sekunden (Strg+C zum Abbrechen)..."
sleep 10
sudo reboot
