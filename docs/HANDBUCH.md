# VereinsKantine – Handbuch

## 1 Überblick

VereinsKantine ist eine Kasse für Vereinsheime: Mitglieder melden sich am Touchscreen an und kaufen auf Guthaben. Verwaltet wird alles im Browser. Sie läuft auf einem Raspberry Pi im Netz des Vereins.

> **Vor dem Einsatz klären:** Eine technische Sicherheitseinrichtung (TSE) nach KassenSichV ist nicht eingebaut. Fragt Steuerberatung oder Finanzamt, ob ihr eine TSE oder eine Belegausgabe braucht, auch bei reinem Guthabenbetrieb. Es gibt keinen Support und keine Gewährleistung.

| Wer | Darf | Zugang |
| --- | --- | --- |
| Mitglied | Einkaufen, eigenes Guthaben und Verlauf sehen | Kasse: RFID-Karte oder PIN |
| Verwalter | Das Tagesgeschäft: Dashboard, Transaktionen mit Storno, Mitglieder, Produkte, Kategorien, Zusatzmodule | Verwaltung: Benutzername und Passwort |
| Administrator | Alles, zusätzlich Verwalter- und Administrator-Konten, Status und Einstellungen | Verwaltung: Benutzername und Passwort |
| Gast | Kaufen zum Gastpreis, bar oder mit Karte | Kasse, falls Gästeverkauf eingeschaltet ist |

| Adresse | Wofür |
| --- | --- |
| `http://<IP-des-Pi>:8000/` | Verwaltung |
| `http://<IP-des-Pi>:8000/kasse` | Kasse |
| `http://<IP-des-Pi>:8000/konto` | Guthaben und Verlauf auf dem eigenen Handy |
| `http://<IP-des-Pi>:8000/tank` | Terminal an der Tankstelle (Zusatzmodul) |
| `http://<IP-des-Pi>:8000/gutschein` | Gutschein-Terminal (Zusatzmodul) |

## 2 Installation und Ersteinrichtung

Ein Skript installiert alles und richtet den Pi als Kasse ein.

### 2.1 Voraussetzungen

- Raspberry Pi ab Modell 3 oder Zero 2 W mit 64-Bit-Raspberry-Pi-OS mit Desktop (mit Autologin), möglichst nur als Kasse genutzt
- Touchscreen
- Internetverbindung und ein Benutzer mit sudo-Rechten
- optional: RFID-Leser, Barcode-Scanner, Türschloss über GPIO-Relais, SumUp-Kartenleser

### 2.2 Installieren

```bash
curl -fsSL https://raw.githubusercontent.com/msoehl/vereinskantine/main/raspi/bootstrap.sh | bash
```

Das Skript lädt das neueste Release nach `~/vereinskantine` und richtet den Backend-Dienst und den automatischen Start der Kasse im Vollbild ein, dazu eine Regel, die dem Benutzer nur den Neustart der Dienste erlaubt. Am Ende **startet der Pi neu**. Mit `bash -s -- --no-reboot` entfällt der Neustart. Drehung und Touch-Zuordnung des Displays stellst du vorher in Pi OS unter **Einstellungen → Bildschirmkonfiguration** ein.

### 2.3 Erstmals einrichten

1. Öffne `http://<IP-des-Pi>:8000/` an einem Gerät im selben Netz.
2. Der Einrichtungsassistent fragt nach Vereinsname und Admin-Passwort. Mach das sofort, denn bis dahin gilt das Standardpasswort `admin`.
3. Melde dich als `admin` mit deinem neuen Passwort an.
4. Lege Kategorien und Produkte an, dann die Mitglieder (Kapitel 4 und 5).
5. Gib dem Pi im Router eine feste IP-Adresse. Sonst werden ausgedruckte QR-Codes ungültig.

Weitere Kassengeräte und Terminals aktivierst du einmalig mit dem Kassen-Token aus **Einstellungen → Geräte**.

Das System nutzt unverschlüsseltes HTTP und ist nur für das lokale Netz gedacht. Gib den Port nicht ins Internet frei.

## 3 Verkaufen an der Kasse

Einkaufen geht in drei Schritten: anmelden, Produkte antippen, buchen. Das Geld wird vom Guthaben abgezogen.

### 3.1 Anmelden

- **Mit Karte:** RFID-Karte an den Leser halten. Beim ersten Mal legst du einen PIN fest und bestätigst ihn.
- **Ohne Karte:** **Mit PIN anmelden** antippen, deinen Namen suchen, PIN eingeben.

![Startbildschirm der Kasse](screenshot-kasse-login.png)

*Abb. 1: Startbildschirm der Kasse*

### 3.2 Einkaufen

