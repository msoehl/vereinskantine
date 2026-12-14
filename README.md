# VereinsKantine

Kassensystem für Vereinsheime und Kantinen, gebaut für den Raspberry Pi. Mitglieder melden sich per RFID-Karte oder PIN an und kaufen auf Guthaben. Verwaltet wird alles im Browser. Die Oberfläche ist deutsch.

[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg?style=flat-square)](LICENSE)

> [!WARNING]
> **Kein Support.** Das Projekt wird ohne Gewährleistung bereitgestellt, ohne Zusage für Wartung, Updates oder Hilfe.
>
> **Keine TSE.** Eine technische Sicherheitseinrichtung nach KassenSichV ist nicht eingebaut. Kläre vor dem Einsatz mit Steuerberatung oder Finanzamt, ob du eine TSE oder eine Belegausgabe brauchst. Das kann auch bei reinem Guthabenbetrieb der Fall sein.

Bedienung und Verwaltung beschreibt das [Handbuch](docs/HANDBUCH.md). In der Software findest du es unter **Hilfe**.

## Funktionen

**Kasse**

- Anmeldung per RFID-Karte, PIN oder QR-Code
- Barcode-Scanner (EAN) legt Produkte in den Warenkorb
- Guthaben, Kaufverlauf und Bestenliste
- Freigetränke-Pool: Ein gekaufter Kasten füllt den Pool für alle
- Gastverkauf mit Barzahlung oder Kartenzahlung (SumUp)
- Mehrere Terminals, synchronisiert per WebSocket
- Dunkles und helles Design
- Guthaben und Verlauf auf dem eigenen Handy (optional)

**Verwaltung**

- Dashboard mit Umsatz und Warnungen (negatives Guthaben, niedriger Bestand)
- Produkte mit Foto, EAN, Lagerbestand, Gastpreis und Kategorien
- Mitglieder mit RFID, Guthaben, Kontoauszug und CSV-Import
- Transaktionen mit Storno und Excel-Export, Tagesabschluss
- Datenbank-Backup, Logs und Status der Terminals
- Optional: Türschloss über GPIO-Relais, Vereinsflieger, SumUp

**Zusatzmodule** (standardmäßig ausgeschaltet)

