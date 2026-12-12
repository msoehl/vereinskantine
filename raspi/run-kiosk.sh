#!/bin/bash
# Chromium Kiosk-Browser Launcher für VereinsKantine
# Öffnet die Kassen-Ansicht im Vollbildmodus

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(dirname "$SCRIPT_DIR")"

# Kassen-URL (Admin-Panel ist unter /, Kasse unter /kasse)
KASSE_URL="http://localhost:8000/kasse"

# KIOSK_SCALE aus .env lesen. Die Datei wird nicht per source geladen: sie ist über das
# Admin-Panel beschreibbar, und source würde $(...) in Werten als Befehl ausführen.
ENV_FILE="$PROJECT_ROOT/Backend/.env"
KIOSK_SCALE=$(grep -E '^KIOSK_SCALE=' "$ENV_FILE" 2>/dev/null | tail -n 1 | cut -d= -f2- | tr -d '"[:space:]')

# UI-Skalierung (1.0 = normal, 1.5 = 50% größer, 2.0 = doppelt)
if [[ "$KIOSK_SCALE" =~ ^[0-9]+(\.[0-9]+)?$ ]]; then
  SCALE_FACTOR="$KIOSK_SCALE"
else
  SCALE_FACTOR="1.5"
fi

# Kiosk-Geheimnis für den automatischen Kassen-Token-Abruf (legt das Backend beim Start an).
# Es geht im URL-Fragment mit, das Chromium nicht an den Server sendet.
SECRET_FILE="$PROJECT_ROOT/Backend/.kiosk_secret"
for i in $(seq 1 60); do
  [ -s "$SECRET_FILE" ] && break
  sleep 0.5
done
KIOSK_SECRET=$(tr -cd 'A-Za-z0-9_-' < "$SECRET_FILE" 2>/dev/null)
if [ -n "$KIOSK_SECRET" ]; then
  KASSE_URL="$KASSE_URL#ks=$KIOSK_SECRET"
fi

# Backend abwarten (max. 60 s). Browser und Backend starten parallel als eigene Dienste.
for i in $(seq 1 60); do
  curl -sf http://localhost:8000/status/info > /dev/null 2>&1 && break
  sleep 1
done

EXTRA_FLAGS=()
if [ -n "${WAYLAND_DISPLAY:-}" ]; then
  # Wayland-Sitzung (Pi OS Desktop, labwc). Bildschirm-Abdunkeln steuert Pi OS selbst.
  EXTRA_FLAGS+=(--ozone-platform=wayland)
else
  # Ältere Installation mit X11: Display abwarten (GDM braucht nach Autologin einen Moment)
  echo "Warte auf DISPLAY=:0..."
  for i in $(seq 1 120); do
    if DISPLAY=:0 XAUTHORITY="${XAUTHORITY:-$HOME/.Xauthority}" xdpyinfo > /dev/null 2>&1; then
      echo "Display bereit."
      break
    fi
    sleep 0.5
  done

  # Bildschirmschoner: nach 3 Minuten Inaktivität blanken (unabhängig von Chromium)
  BLANK_SECS=180
  xset s ${BLANK_SECS} ${BLANK_SECS}
  xset dpms ${BLANK_SECS} ${BLANK_SECS} ${BLANK_SECS}
  xset s on

  # Keine System-Bildschirmtastatur: die Kasse bringt ihre eigene mit.
  # Eine noch laufende onboard-Instanz (ältere Installation/Autostart) beenden,
  # sonst erscheint beim Start eine zweite, fremde Tastatur.
  pkill -x onboard 2>/dev/null
fi

# HTTP-Cache leeren, damit nach Updates nie ein altes Frontend-Bundle läuft
# (localStorage mit dem Kassen-Token liegt in ~/.config und bleibt erhalten)
rm -rf "$HOME/.cache/chromium" 2>/dev/null

# Chromium im Kiosk-Modus starten
# --kiosk                         Vollbild ohne Adressleiste/Fensterrahmen
# --no-first-run                  Willkommens-Dialog unterdrücken
# --disable-features=...          PreventDisplaySleep: Screensaver nicht blockieren,
#                                 Translate: kein Google-Übersetzer-Dialog
#                                 (nur EIN --disable-features erlaubt, sonst gewinnt der letzte)
# --lang=de                       UI-Sprache Deutsch, damit die Seite nicht als "fremd" gilt
# --touch-events=enabled          Touchscreen als Touch statt Maus melden (Wisch-Scroll)
# --password-store=basic          Kein Schlüsselbund (gnome-keyring), sonst fragt Chromium nach einem Passwort
# Pi OS hängt dem Wrapper /usr/bin/chromium u.a. --force-renderer-accessibility an, das bremst
# Touch und Scrollen spürbar. Deshalb den Browser direkt starten, nur mit den GPU-Flags.
CHROMIUM_BIN=chromium
GPU_FLAGS=()
if [ -x /usr/lib/chromium/chromium ]; then
  CHROMIUM_BIN=/usr/lib/chromium/chromium
  GPU_FLAGS=(--enable-gpu-rasterization --use-angle=gles --disable-dev-shm-usage --disable-pings --media-router=0)
fi
exec "$CHROMIUM_BIN" \
  "${GPU_FLAGS[@]}" \
  --kiosk \
  --touch-events=enabled \
  --no-first-run \
  --no-default-browser-check \
  --disable-session-crashed-bubble \
  --disable-infobars \
  --noerrdialogs \
  --lang=de \
  --disable-background-networking \
  --disable-component-update \
  --disable-default-apps \
  --disable-extensions \
  --disable-sync \
  --password-store=basic \
  --metrics-recording-only \
  --disable-features=PreventDisplaySleep,Translate,TranslateUI \
  --force-device-scale-factor="$SCALE_FACTOR" \
  "${EXTRA_FLAGS[@]}" \
  "$KASSE_URL"