1. Oben eine Kategorie wählen und Produkte antippen. Mit Barcode-Scanner reicht es, den Artikel zu scannen.
2. Rechts im Warenkorb Menge und Summe prüfen.
3. Bezahlen antippen und auf „Buchung erfolgreich!“ warten.
4. Vertippt? Auf der Bestätigung steht 5 Sekunden lang **Rückgängig**. Ein Tipp nimmt die Buchung zurück, der Warenkorb bleibt zum Korrigieren. Bei Kartenzahlungen gibt es das nicht, dort muss das Geld in SumUp zurückgebucht werden.

![Kasse mit Produkten und Warenkorb](screenshot-kasse-produkte.png)

*Abb. 2: Produkte links, Warenkorb und Guthaben rechts*

Nach 3 Minuten ohne Eingabe meldet die Kasse automatisch ab.

### 3.3 Weitere Funktionen

| Funktion | So geht's |
| --- | --- |
| Für ein anderes Mitglied kaufen | **Für andere kaufen** antippen und das Mitglied wählen. Im Protokoll steht, wer gebucht hat. |
| Freigetränke | Kauft jemand einen Kasten, füllt das den Pool. Solange er gefüllt ist, sind passende Getränke mit **FREI** markiert. |
| Verlauf ansehen | **Verlauf** zeigt deine letzten Transaktionen. |
| PIN ändern | Im Menü **PIN ändern**: alten PIN, dann zweimal den neuen. |
| Guthaben aufladen | **+ Aufladen** (wenn Kartenzahlung eingerichtet ist), Betrag wählen und den QR-Code mit dem Handy bezahlen. Sonst bucht es ein Verwalter. |
| Türschloss | Beim Anmelden öffnet es, beim Abmelden schließt es. Verwalter und Administratoren können es dauerhaft öffnen. |

### 3.4 Mein Konto auf dem Handy

Mitglieder sehen ihr Guthaben und ihre Buchungen je Monat auf dem eigenen Handy.

Einmalig: Unter **Einstellungen → Kasse → Handy-Ansicht für Mitglieder** den QR-Code erzeugen, **Aushang drucken** und im Vereinsheim aufhängen.

1. Ins Vereins-WLAN einwählen und den QR-Code scannen.
2. Den eigenen Namen suchen und den Kassen-PIN eingeben.

Nach 5 Minuten ohne Eingabe wird abgemeldet. Wer den PIN noch nicht festgelegt hat, macht das zuerst an der Kasse.

| Funktion | So geht's |
| --- | --- |
| Falsche Buchung melden | Beim Eintrag **Stimmt nicht?** antippen und kurz beschreiben. Die Meldung steht im Dashboard, ein Verwalter storniert oder lehnt ab. |
| Guthaben aufladen | **Aufladen**, Betrag wählen und auf der Seite von SumUp bezahlen. Nur mit eingerichteter Kartenzahlung und Guthaben-System. Das Handy braucht dafür Internet. |
| PIN ändern | **PIN ändern**: alten PIN, dann zweimal den neuen. |

### 3.5 Gastverkauf

1. Auf dem Startbildschirm **Gästeverkauf** antippen.
2. Produkte wählen. Gäste sehen nur den Gastpreis.
3. Zahlungsart wählen: bar, Kartenterminal oder QR-Code.
4. Bei Barzahlung bestätigt ein Mitglied mit Karte oder PIN.

Mit **Mitgliederpreis freigeben** kann ein Mitglied dem Gast die günstigeren Preise erlauben.

> Erscheint „Keine Verbindung zum Server – Buchungen werden nicht gespeichert!“, dann nichts verkaufen, bis die Meldung weg ist.

## 4 Verwaltung, Produkte und Preise

Öffne die Verwaltung im Browser und melde dich mit Benutzername und Passwort an. Nach 10 Minuten ohne Eingabe wirst du abgemeldet.

Das **Dashboard** zeigt Umsatz von heute, Warnungen (negatives Guthaben, niedriger Bestand, Kasse offline), den Freigetränke-Pool und die verbundenen Kassen. Die Karte **Was fehlt noch?** listet Produkte ohne Bild, ohne EAN und (bei Gastverkauf) ohne Gastpreis. Ein Klick auf den Namen öffnet das Produkt.

![Dashboard der Verwaltung](screenshot-admin-dashboard.png)

*Abb. 3: Dashboard*

### 4.1 Kategorien anlegen

Kategorien erscheinen an der Kasse als Reiter.

1. **Kategorien** öffnen.
2. Name eingeben, Farbe wählen, **Hinzufügen**.
3. Die Reihenfolge änderst du am Computer, indem du eine Zeile mit der Maus ziehst.

### 4.2 Produkte anlegen

Unter **Produkte** legst du ein neues Produkt an. Name, Preis und Kategorie sind Pflicht.

