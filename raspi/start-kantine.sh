#!/bin/bash
# Start-Script für VereinsKantine Backend auf Raspberry Pi

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(dirname "$SCRIPT_DIR")"
cd "$PROJECT_ROOT"

# Das GPIO-Modul fürs Türschloss kommt aus Pi OS (python3-rpi-lgpio), nicht über pip: für neue
# Python-Versionen gibt es dort keine fertigen Pakete. Deshalb darf die Umgebung die Systempakete
# sehen; die eigenen haben Vorrang. Steht hier, damit auch ein Update bestehende Installationen erreicht.
allow_system_packages() {
  sed -i 's/^include-system-site-packages = false/include-system-site-packages = true/' \
    "$PROJECT_ROOT/.venv/pyvenv.cfg"
}

# Virtuelle Umgebung aktivieren
if [ -f "$PROJECT_ROOT/.venv/bin/activate" ]; then
  allow_system_packages
  source "$PROJECT_ROOT/.venv/bin/activate"
else
  echo "⚠️  Virtuelle Umgebung nicht gefunden – erstelle sie jetzt..."
  python3 -m venv "$PROJECT_ROOT/.venv"
  source "$PROJECT_ROOT/.venv/bin/activate"
  pip install -q -r "$PROJECT_ROOT/requirements.txt"
  allow_system_packages
  echo "✅ Venv erstellt und Pakete installiert."
fi

# Umgebungsvariablen laden (sicher, kein xargs-Problem mit Sonderzeichen)
if [ -f "$HOME/.kantine/.env" ]; then
  set -a
  source "$HOME/.kantine/.env"
  set +a
fi

# Logs-Verzeichnis anlegen
mkdir -p "$PROJECT_ROOT/logs"

# Backend-Verzeichnis prüfen
if [ ! -d "$PROJECT_ROOT/Backend" ]; then
  echo "❌ Verzeichnis $PROJECT_ROOT/Backend nicht gefunden."
  echo "   PROJECT_ROOT: $PROJECT_ROOT"
  exit 1
fi
cd "$PROJECT_ROOT/Backend"

# Uvicorn starten
# --reload nur explizit im Entwicklungsmodus; Standard = Produktion
echo "🚀 Starte VereinsKantine Backend..."
if [ "$ENVIRONMENT" = "development" ]; then
  echo "   (Entwicklungsmodus – hot reload aktiv)"
  python -m uvicorn main:app \
    --host 0.0.0.0 \
    --port 8000 \
    --reload \
    --log-level info &
else
  python -m uvicorn main:app \
    --host 0.0.0.0 \
    --port 8000 \
    --log-level info &
fi

BACKEND_PID=$!
echo "✅ Backend PID: $BACKEND_PID"
echo $BACKEND_PID > /tmp/kantine-backend.pid

# Warten bis Backend bereit ist (max. 30 s)
echo "⏳ Warte auf Backend..."
for i in {1..30}; do
  if curl -s http://localhost:8000/status/info > /dev/null 2>&1; then
    echo "✅ Backend ist bereit!"
    break
  fi
  sleep 1
done

echo "🌐 Verfügbar unter: http://localhost:8000"

# Prozess am Leben halten (wichtig für systemd Type=simple)
wait $BACKEND_PID