- [Tankstelle für Flugzeuge](#tankstelle-für-flugzeuge): Tankbelege am eigenen Terminal erfassen
- [Gutscheinverkauf](#gutscheinverkauf): Gutscheine verkaufen, als PDF drucken oder per E-Mail senden

## Screenshots

### Kasse

<p align="center">
  <img src="docs/screenshot-kasse-login.png" alt="Kassen-Login" width="75%"/>
</p>
<p align="center"><em>Mitglieder melden sich per RFID-Karte oder PIN an – direkt am Touchscreen</em></p>

<p align="center">
  <img src="docs/screenshot-kasse-produkte.png" alt="Kassen-UI" width="90%"/>
</p>
<p align="center"><em>Produkte nach Kategorie, Freigetränke-Pool, Warenkorb und Guthaben – alles auf einen Blick</em></p>

### Admin-Panel

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/screenshot-admin-dashboard.png" alt="Dashboard"/>
      <br/><sub><b>Dashboard</b> – Umsatz, Warnungen, Meistverkauftes</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/screenshot-admin-transaktionen.png" alt="Transaktionen"/>
      <br/><sub><b>Transaktionen</b> – Monatsfilter, Suche, Excel-Export</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="docs/screenshot-admin-benutzer.png" alt="Benutzerverwaltung"/>
      <br/><sub><b>Benutzer</b> – RFID, Rollen, Guthaben verwalten</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/screenshot-admin-produkte.png" alt="Produktverwaltung"/>
      <br/><sub><b>Produkte</b> – Preise, Gastpreise, Lagerbestand, Kategorien</sub>
    </td>
  </tr>
</table>

## Installation auf dem Raspberry Pi

**Voraussetzungen:** Raspberry Pi ab Modell 3 oder Zero 2 W mit 64-Bit-Raspberry-Pi-OS mit Desktop (mit Autologin), Internetverbindung, ein Benutzer mit sudo-Rechten. Git und Node.js brauchst du nicht.

```bash
curl -fsSL https://raw.githubusercontent.com/msoehl/vereinskantine/main/raspi/bootstrap.sh | bash
```

Das lädt das neueste Release nach `~/vereinskantine` und startet `raspi/install-rpi.sh`. Mit `bash -s -- --no-reboot` startet der Pi am Ende nicht neu.

> [!NOTE]
> Das Script richtet den Backend-Dienst, den automatischen Start der Kasse im Vollbild (Chromium in der Desktop-Sitzung) und eine polkit-Regel ein, die dem Benutzer nur Start und Neustart der Dienste erlaubt. Am Ende **startet der Pi neu**. Verwende möglichst einen Pi, der nur als Kasse dient. Drehung und Touch-Zuordnung des Displays stellst du vorher in Pi OS unter **Einstellungen → Bildschirmkonfiguration** ein.

Danach läuft die Verwaltung unter `http://<IP-des-Pi>:8000/` und die Kasse unter `http://<IP-des-Pi>:8000/kasse`. Beim ersten Aufruf fragt ein Einrichtungsassistent nach Vereinsname und Admin-Passwort. Richte das System sofort ein, denn bis dahin gilt das Standardpasswort `admin`.

Weitere Kassengeräte aktivierst du einmalig mit dem Kassen-Token aus **Einstellungen → Geräte**.

Das System ist für das lokale Netz gedacht und spricht unverschlüsseltes HTTP. Gib den Port nicht ins Internet frei.

**Updates** installierst du unter **Einstellungen → System → Updates**, per Knopfdruck oder täglich automatisch (standardmäßig aus). Der Pi lädt dazu das neueste [Release](https://github.com/msoehl/vereinskantine/releases) von GitHub, sichert vorher die Datenbank und stellt den alten Stand wieder her, falls die neue Version nicht startet. Installiert wird nur ein Paket mit gültiger Signatur des Herausgebers. Das Protokoll liegt in `logs/autoupdate.log`.

**Dienst verwalten**

```bash
systemctl status kantine-kiosk
systemctl restart kantine-kiosk     # Backend
journalctl -u kantine-kiosk -f
```

## Zusatzmodule

Die Module schaltest du im Admin-Panel unter **Einstellungen** ein. Tankstelle und Gutscheinverkauf haben je ein eigenes Terminal, das wie die Kasse einmalig mit dem Kassen-Token aktiviert wird. Für die Texteingabe braucht das Terminal eine Tastatur oder eine Bildschirmtastatur, zum Beispiel auf einem Tablet oder Smartphone.

### Tankstelle für Flugzeuge

Terminal unter `/tank`.

1. Unter **Tankstelle → Einstellungen** die Kraftstoffsorten und Literpreise eintragen.
2. Unter **Tankstelle → Flugzeuge** die Kennzeichen anlegen (Verein, Privat oder Fremd).
3. Am Terminal Flugzeug, Kraftstoff und Menge eingeben. Mitglieder bestätigen sich als Pilot per Chip oder PIN.

**Mit dem eigenen Handy:** Unter **Tankstelle → Handy** den QR-Code erzeugen, drucken und an die Tanksäule hängen. Piloten scannen ihn, wählen Flugzeug und Menge und bestätigen mit ihrem Kassen-PIN. Das Handy merkt sich Name und Flugzeug. Statt die Zahl abzutippen, kann der Pilot das Zählwerk fotografieren. Die Erkennung läuft auf dem Handy (das Foto wird nicht hochgeladen) und ersetzt den Blick aufs Zählwerk nicht: Die erkannte Zahl vor dem Speichern prüfen. Dafür braucht es WLAN an der Tankstelle, und der Raspberry Pi sollte im Router eine feste IP-Adresse bekommen, damit der ausgedruckte Code gültig bleibt. Gäste ohne Mitgliedskonto tragen weiterhin am Terminal ein.

Im Admin-Panel siehst du die Tankbelege je Monat und exportierst sie als Excel-Datei. Die Übertragung der Belege an Vereinsflieger ist optional.

### Gutscheinverkauf

Terminal unter `/gutschein`.

1. Unter **Gutscheine → Gutscheinarten** Name, Preis und Eingabefelder festlegen. Über **Design bearbeiten** verschiebst du Texte, Formen, Datentabelle, QR-Code und eigene Bilder (zum Beispiel dein Logo) mit Maus oder Finger. Alle Farben sind änderbar, Schritte lassen sich rückgängig machen, und ein fertiges Design kann auf andere Gutscheinarten kopiert werden. Die **Gültigkeit** stellst du je Gutscheinart ein (Standard: bis 31.12. drei Jahre nach dem Ausstellungsjahr) oder wählst **Ohne Ablaufdatum**, dann steht auf dem Gutschein nichts dazu. Einlösen geht am Gutschein-Terminal (`/gutschein`): Code eintippen, mit einem Scanner lesen oder auf dem Handy den QR-Code fotografieren, dann bestätigt ein Mitglied mit PIN oder Chip. Im Admin-Panel geht es auch, dort unter **QR scannen**. Die Liste zeigt Ablaufdatum und wer eingelöst hat, filtert nach offen, eingelöst und abgelaufen, und Administratoren können ein versehentliches Einlösen zurücknehmen.

**Monatsbericht:** Unter Einstellungen → E-Mail den E-Mail-Versand einrichten und Empfänger eintragen. Umsatz, Tankbelege und Gutscheine des Vormonats kommen dann Anfang jedes Monats per E-Mail. Du startest mit dem Standard-Design oder lädst ein eigenes Hintergrundbild (PNG/JPG) hoch.
2. Am Terminal den Gutschein ausfüllen. Barverkäufe bestätigt ein Mitglied per Chip oder PIN. Kartenzahlung läuft per SumUp-QR-Code.
3. Den Gutschein drucken oder als PDF speichern.

Mit Vereinsflieger kannst du unter **Gutscheine → Vereinsflieger** die automatische Übertragung einschalten. Verkaufte Gutscheine erscheinen dann in der Gutscheinverwaltung von Vereinsflieger, eingelöste und gelöschte bekommen dort den passenden Status.

Für den Versand per E-Mail trägst du unter **Einstellungen → E-Mail** deinen SMTP-Zugang ein. Eingelöste Gutscheine markierst du in der Liste der verkauften Gutscheine.

### Veranstaltungen

Für Sommerfest & Co.: eigene Preisliste, mehrere Handys als Kassen, Abrechnung je Fest.

1. Unter **Feste → Neue Veranstaltung** einen Namen vergeben. Die Preisliste übernimmst du aus den Artikeln der Kantine (mit Gastpreisen), von einem früheren Fest oder fängst leer an.
2. Unter **Handys verbinden** erscheint ein QR-Code. Helfer scannen ihn, geben ihren Namen ein und kassieren, bar (mit Wechselgeldrechner) oder mit Karte. Verkäufe können sie unter **Meine Kasse** selbst stornieren.
3. Unter **Abrechnung** siehst du die Einnahmen je Helfer und je Artikel und lädst alles als Excel-Datei herunter.
4. Mit **Veranstaltung beenden** wird der QR-Code ungültig.

Die Handys müssen im selben WLAN sein wie der Raspberry Pi. Eine App oder Anmeldung brauchen sie nicht. „Karte“ hält nur fest, dass mit Karte bezahlt wurde, den Betrag gibst du selbst in dein Kartenterminal ein. Fest-Verkäufe ändern weder Guthaben noch Lagerbestand und stehen nicht im Tagesabschluss der Kantine.

## Backup

Die Kantine sichert jeden Tag Datenbank, Einstellungen und Bilder auf dem Gerät und behält die letzten 14 Stände. Unter **Einstellungen → System** kannst du zusätzlich einen USB-Stick wählen oder das Backup täglich oder wöchentlich per E-Mail verschicken. Dort stellst du auch ein Backup wieder her, aus der Liste oder aus einer Datei. Der Stand davor wird vorher gesichert.

Die `.env` mit deinen Zugangsdaten ist nicht im Backup. Das Backup enthält Mitgliederdaten, bewahre es entsprechend auf.

## E-Mails an Mitglieder

Unter **Einstellungen → E-Mail** lassen sich einzeln einschalten (ab Werk aus):

- **Warnung bei knappem Guthaben**, sobald das Guthaben unter einen Betrag deiner Wahl fällt
- **Monatlicher Kontoauszug** an alle, die im Vormonat gekauft oder aufgeladen haben

Die E-Mail-Adresse trägst du unter **Benutzer** ein oder importierst sie per CSV (Spalte `E-Mail`) oder aus Vereinsflieger. Je Mitglied lässt sich jede Benachrichtigung abwählen.

## Integrationen

### SumUp (Kartenzahlung)

Ermöglicht Gastkäufe per EC-/Kreditkarte direkt am Kartenlesegerät oder per QR-Code auf dem Smartphone – kein Bargeld nötig.

**Voraussetzungen**

- SumUp-Geschäftskonto auf [sumup.com](https://sumup.com)
- SumUp-Terminal (Solo, Air o.ä.), mit dem WLAN verbunden
- API-Zugang im [SumUp Developer Portal](https://developer.sumup.com)

**Zugangsdaten**

| Feld | Beschreibung | Fundort |
|---|---|---|
| **API-Key** | Persönlicher API-Schlüssel (`sup_sk_…`) | [me.sumup.com → Einstellungen → API-Schlüssel](https://me.sumup.com/de-de/settings/api-keys) |
| **Händlercode (Merchant Code)** | Händler-Kurzcode | SumUp-App oder Dashboard → Profil |
| **Terminal-ID** | Seriennummer des Lesegeräts | SumUp Solo → Gerätestatus oder Aufkleber auf dem Gerät |

**Einrichtung**

1. Auf [me.sumup.com → Einstellungen → API-Schlüssel](https://me.sumup.com/de-de/settings/api-keys) einloggen → neuen Schlüssel erstellen und kopieren.
2. Unter **Einstellungen → Integrationen** den Schalter **SumUp-Kartenzahlung** einschalten, dann API-Key, Händlercode und Terminal-ID eintragen, **speichern** und die **Verbindung testen**.
3. Unter **Einstellungen → Kasse** den Gästeverkauf und die Kartenzahlung per Terminal und/oder QR-Code aktivieren.
4. Für jedes Produkt, das Gäste kaufen dürfen: Admin-Panel → **Produkte** → Produkt bearbeiten → **Gastpreis** setzen.

Nach der Einrichtung erscheint beim Gastverkauf die Zahlungsauswahl: **Kartenzahlung – Terminal**, **Kartenzahlung – QR-Code** oder **Barzahlung**.

### Vereinsflieger (für Luftsportvereine)

Für Vereine, die Vereinsflieger als Vereinsverwaltung nutzen: Mitglieder und Artikel lassen sich per API synchronisieren, Transaktionen werden automatisch exportiert.

- **Verkäufe** werden sofort übertragen. Ist Vereinsflieger oder das Internet nicht erreichbar, versucht die Kantine es erneut, erst nach zehn Minuten, dann in größeren Abständen bis höchstens eine Stunde. Wartende Buchungen siehst du unter **Einstellungen → Integrationen → Abgleich mit Vereinsflieger**.
- **Stornos:** Wurde der Verkauf schon übertragen, bucht die Kantine ihn mit negativer Menge zurück.
- **Mitglieder-Import** legt neue an, übernimmt geänderte Chips und deaktiviert Mitglieder, deren Austrittsdatum vorbei ist (Administratoren ausgenommen).
- **Artikel-Import** nimmt den heute gültigen Preis.
- **Lagerbestand:** Mit dem Schalter im selben Bereich holt die Kantine stündlich den Bestand aller Bestandsartikel aus Vereinsflieger.

**Voraussetzungen**

- Eigener Vereinsflieger-Benutzer für die Kantine (Rechte siehe [Handbuch, Abschnitt 10.1](docs/HANDBUCH.md))
- Ein VFL-„App-Key" (einmalig im VFL-Portal erstellen)

**Zugangsdaten**

| Feld | Beschreibung | Fundort |
|---|---|---|
| **Benutzername** | VFL-Login-E-Mail | Benutzer für die Kantine |
| **Passwort** | VFL-Login-Passwort | Benutzer für die Kantine |
| **App-Key** | 32-stelliger API-Schlüssel | VFL → Administration → Verein → Einstellungen → REST Interface |
| **Vereins-ID** | Numerische Vereins-ID | VFL → Verwaltung → Vereinsdaten |
| **Sachkonto** | Sachkonto für Kantinenverkäufe | VFL → Administration → Finanzen → Sachkonten |
| **Geschäftsbereich** | Geschäftsbereich-ID | VFL → Administration → Finanzen → Geschäftsbereiche |

**Einrichtung**

1. Unter **Einstellungen → Integrationen** den Schalter **Vereinsflieger** einschalten.
2. Die Zugangsdaten eingeben und **speichern**.
3. Unter **Benutzer** auf **Vereinsflieger importieren** klicken, um die Mitglieder zu laden.
4. Unter **Produkte** auf **Artikel aus Vereinsflieger laden** klicken.

> Transaktionen werden automatisch im Hintergrund nach VFL exportiert. Gastverkäufe werden dabei mit Preis 0 exportiert.

## Entwicklung

Benötigt Python 3.11 oder neuer und Node.js 24 oder neuer.

```bash
# Backend
python -m venv .venv
source .venv/bin/activate      # Windows: .venv\Scripts\activate
pip install -r requirements.txt
cd Backend
uvicorn main:app --reload --port 8000
```

```bash
# Frontend (zweites Terminal), Dev-Server auf Port 3000 mit Proxy zum Backend
cd kantine-web
npm install
npm run dev
```

Das Backend ist in FastAPI mit SQLite geschrieben, das Frontend in React mit Vite. Die API-Dokumentation liegt unter `/docs`.

```
Backend/        API, Datenmodell, Integrationen
  api/          Routen nach Themen (Benutzer, Produkte, Buchungen …)
  frontend/     gebautes Web-Frontend
kantine-web/    Frontend-Quellcode
raspi/          Installation, Start, Kiosk, Updates
docs/           Screenshots
tools/          Release bauen und signieren
```

### Release veröffentlichen

Einmalig `tools/sign-release.sh --init` ausführen und `raspi/release-signers` committen. Den privaten Schlüssel (`~/.ssh/vereinskantine-release`) getrennt sichern und nie zu GitHub hochladen. Wer einen Fork betreibt, legt einen eigenen Schlüssel an.

Je Release, nachdem der Stand auf `main` gepusht ist (in Git Bash):

```bash
tools/sign-release.sh --publish v1.2.0
```

Das setzt das Tag auf `origin/main`, wartet auf die Tests und den Release-Entwurf, baut und signiert das Paket, lädt beide Dateien hoch und veröffentlicht das Release. Dafür braucht es einmalig die GitHub CLI (`winget install GitHub.cli`, dann `gh auth login`).

Ohne GitHub CLI:

1. Tag setzen und pushen (`git tag v1.2.0 && git push origin v1.2.0`). GitHub legt einen Release-Entwurf an.
2. `tools/sign-release.sh v1.2.0` ausführen.
3. Beide Dateien aus `dist/` an den Entwurf hängen und ihn veröffentlichen.

## Lizenz

© 2026 Moritz Söhl. Veröffentlicht unter der [GNU Affero General Public License v3.0](LICENSE), ohne jede Gewährleistung.