| Feld | Bedeutung |
| --- | --- |
| Preis € (Mitglied) | Wird vom Guthaben abgezogen |
| Gastpreis € | Preis im Gastverkauf. Ohne Gastpreis können Gäste das Produkt nicht kaufen. |
| MwSt. (%) | Steuersatz für die Auswertung |
| EAN / Barcode | Zum Scannen an der Kasse. Mit **Scannen** direkt einlesen. Mit **Strichcodes drucken** bekommen Produkte ohne EAN einen eigenen Code, und ein Blatt mit allen Codes, nach Kategorien geordnet, wird gedruckt. Das Blatt hängst du an der Kasse aus: ein Scan legt das Produkt in den Warenkorb. |
| Lagerbestand | Optional, zählt bei jedem Verkauf herunter |
| Produktbild | Foto für die Kachel an der Kasse. Nach der Auswahl legst du den Ausschnitt fest, der Rahmen ist schon auf den Bildinhalt gesetzt und lässt sich verschieben und ziehen. |

![Produktliste](screenshot-admin-produkte.png)

*Abb. 4: Produktliste, nach Kategorien geordnet*

Ein Produkt mit einem Mitgliederpreis von 0 € und einem Gastpreis können nur Gäste kaufen.

**Suchen, sortieren, gemeinsam ändern:** Das Suchfeld über der Liste findet nach Name, Kategorie und EAN. Ein Klick auf **Name**, **Preis** oder **Bestand** sortiert die Liste. Mit den Haken markierst du mehrere Produkte und änderst über **Gemeinsam ändern** Kategorie, Mehrwertsteuer, Gastpreis, Mindestbestand oder alle Preise um einen Prozentsatz. Nur angekreuzte Zeilen werden geändert. Die Reihenfolge an der Kasse änderst du mit den Pfeilen **nach oben** und **nach unten** oder durch Ziehen. Bei Suche und Sortierung ist das ausgeschaltet.

**Inventur und Einkaufsliste** (bei eingeschaltetem Lagerbestand): **Inventur** öffnet ein Fenster, in dem du Artikel mit dem Barcode-Scanner einliest. Jeder Scan zählt einen dazu, die Menge lässt sich auch eintippen. **Bericht drucken** erstellt eine Liste mit den Abweichungen zum Bestand (Soll, gezählt, Differenz). Vereinsflieger bekommt dabei nichts, Abweichungen trägst du dort selbst nach. Nur wenn **Lagerbestand aus Vereinsflieger übernehmen** aus ist, kannst du die Zählung zusätzlich mit **Als Bestand übernehmen** in die Kantine übernehmen. Beim Produkt legst du den **Mindestbestand** fest (ohne Angabe gilt 5). **Einkaufsliste** druckt alle Produkte darunter, nach Kategorien geordnet.

### 4.3 Jugendschutz

Beim Produkt stellst du unter **Jugendschutz** **Ab 16** oder **Ab 18 Jahren** ein, beim Mitglied unter **Benutzer** das **Geburtsdatum** (auch per CSV-Spalte `Geburtsdatum`).

- Ist ein Mitglied zu jung, nimmt die Kasse den Artikel nicht an.
- **Ohne hinterlegtes Geburtsdatum wird nicht geprüft.**
- Gäste bestätigen ihr Alter selbst per Knopfdruck. Das ersetzt keine Ausweiskontrolle.
- Bei Veranstaltungen wird nichts gesperrt. Die Helfer sehen am Handy den Hinweis, das Alter zu prüfen. Die Grenze kommt vom Produkt und lässt sich in der Preisliste ändern.

### 4.4 Freigetränke

1. Beim Kasten **Kasten-Produkt** einschalten und eintragen, wie viele Freigetränke er enthält (z. B. 24).
2. Beim Getränk **Freigetränk** einschalten und unter **Aus Kasten-Pool(s) abziehen** den Kasten wählen.

Kauft nun jemand den Kasten, sind so viele Getränke für alle kostenlos. Den Pool kannst du im Dashboard zurücksetzen.

## 5 Mitglieder und Zugänge

Verwalter und Administratoren verwalten die Mitglieder unter **Benutzer**. Verwalter- und Administrator-Konten sowie Rollen ändert nur ein Administrator.

![Benutzerliste](screenshot-admin-benutzer.png)

*Abb. 5: Benutzerliste mit Guthaben*

### 5.1 Mitglied anlegen

1. **+ Neuer Benutzer** klicken.
2. Benutzername eintragen.
3. Optional eine Karte zuordnen: **Einlesen** klicken und die Karte innerhalb von 90 Sekunden an den Leser der **Kasse** halten.
4. Optional E-Mail-Adresse eintragen.
5. Rolle wählen. Verwalter und Administratoren brauchen ein Passwort mit mindestens 6 Zeichen und den Schalter **Admin-Zugang**.
6. **Benutzer hinzufügen** klicken.

