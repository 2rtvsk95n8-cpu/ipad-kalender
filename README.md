# iPad-Kalender mit Always-On-Ansicht

Web-App für ein **iPad Air (1. Generation, iOS 12)** als dauerhaft eingeschalteter Wandkalender.

- **Always-On-Ansicht:** eigenes Foto im Vollbild, Uhrzeit, Datum, aktuelles Wetter und 4-Tage-Vorschau für Apen (Open-Meteo, ohne API-Schlüssel) und die nächsten Termine. Nachts wird das Bild abgedunkelt.
- **Antippen:** Monatskalender mit Tagesliste. Wischen wechselt den Monat. Nach 60 Sekunden ohne Berührung geht es zurück zur Always-On-Ansicht.
- **Kalenderdaten:** Eine GitHub Action holt alle 15 Minuten den iCloud-Kalender (Secret `ICAL_URL`), rechnet wiederkehrende Termine aus und veröffentlicht sie zusammen mit der Seite auf GitHub Pages.

Der gesamte JavaScript-Code ist ES5, damit Safari 12 ihn ausführen kann.

## Einrichtung

0. Repository auf **öffentlich** stellen (Settings → General → Danger Zone → Change visibility). Pages und unbegrenzte Action-Minuten gibt es im kostenlosen Tarif nur für öffentliche Repositories. Im Repository selbst liegen keine Termine und kein Kalenderlink.
1. **Secrets** (Settings → Secrets and variables → Actions):
   - `ICAL_URL`: der öffentliche iCloud-Kalenderlink (`webcal://…` geht direkt).
   - optional `DATA_KEY`: eigene geheime Zeichenfolge für den Dateinamen der Termine. Ohne dieses Secret sind es die ersten 24 Zeichen des SHA-256-Werts des Kalenderlinks.
2. **Pages:** Settings → Pages → Source: **GitHub Actions**.
3. Die Action „Kalender aktualisieren und veröffentlichen“ einmal manuell starten (Actions → Run workflow).
4. Auf dem iPad öffnen: `https://<benutzer>.github.io/ipad-kalender/?k=<DATA_KEY>`

## Eigene Bilder

Bild(er) in den Ordner `photos/` hochladen (Querformat, ca. 2048×1536 Pixel, JPG) und in `config.js` unter `bilder` eintragen. Mehrere Bilder wechseln automatisch.

## iPad einrichten

1. Seite in Safari öffnen → **Teilen** → **Zum Home-Bildschirm**. Danach immer über das neue Symbol starten (Vollbild ohne Browserleiste).
2. Einstellungen → Anzeige & Helligkeit → **Automatische Sperre: Nie**.
3. Einstellungen → Allgemein → Bedienungshilfen → **Geführter Zugriff** einschalten, Code festlegen. In der App dreimal die Home-Taste drücken → Starten.
4. iPad dauerhaft am Ladegerät lassen, Helligkeit etwas reduzieren.

## Datenschutz

Die Seite ist öffentlich erreichbar. Die Termine (Titel, Zeit, Ort) stehen nur unter dem geheimen Dateinamen `data/<DATA_KEY>.json` und sind nicht im Repository gespeichert. Wer die vollständige Adresse mit `?k=…` kennt, sieht die Termine. Orte weglassen: in `.github/workflows/deploy.yml` bei „Kalender abrufen“ `MIT_ORT: "0"` ergänzen.

## Hinweise

- GitHub startet geplante Läufe teils mit Verzögerung; Änderungen im Kalender erscheinen meist nach 15–30 Minuten.
- In öffentlichen Repositories pausiert GitHub geplante Workflows nach 60 Tagen ohne Commit. Dann kommt eine E-Mail; ein Klick auf „Enable workflow“ unter Actions (oder eine kleine Änderung, z. B. ein neues Foto) reicht.
