# Changelog

Alle wichtigen Änderungen an VereinsKantine. Die Webseite baut daraus die Seite [soehlsoftware.de/vereinskantine/changelog](https://soehlsoftware.de/vereinskantine/changelog/). Sie zeigt nur Abschnitte mit Versionsnummer.

## Unveröffentlicht

### Neu

- **Artikel-Import mit Auswahl:** Vor dem Import aus Vereinsflieger hakst du an, welche Artikel übernommen werden. Abgewählte kommen auf eine Sperrliste und lassen sich später wieder anhaken.

### Geändert

- **Tagesabschluss:** Bar, Karte und Guthaben stehen getrennt mit Anzahl und Summe da. Der Excel-Export enthält jetzt auch die Mehrwertsteuer.
- **Strengere PIN-Sperre:** Nach 5, 10 und 15 falschen PINs in Folge wird die Wartezeit länger (1, 5 und 15 Minuten). Nach 20 ist der PIN gesperrt, bis der Verwalter ihn zurücksetzt.

### Behoben

- **Kartenzahlung im Gästeverkauf:** Die Kantine bucht bezahlte Verkäufe auch dann, wenn die Kasse dabei neu lädt, die Verbindung abbricht oder sich gerade ein Preis geändert hat.
- **Keine Doppelbuchung bei Verbindungsfehlern:** Wer nach einem Fehler denselben Kauf noch einmal bestätigt, zahlt nur einmal.
- Kartenzahlungen zählten im Tagesabschluss als Barzahlungen.
- Ein geänderter Mehrwertsteuersatz wirkte sich auch auf den Tagesabschluss früherer Tage aus.
- Die Warnungen in der Verwaltung luden bei eingeschalteter Bestandsführung nicht.
- Bilder über 1 MB ließen sich nicht in eine Gutscheinvorlage einfügen.

## 0.4.0 - 2026-12-17

### Neu

- **Nummernmuster für Gutscheine:** Jede Gutscheinart kann ein eigenes Muster für die Nummer bekommen, etwa `SF-{JJJJ}-{NNN}`.
- **Rechnung beim Tanken:** Gäste ohne Mitgliedskonto geben unter `/tank` Anschrift, E-Mail und Zahlart an und bekommen die Rechnung als PDF. Offene und bezahlte Rechnungen haben je eine eigene E-Mail-Vorlage. Das Aussehen der Rechnung lässt sich wie beim Gutschein im Design-Editor ändern. Ist SumUp eingerichtet, zahlen sie direkt am Kartenterminal oder per QR-Code. Einzurichten unter **Tankstelle → Einstellungen**.
- **Wartungsmodus:** Unter **Einstellungen → Kasse** lassen sich Kasse und Handyseiten sperren, mit eigenem Hinweistext. Die Verwaltung bleibt nutzbar, eine laufende Kartenzahlung wird noch gebucht.
- **Logo entfernen:** Ein hochgeladenes Vereinslogo lässt sich in den Einstellungen wieder entfernen. Danach erscheint das Standardlogo.
- **Produkt kopieren:** Neben jedem Produkt gibt es einen Kopieren-Knopf. Er füllt das Formular für ein neues Produkt mit den Werten des Originals, etwa für Varianten wie 0,33 l und 0,5 l. Strichcode, Bestand und Vereinsflieger-Artikel bleiben leer.
- **Zählerlücken:** In den Tankbelegen ist markiert, wenn Zählerstand und Liter nicht zum vorherigen Beleg passen. So fallen nicht erfasste Tankungen auf.
- **Suche in den Tankbelegen:** nach Kennzeichen oder Pilot, innerhalb des gewählten Monats.

### Geändert

- **Design-Editor:** Die Vorlage lässt sich bis 400 % vergrößern.
- **Was fehlt noch?** auf dem Dashboard ist standardmäßig eingeklappt und lässt sich per Klick auf die Überschrift aufklappen.
- **Tankbelege übersichtlicher:** Belege, Liter und Umsatz stehen groß über der Liste, der Kraftstofffilter oben neben dem Monat. Die Rechnung hat eine eigene Spalte.

### Behoben

- **Handy-Seiten auf dem iPhone:** Die App vom Home-Bildschirm verlangt nicht mehr bei jedem Start den QR-Code. Ein schon vorhandenes Symbol einmal löschen und neu hinzufügen.
- **Logo als Tab-Symbol:** Das hochgeladene PNG/JPG-Logo erscheint jetzt zuverlässig als Symbol im Browser-Tab. Beim Austauschen des Logos lädt der Browser das neue Symbol, statt das alte aus dem Zwischenspeicher zu zeigen.
- **Inventur:** Scans vom Scanner an der Kasse kommen jetzt im Inventur-Fenster an, so wie beim Eintragen eines Strichcodes am Produkt. Im Eingabefeld zählt ein Scan auch ohne Enter, und Codes mit führender Null (UPC-A und EAN-13) gelten als derselbe Artikel.

## 0.3.1 - 2026-12-15

### Neu

- **Was fehlt noch?** Das Dashboard zeigt Produkte ohne Bild, ohne EAN und ohne Gastpreis. Ein Klick öffnet das Produkt.
- **Inventur per Scanner:** Artikel scannen zählt hoch, die Menge lässt sich auch eintippen. Das Ergebnis ist ein druckbarer Bericht mit den Abweichungen zum Bestand. Vereinsflieger wird dabei nicht verändert.
- **Mindestbestand und Einkaufsliste:** Je Produkt lässt sich ein Mindestbestand festlegen (ohne Angabe gilt 5). **Einkaufsliste** druckt alle Produkte darunter, nach Kategorien geordnet. Die Warnung im Dashboard nutzt denselben Wert.
- **Rückgängig an der Kasse:** Nach einer Buchung erscheint 5 Sekunden lang **Rückgängig**. Der Warenkorb bleibt zum Korrigieren. Kartenzahlungen sind ausgenommen.
- **Produkte gemeinsam ändern:** Mehrere Produkte markieren und Kategorie, Mehrwertsteuer, Gastpreis, Mindestbestand oder alle Preise um einen Prozentsatz ändern. Dazu Suche und Sortierung nach Name, Preis und Bestand.
- **Strichcodes drucken:** In der Produktliste druckt **Strichcodes drucken** ein Blatt mit allen Produkten, nach Kategorien geordnet. Produkte ohne EAN bekommen dabei automatisch einen eigenen Code, der mit `200` beginnt und nie mit einem Markenartikel verwechselt wird. Vorhandene Codes bleiben unverändert.

### Geändert

- Die Reihenfolge der Produkte lässt sich auch mit Pfeilen **nach oben** und **nach unten** ändern, nicht nur durch Ziehen. Das Ziehen funktioniert jetzt auch in Firefox.
- **Produktbild:** Nach dem Auswählen eines Bildes öffnet sich ein Fenster, in dem du den Ausschnitt festlegst. Der Vorschlag ist automatisch erkannt (ohne leeren Rand oder Hintergrund), der Rahmen lässt sich verschieben und ziehen. Das Bild wird zugeschnitten hochgeladen.

### Behoben

- Ein hochgeladenes PNG- oder JPG-Logo erscheint jetzt auch als Symbol im Browser-Tab und auf dem Home-Bildschirm, nicht nur in der Anwendung.

## 0.3.0 - 2026-12-15

### Neu

- Die Verwaltung aktualisiert sich von selbst, zum Beispiel wenn am Terminal ein Gutschein verkauft wird.
- **Jugendschutz:** Produkte bekommen eine Altersgrenze (16 oder 18). Die Kasse prüft sie bei Mitgliedern mit Geburtsdatum, Gäste bestätigen ihr Alter selbst, bei Festen sehen Helfer einen Hinweis.

### Geändert

- Der Mitgliederabgleich erkennt jede Vereinsflieger-Rolle, die mit „Vereinskantine“ beginnt, unabhängig von Groß- und Kleinschreibung.
- Die Übertragung nach Vereinsflieger braucht deutlich weniger Anfragen, damit das Tageslimit von 500 nicht erreicht wird. Fehlgeschlagene Buchungen werden in größeren Abständen erneut versucht.
- Die Mitgliedsnummer für Gastverkäufe lässt sich direkt beim Abgleich mit Vereinsflieger eintragen. Fehlt sie, erscheint dort eine Warnung.
- Gutscheine und Einrichtung verwenden neutrale Begriffe (zum Beispiel „Gast“ statt „Fluggast“), passend für alle Vereine.
- **Gutscheinpreise frei berechnen:** Bezeichnung, Einheit, Grundmenge und Zuschlag legst du je Gutscheinart selbst fest, statt nur Flugminuten oder Ausklinkhöhe. Bestehende Gutscheinarten bleiben erhalten.
- Nur noch 64-Bit-Raspberry-Pi-OS. Bestehende 32-Bit-Installationen bleiben beim alten Stand.
- Pakete werden bei der Installation per Prüfsumme geprüft.
- Die Seiten der Terminals und die Verwaltung laden erst bei Bedarf.
- Beim Stornieren einer Kartenzahlung steht jetzt der Hinweis, dass das Geld in SumUp selbst zurückgebucht werden muss.
- Neue Mitglieder bekommen den monatlichen Kontoauszug nur, wenn er für sie eingeschaltet wird. Bestehende Mitglieder behalten ihre Einstellung.

### Behoben

- Auswahlfelder (Dropdowns) waren etwas höher als die Eingabefelder daneben.
- Die Transaktionsliste zeigte Gastverkäufe als „Mitgliedskauf“.

## 0.2.1 - 2026-12-14

### Geändert

- Der Mitgliederabgleich liest den RFID-Chip aus dem Vereinsflieger-Eintrag „RFID-Transponder“ statt aus „Schlüssel 2“. Bereits übernommene Chips bleiben erhalten.

## 0.2.0 - 2026-12-13

### Neu

- **Feste und Veranstaltungen:** eigene Preisliste je Fest, Handys als Kassen, Abrechnung je Helfer und Artikel, auf Wunsch mit eigenem Lagerbestand. Anmeldung per QR-Code oder sechsstelligem Code.
- **Tankstelle für Flugzeuge:** Tankbelege am Terminal oder mit dem eigenen Handy, Zählerstand per Foto, Spritpreise je Kundenart.
- **Gutscheinverkauf:** eigenes Terminal, Design-Editor, Versand per E-Mail, Einlösen per QR-Code.
- **Mein Konto auf dem Handy:** Guthaben und Verlauf sehen, Buchungen beanstanden, mit SumUp aufladen, PIN ändern.
- E-Mails an Mitglieder bei knappem Guthaben und als Kontoauszug, Monatsbericht für den Vorstand, anpassbare Vorlagen.
- Tägliches Backup mit Wiederherstellung.
- Handbuch in der Verwaltung unter „Hilfe“.
- Installation mit einem Befehl, ohne Git und Node.js.

### Geändert

- Verwalter übernehmen das Tagesgeschäft, Einstellungen bleiben bei den Administratoren.
- Updates werden nur noch mit gültiger Signatur installiert.
- Admin-Panel auf dem Handy überarbeitet.
- Vereinsflieger: Verkäufe werden nachgebucht, Stornos gegengebucht, Mitglieder und Lagerbestand abgeglichen.

### Behoben

- Ein Barcode-Scan nach dem Tippen auf **+** buchte einen Artikel zu viel.
- Die automatische Abmeldung schloss Verlauf und andere persönliche Fenster nicht.
- Der Kontoauszug rechnet Aufladungen in den Saldo ein.
- Der CSV-Import erkennt Semikolons und übersteht doppelte Zeilen.
- Das Türschloss schaltet wirklich, statt nur simuliert zu werden.
- Kartenzahlung, Storno, PIN-Sperre und Belegnummern abgesichert.
- Sicherheitslücken in Abhängigkeiten geschlossen.

### Entfernt

- Die easyVerein-Anbindung. Sie war nie mit einem echten Konto getestet.

## 0.1.0 - 2026-12-10

### Neu

- Erste öffentliche Version unter der GNU AGPL v3.
- Updates über GitHub Releases, per Knopfdruck oder automatisch.