Den PIN legt das Mitglied selbst an der Kasse fest.

### 5.2 Viele Mitglieder auf einmal

- **CSV importieren:** Datei wählen und angeben, wie die Spalten für Vorname und Nachname heißen. RFID und Mitgliedsnummer sind optional.
- **Vereinsflieger importieren:** siehe Kapitel 10.

### 5.3 Aufgaben im Alltag

| Aufgabe | So geht's |
| --- | --- |
| Guthaben aufladen | Geldbörsen-Symbol, Betrag eingeben. Positiv lädt auf, negativ bucht ab. |
| Kontoauszug ansehen | Beleg-Symbol, Monat wählen, bei Bedarf **Excel exportieren** |
| PIN vergessen | Schlüssel-Symbol. Beim nächsten Anmelden wird ein neuer PIN festgelegt. |
| Karte verloren | Mitglied bearbeiten, neue Karte einlesen oder das Feld leeren |
| Überziehen erlauben oder begrenzen | Mitglied bearbeiten, **Maximales Minus-Guthaben** eintragen |
| Ausgaben deckeln | Mitglied bearbeiten, **Monatsbudget** eintragen |
| An der Kasse sperren | Mitglied bearbeiten, **Kasse aktiv** ausschalten |
| Löschen | Papierkorb-Symbol. Lässt sich nicht rückgängig machen. |

## 6 Umsätze, Storno und Abrechnung

Alle Verkäufe stehen unter **Transaktionen**, nach Monaten geordnet.

![Transaktionen](screenshot-admin-transaktionen.png)

*Abb. 6: Buchungen eines Monats*

- **Suchen:** nach Benutzer oder Produkt, filterbar nach Art der Buchung (Mitgliedskauf, Gastverkauf, für ein anderes Mitglied).
- **Stornieren:** Buchung öffnen, **Transaktion stornieren** und bestätigen. Das lässt sich nicht rückgängig machen. Eine Buchung, die eben erst an der Kasse entstand, nimmt die Kasse selbst mit **Rückgängig** zurück.
- **Monatsabrechnung:** Monat wählen, **Monat als Excel**. Die Datei enthält alle Buchungen, verkaufte Mengen je Produkt, Umsätze je Mitglied, Gastverkäufe und eine Zusammenfassung.
- **Tagesabschluss:** zeigt für einen Tag Gesamtumsatz, Barzahlungen, Kartenzahlungen und Guthabenzahlungen (je Anzahl und Summe), Freigetränke, Mehrwertsteuer und Umsatz je Produkt und Kategorie. Auch als Excel exportierbar.

**Kasse zählen:** Am Ende eines Tages mit Bargeld vergleichst du den Bestand mit den Barzahlungen im Tagesabschluss. Verkäufe von Veranstaltungen stehen dort nicht, sie haben eine eigene Abrechnung.

## 7 Gutscheine

Gutscheine (z. B. für Schnupperkurse) werden am eigenen Terminal verkauft, gedruckt oder per E-Mail verschickt. Das Modul schaltest du unter **Einstellungen** ein.

### 7.1 Vorbereiten

1. Unter **Gutscheine → Gutscheinarten** Name, Preis und Eingabefelder festlegen. Bei **Preis** wählst du **Fester Preis**, **Preis pro Einheit** (z. B. je Stunde) oder **Grundpreis + Aufpreis** (z. B. je angefangene 100 m Ausklinkhöhe) und füllst die Lücken in den Sätzen darunter aus.
2. Mit **Design bearbeiten** Texte, Formen, QR-Code und euer Logo anordnen; mit **+** und **−** lässt sich die Vorlage vergrößern. Ein fertiges Design lässt sich auf andere Arten kopieren.
3. Gültigkeit je Art einstellen. Standard ist der 31.12. drei Jahre nach Ausstellung, oder **Ohne Ablaufdatum**.
4. Wer will, legt je Art ein **Nummernmuster** fest, z. B. `SF-{JJJJ}-{NNN}` für `SF-2026-001`. `{JJJJ}` und `{JJ}` stehen für das Jahr, `{NNN}` für die laufende Nummer (mit Jahr im Muster beginnt sie jedes Jahr neu), `{XXXX}` für Zufallszeichen. Rein laufende Nummern lassen sich erraten; `{XX}` am Ende hilft dagegen. Wird der neueste Gutschein gelöscht, bekommt der nächste dieselbe Nummer. Ohne Muster beginnt die Nummer mit `GS-` und hat 8 Zufallszeichen.
5. Für den E-Mail-Versand unter **Einstellungen → E-Mail** den SMTP-Zugang eintragen.

### 7.2 Verkaufen

1. Terminal `/gutschein` öffnen, **Gutschein verkaufen**, Art wählen und ausfüllen.
2. Bar oder mit Karte bezahlen. Barzahlung bestätigt ein Mitglied per Chip oder PIN.
3. Gutschein drucken oder als PDF speichern.

### 7.3 Einlösen

1. Am Terminal **Gutschein einlösen** wählen.
2. Code eintippen, scannen oder den QR-Code mit dem Handy fotografieren.
3. Ein Mitglied bestätigt mit PIN oder Chip.

In der Verwaltung siehst du alle verkauften Gutscheine als offen, eingelöst oder abgelaufen. Ein versehentliches Einlösen lässt sich dort zurücknehmen.

## 8 Tankstelle

Die Tankstelle erfasst Tankbelege für Flugzeuge, am Terminal oder mit dem eigenen Handy.

### 8.1 Vorbereiten

1. Modul unter **Einstellungen** einschalten.
2. Unter **Tankstelle → Einstellungen** Kraftstoffsorten und Literpreise eintragen.
3. Unter **Tankstelle → Flugzeuge** Kennzeichen anlegen (Verein, Privat oder Fremd).

### 8.2 Tanken am Terminal

1. Terminal `/tank` öffnen und Flugzeug wählen.
2. Kraftstoff und Menge eingeben, entweder in Litern oder als Zählerstand nach dem Tanken.
3. Als Pilot per Chip oder PIN bestätigen. Wer kein Mitglied ist, wählt **Kein Mitglied (Gast)** und trägt den Namen ein.

### 8.3 Tanken mit dem Handy

Einmalig: Unter **Tankstelle → Handy** den QR-Code erzeugen, **Aushang drucken** und an die Säule hängen. Dort muss WLAN sein.

1. QR-Code scannen.
2. Flugzeug und Menge eingeben. Mit **Zählwerk fotografieren** liest das Handy die Zahl selbst. Prüfe sie vor dem Speichern.
3. Mit dem Kassen-PIN bestätigen.

Gäste ohne Mitgliedskonto nutzen das Terminal. Das steht auch auf dem Aushang.

### 8.4 Abrechnen

Unter **Tankstelle** siehst du die Belege je Monat und lädst sie mit **Excel** herunter. Mit Vereinsflieger bucht **Offene buchen** noch nicht übertragene Belege.

### 8.5 Rechnung für Gäste

Gäste ohne Mitgliedskonto können beim Tanken am Terminal automatisch eine Rechnung als PDF per E-Mail bekommen. Ab Werk ist das aus.

> **Vorher klären:** Rechnet der Verein diese Verkäufe auch über Vereinsflieger ab, bekommt der Kunde zwei Rechnungen. Lasst Rechnungsinhalt und Steuersatz von der Steuerberatung prüfen.

1. E-Mail-Versand einrichten (Abschnitt 11.1).
2. Unter **Tankstelle → Einstellungen → Rechnung für Gäste** Name und Anschrift des Vereins, Steuernummer, IBAN, Mehrwertsteuersatz (0 = Kleinunternehmer) und Zahlungsziel speichern.
3. **Rechnung automatisch verschicken** einschalten.

Am Terminal gibt der Gast dann Straße, Ort, E-Mail und Zahlart an: **Überweisung** (nur mit hinterlegter IBAN) oder Karte. Ist SumUp eingerichtet, zahlt er am **Kartenterminal** oder per **QR-Code**, und der Beleg entsteht erst nach bestätigter Zahlung. Ohne SumUp wird **Karte bezahlt** nur vermerkt. Bargeld ist nicht vorgesehen.

- **Aussehen:** **Design bearbeiten** ordnet Texte, Logo und Briefbogen an. Die Pflichtangaben lassen sich nicht entfernen. **Vorschau** zeigt das gespeicherte Design.
- **E-Mail-Text:** Für offene und bezahlte Rechnungen gibt es je eine E-Mail-Vorlage.
- **Nachsehen:** In der Belegliste lässt sich jede Rechnung herunterladen und erneut verschicken.
- **Kein Storno:** Eine Rechnung lässt sich weder ändern noch stornieren. Eine Korrektur muss der Kassenwart außerhalb der Kantine ausstellen. Wird der Beleg gelöscht, bleibt die Rechnung gespeichert, ist aber in der Verwaltung nicht mehr abrufbar.
- **Aufbewahren:** Die Rechnungen stecken in der Datenbank und damit im Backup. Beachtet die gesetzlichen Aufbewahrungsfristen.

## 9 Veranstaltungen

Für Sommerfest und Co. bekommt jede Veranstaltung eine eigene Preisliste, und Helfer kassieren mit ihrem Handy.

### 9.1 Vor dem Fest

1. Modul unter **Einstellungen** einschalten.
2. **Feste → Neue Veranstaltung**, Name eingeben.
3. Preisliste aus den Kantinen-Artikeln (mit Gastpreisen) oder von einem früheren Fest übernehmen oder leer anfangen.
4. Preise anpassen und **Preisliste speichern**.

### 9.2 Während des Fests

1. Unter **Handys verbinden** den QR-Code zeigen. Das Handy muss im WLAN der Kantine sein, eine App ist nicht nötig.
2. Der Helfer scannt, gibt seinen Namen ein und kassiert: Artikel antippen, **Kassieren**, bar (mit Wechselgeldrechner) oder Karte.
3. Fehlbuchungen storniert der Helfer unter **Meine Kasse**.

„Karte“ hält nur fest, wie bezahlt wurde. Den Betrag tippst du selbst in euer Kartenterminal.

### 9.3 Nach dem Fest

1. **Abrechnung** öffnen. Sie zeigt je Helfer, wie viel Bargeld abzugeben ist (ohne Wechselgeld vom Anfang), und die verkauften Artikel.
2. Die Abrechnung mit **Excel** herunterladen.
3. **Veranstaltung beenden**. Der QR-Code wird ungültig, die Abrechnung bleibt.

Fest-Verkäufe ändern weder das Guthaben noch den Lagerbestand der Kantine.

### 9.4 Lagerbestand beim Fest

Wenn du wissen willst, wie viel noch da ist, setzt du beim Anlegen den Haken **Lagerbestand führen**. Nachträglich lässt er sich nicht setzen.

1. In der **Preisliste** je Artikel die mitgebrachte Menge unter **Bestand** eintragen. Leere Felder werden nicht gezählt.
2. Die Handys zeigen je Artikel „noch 12“ oder „ausverkauft“. Du kannst trotzdem weiterverkaufen.
3. Kommt Nachschub, erhöhst du die Menge.
4. Unter **Abrechnung** und im Excel-Export steht je Artikel, wie viel mitgebracht, verkauft und übrig ist. Stornos zählen nicht als verkauft.

## 10 Anbindungen

Vereinsflieger und SumUp sind optional und werden unter **Einstellungen → Integrationen** eingerichtet.

### 10.1 Vereinsflieger

#### In Vereinsflieger vorbereiten

**Eigener Benutzer für die Kantine.** Lege einen Benutzer nur für die Kantine an, mit Status aktiv oder passiv, und gib ihm eine eigene Rolle, zum Beispiel **API Vereinskantine**. Der Rollenname darf nicht mit „Vereinskantine“ beginnen, sonst wird der Benutzer selbst als Mitglied importiert.

Diese Rechte braucht die Rolle. Rechte mit `*` wirken in Vereinsflieger nur bei Status aktiv oder passiv.

| Bereich | Rechte |
| --- | --- |
| Mitgliederverwaltung | Daten anzeigen, Mitgliederdaten bearbeiten |
| Allg. Verkauf | Daten anzeigen, Verkauf - Neue Daten erfassen, Artikel - Daten anzeigen |
| Gutscheinverwaltung (nur mit Gutscheinen) | Daten anzeigen, Neue Gutscheine erfassen, Gutscheine aktivieren, Gutscheine bearbeiten |

**Mitglieder.** Jedes Mitglied, das die Kantine nutzen soll, braucht eine Rolle, die mit **Vereinskantine** beginnt, und eine Mitgliedsnummer. Den RFID-Chip übernimmt die Kantine aus dem Eintrag **RFID-Transponder**.

**Artikel.** Importiert werden nur Artikel mit genau dem Sachkonto, das du in der Kantine einträgst. Hat ein Artikel zwei gleichzeitig gültige Preise, ist der höhere der Gastpreis. Vor dem Import hakst du an, welche Artikel übernommen werden. Abgewählte kommen auf eine Sperrliste: Name und Preis in der Kantine bleiben dann unverändert, bis du sie wieder anhakst. Der Lagerbestand verknüpfter Produkte wird weiter übernommen. In der Kantine gelöschte Produkte sind nicht vorausgewählt.

**Gäste (nur mit Gastverkauf).** Lege einen eigenen Benutzer für Gäste an und gib ihm eine freie Mitgliedsnummer, die kein Mitglied hat (zum Beispiel 99999). Seine Rolle darf nicht mit „Vereinskantine“ beginnen, sonst wird er als Mitglied importiert.

#### In der Kantine einrichten

| Feld | Fundort in Vereinsflieger |
| --- | --- |
| Benutzername, Passwort | Zugang des eigenen Benutzers für die Kantine |
| App-Key (32 Zeichen) | Administration → Verein → Einstellungen → REST Interface |
| Vereins-ID | Administration → Vereinsdaten |
| Sachkonto | Administration → Finanzen → Sachkonten |
| Geschäftsbereich (meist 1) | Administration → Finanzen → Geschäftsbereiche |

1. Unter **Einstellungen → Integrationen** den Schalter **Vereinsflieger** einschalten, Daten eintragen, **Speichern**, **Verbindung testen**.
2. Unter **Benutzer** auf **Vereinsflieger importieren** klicken.
3. Unter **Produkte** auf **Artikel aus Vereinsflieger laden** klicken.
4. Nur mit Gastverkauf: Die Nummer des Gast-Benutzers in der Karte **Abgleich mit Vereinsflieger** unter **Mitgliedsnummer für Gastverkäufe** eintragen und **Speichern**.
5. Eine Testbuchung machen und in Vereinsflieger prüfen, ob sie angekommen ist.

Meldet der Import „401 Unauthorized“, fehlt das Recht **Mitgliederdaten bearbeiten** oder der Benutzer ist nicht aktiv oder passiv.

#### Danach gilt

- Verkäufe werden sofort übertragen. Klappt das nicht, versucht die Kantine es erneut, erst nach 10 Minuten, dann in größeren Abständen bis höchstens eine Stunde. **Jetzt übertragen** versucht es sofort. Wartende Buchungen stehen unter **Abgleich mit Vereinsflieger**.
- Ein Storno wird mit negativer Menge zurückgebucht.
- Verkäufe an Mitglieder oder Gäste ohne Mitgliedsnummer werden nicht übertragen und auch nicht nachgeholt.
- Der Mitglieder-Import legt neue Mitglieder an, übernimmt geänderte Chips und deaktiviert Ausgetretene (außer Administratoren).
- Auf Wunsch holt die Kantine stündlich den Lagerbestand.
- Gastverkäufe werden mit Preis 0 übertragen.
- Vereinsflieger erlaubt 500 Anfragen je Tag und App-Key und untersagt die kommerzielle Nutzung der Schnittstelle. Jede verkaufte Position zählt als eine Anfrage.

### 10.2 Kartenzahlung mit SumUp

Du brauchst ein SumUp-Geschäftskonto, einen API-Schlüssel und für Zahlungen am Gerät ein SumUp-Terminal.

1. Schlüssel unter [me.sumup.com](https://me.sumup.com/de-de/settings/api-keys) erstellen.
2. Schalter **SumUp-Kartenzahlung** einschalten, API-Key, Händlercode und Terminal-ID eintragen, speichern, Verbindung testen.
3. Unter **Einstellungen → Kasse** den Gästeverkauf und die gewünschten Zahlungsarten einschalten.
4. Bei jedem Produkt für Gäste einen **Gastpreis** setzen.

## 11 Einstellungen, Backup und Updates

Nur Administratoren sehen **Einstellungen**. Änderungen mit Speichern-Knopf gelten erst nach dem Speichern.

![Einstellungen](screenshot-admin-einstellungen.png)

*Abb. 7: Einstellungen, Reiter Allgemein*

| Einstellung | Wirkung |
| --- | --- |
| Vereinsname, Logo, Bildschirmschoner-Symbol | Aussehen von Kasse und Verwaltung. **Logo entfernen** stellt das Standardlogo wieder her. |
| Wartungsmodus (Reiter Kasse) | Sperrt Kasse und Handyseiten, siehe 11.4 |
| Anmeldung per RFID-Karte | Ist sie ausgeschaltet, geht die Anmeldung nur mit PIN |
| Guthaben-System, Mindestguthaben | Prepaid-Guthaben der Mitglieder |
| Gästeverkauf und Zahlungsarten | Bar, SumUp-Terminal, QR-Code. Mindestens eine muss aktiv sein. |
| Lagerbestand verfolgen | Bestand zählt mit und warnt, wenn er niedrig ist |
| Bestenliste | Wird auf dem Kassenbildschirm angezeigt |
| Türschloss | GPIO-Pin und Relais-Typ, mit **Test öffnen** prüfen |
| Tankstelle, Gutscheinverkauf, Veranstaltungen | Zusatzmodule, ab Werk aus |
| Kassen-Geräte | Jedes weitere Gerät bekommt einen eigenen Token, einzeln widerrufbar |

### 11.1 E-Mails

Unter **Einstellungen → E-Mail** richtest du das E-Mail-Konto des Vereins ein und prüfst es mit **Testmail**. Danach lassen sich einzeln einschalten: Warnung bei knappem Guthaben, monatlicher Kontoauszug an Mitglieder, eine Nachricht bei beanstandeten Buchungen und ein Monatsbericht an den Vorstand. Die Nachricht zu Beanstandungen geht an alle Verwalter mit E-Mail-Adresse, sonst an die Administratoren. Verwalter senden den Monatsbericht unter **Transaktionen → Tagesabschluss**; die Empfänger legt ein Administrator fest.

**E-Mail-Vorlagen:** Direkt darunter änderst du Betreff und Text der Guthabenwarnung, des Kontoauszugs, der Beanstandung und der Gutschein-Mail. Platzhalter wie `{name}` fügst du per Knopfdruck ein, die Vorschau zeigt Beispieldaten, und eine Testmail geht an eine Adresse deiner Wahl. Mit **Mails mit Kopfzeile, Farbe und Logo gestalten** bekommen alle automatischen Mails ein gemeinsames Aussehen als HTML. Ohne diese Option bleiben sie reiner Text. Das Logo sollte ein PNG oder JPG sein. Dazu stellst du Schrift, Schriftgröße, Eckenradius und die Farbe der Karte ein, in der eingerückte Zeilen wie der Gutschein-Code hervorgehoben werden. Wer mehr will, schaltet den **Experten-Modus** ein und bearbeitet das HTML selbst. Platzhalter wie `{inhalt}` (der Text der Mail, Pflicht), `{kopf}` und `{fuss}` fügst du per Knopfdruck ein. Skripte und Formulare sind nicht erlaubt, und nicht jedes Mailprogramm zeigt jedes HTML richtig an. Teste die Mail deshalb mit einer Testmail. **Standard-HTML einfügen** stellt den Ausgangszustand wieder her.

### 11.2 Backup

Die Kantine sichert täglich Datenbank, Einstellungen und Bilder und behält die letzten 14 Stände. Unter **Einstellungen → System** kannst du zusätzlich auf einen USB-Stick oder per E-Mail sichern. Eine Kopie außerhalb des Pi ist wichtig, falls die Speicherkarte ausfällt.

> **Wiederherstellen ersetzt alle Daten**: Mitglieder, Guthaben, Buchungen und Einstellungen. Alles nach dem Backup geht verloren. Der jetzige Stand wird vorher gesichert.

Zugangsdaten für E-Mail und Schnittstellen sind nicht im Backup. Es enthält Mitgliederdaten. Bewahre es entsprechend auf.

### 11.3 Updates

Unter **Einstellungen → System → Updates** auf **Jetzt aktualisieren** klicken oder tägliche automatische Updates einschalten (ab Werk aus). Vorher wird die Datenbank gesichert. Startet die neue Version nicht, kommt der alte Stand zurück. Pakete ohne gültige Signatur des Herausgebers werden nicht installiert.

### 11.4 Wartungsmodus

Unter **Einstellungen → Kasse → Wartungsmodus** sperrst du Kasse, Terminals und Handyseiten, zum Beispiel während einer Inventur oder eines Umbaus. Sie zeigen dann euren Hinweistext. Die Verwaltung bleibt nutzbar, und eine laufende Kartenzahlung wird noch gebucht. Der Modus bleibt an, bis du ihn ausschaltest.

## 12 Probleme lösen

| Problem | Lösung |
| --- | --- |
| Kasse zeigt „Keine Verbindung zum Server“ | Netzwerk prüfen. Unter **Status** den Server neu starten, sonst den Pi neu starten. |
| Kasse fragt nach einem Kassen-Token | Token unter **Einstellungen → Geräte** kopieren und an der Kasse eingeben. |
| „Unbekannte RFID“ | Die Karte ist niemandem zugeordnet. Unter **Benutzer** beim Mitglied einlesen. |
| „Kasse für diesen Benutzer deaktiviert“ | Beim Mitglied **Kasse aktiv** einschalten. |
| PIN gesperrt (20 Fehlversuche in Folge) | Wie bei „PIN vergessen“. Vorher gibt es nach 5, 10 und 15 Fehlversuchen Wartezeiten. |
| PIN vergessen | Verwalter setzt den PIN unter **Benutzer** zurück. Bei Verwalter- und Administrator-Konten macht das ein Administrator. |
| Gast kann ein Produkt nicht kaufen | Beim Produkt einen **Gastpreis** setzen. |
| Gastverkauf lässt sich nicht abschließen | In den Einstellungen eine Zahlungsart einschalten. |
| Handy erreicht die Kantine nicht (Fest, Tankstelle) | Das Handy ins Vereins-WLAN einbuchen. Hat sich die IP des Pi geändert, neuen QR-Code erzeugen. |
| iPhone: App vom Home-Bildschirm verlangt jedes Mal den QR-Code | Symbol löschen, QR-Code erneut scannen und wieder **Zum Home-Bildschirm** wählen. |
| Buchungen fehlen in Vereinsflieger | Unter **Einstellungen → Integrationen → Abgleich mit Vereinsflieger** die Fehlermeldung lesen. |

### 12.1 Befehle auf dem Pi

```bash
systemctl status kantine-kiosk
systemctl restart kantine-kiosk     # Backend
journalctl -u kantine-kiosk -f
```

Das Update-Protokoll liegt in `logs/autoupdate.log`.
