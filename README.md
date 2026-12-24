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

## Hintergrundbilder aus einem geteilten iCloud-Album

1. In der Fotos-App ein geteiltes Album anlegen, dort „Öffentliche Website“ einschalten und den Link kopieren.
2. Den Link als Repository-Secret `ALBUM_URL` speichern.

Die Action holt die Fotos bei jedem Lauf, verkleinert sie auf iPad-Größe und veröffentlicht sie unter dem geheimen Pfad `data/<Schlüssel>/`. Neue Fotos im Album erscheinen also nach spätestens etwa 15–30 Minuten. Das Bild wechselt alle 10 Minuten (`bildWechselMinuten` in `config.js`). Videos werden übersprungen.

Apple bietet dafür keine offizielle Schnittstelle. Wenn das Album einmal nicht abrufbar ist, zeigt die Seite die zuletzt geladenen Fotos weiter. Ohne Album werden die Bilder aus `config.js` (Ordner `photos/`) genutzt.

## Eigene Wetterstation (Homematic IP)

Unter dem Wetter erscheinen die Messwerte der eigenen Wetterstation (HmIP-SWO-B, -PL, -PR oder Außensensor HmIP-STHO). Das geht mit Access Point oder Home Control Unit, die mit der Homematic-IP-Cloud verbunden sind, nicht mit einer CCU.

Die Werte liefert der Klingel-Dienst (siehe unten), er muss also eingerichtet sein. Er fragt Homematic höchstens alle 15 Minuten ab, und nur solange das iPad an ist. **Keine weiteren regelmäßigen Abfragen einbauen:** Bei zu vielen Zugriffen drosselt Homematic die ganze Anlage, auch die App.

1. Repository-Secret `HMIP_SGTIN` anlegen: die SGTIN steht auf der Rückseite des Geräts (24 Zeichen, Bindestriche egal). Falls in der Homematic-IP-App eine PIN vergeben ist, zusätzlich `HMIP_PIN`.
2. Actions → „Homematic IP koppeln (einmalig)“ → Run workflow. Bei der Home Control Unit vorher die Taste oben drücken.
3. Innerhalb von 5 Minuten die blau leuchtende Taste am Access Point drücken.

Der Zugang erlaubt technisch die Steuerung der ganzen Anlage. Er liegt deshalb nur verschlüsselt im Repository (`homematic.enc`, Schlüssel aus `ICAL_URL` und `HMIP_SGTIN`); genutzt werden nur die Wetterwerte, der Klingel-Schalter und der Briefkasten-Kontakt. Nach einer Änderung dieser Secrets neu koppeln. Zum Widerrufen den Zugang „iPad-Kalender“ in der Homematic-IP-App löschen. Die Schnittstelle ist inoffiziell; fällt sie aus, verschwindet nur diese Zeile (nach 90 Minuten).

## Klingel schalten (Homematic IP)

Oben rechts steht ein Schalter für den Homematic-IP-Schalter „Klingel“ mit „1 Std. aus“ und „2 Std. aus“. Die Logik ist umgekehrt: Homematic „An“ bedeutet Klingel aus. Geschaltet wird über einen kleinen Cloudflare Worker (`klingel/worker.js`, kostenloser Tarif). Dort läuft auch der Timer, das iPad darf dabei schlafen. Klappt das Einschalten nach Ablauf nicht, versucht der Dienst es alle 5 Minuten erneut. Wird die Klingel in der Homematic-App geschaltet, zeigt das iPad das erst nach bis zu 15 Minuten.

1. Homematic IP koppeln wie oben beschrieben.
2. Secrets `CLOUDFLARE_API_TOKEN` (Vorlage „Edit Cloudflare Workers“) und `CLOUDFLARE_ACCOUNT_ID` anlegen.
3. Actions → „Klingel-Dienst einrichten“ → Run workflow. Der Lauf prüft, ob der Schalter gefunden wird, und trägt die Adresse in `klingel.json` ein.

Der Homematic-Zugang liegt dafür als Secret bei Cloudflare. Von außen lässt sich nur dieser eine Schalter bedienen, und nur mit dem Schlüssel aus der iPad-Adresse (`?k=…`). Wer diese Adresse kennt, kann also auch die Klingel schalten. Wird der Schalter in der Homematic-App umbenannt, findet ihn der Dienst nicht mehr.

## Briefkasten (Homematic IP)

Unter der Klingel steht ein amerikanischer Briefkasten. Wird der Fenster- und Türkontakt „Briefkasten“ geöffnet, geht die Fahne hoch und die Uhrzeit steht darunter. Nach dem Leeren den Briefkasten auf dem iPad antippen, dann geht sie wieder herunter. Der Kontakt kann Einwerfen und Entnehmen nicht unterscheiden: Wer erst antippt und dann leert, hebt die Fahne wieder.

Zuständig ist der Klingel-Dienst, einzurichten ist nichts weiter. Er hält von 4 bis 22 Uhr eine Live-Verbindung zu Homematic offen und bekommt Öffnungen gemeldet, ohne dafür abzufragen. Das iPad zeigt sie nach höchstens etwa 2 Minuten. Nachts ruht die Verbindung, um im kostenlosen Cloudflare-Tarif zu bleiben; dann (und bei einer Störung) werden nur Öffnungen bemerkt, die bei der nächsten Abfrage noch andauern. Wird der Kontakt in der Homematic-App umbenannt, findet ihn der Dienst nicht mehr.

## iPad einrichten

1. Seite in Safari öffnen → **Teilen** → **Zum Home-Bildschirm**. Danach immer über das neue Symbol starten (Vollbild ohne Browserleiste).
2. Einstellungen → Anzeige & Helligkeit → **Automatische Sperre: 2 Minuten**. Tagsüber hält die Seite das iPad wach (ein unsichtbares Mini-Video läuft, Start beim ersten Tippen). In der Ruhezeit (`ruheVon`/`ruheBis` in `config.js`, Standard 23:00–06:30) hört sie damit auf, das iPad sperrt sich und verbraucht kaum Strom. Morgens Home-Taste drücken und einmal auf den Bildschirm tippen. Wer es lieber durchgehend an hat: Automatische Sperre „Nie“.
3. Einstellungen → Allgemein → Bedienungshilfen → **Geführter Zugriff** einschalten, Code festlegen. In der App dreimal die Home-Taste drücken → Starten.
4. iPad dauerhaft am Ladegerät lassen, Helligkeit etwas reduzieren.

## Datenschutz

Die Seite ist öffentlich erreichbar. Die Termine (Titel, Zeit, Ort) und die Album-Fotos stehen nur unter dem geheimen Pfad `data/<Schlüssel>…` und sind nicht im Repository gespeichert. Wer die vollständige Adresse mit `?k=…` kennt, sieht die Termine. Orte weglassen: in `.github/workflows/deploy.yml` bei „Kalender abrufen“ `MIT_ORT: "0"` ergänzen.

## Hinweise

- GitHub startet geplante Läufe teils mit Verzögerung; Änderungen im Kalender erscheinen meist nach 15–30 Minuten.
- In öffentlichen Repositories pausiert GitHub geplante Workflows nach 60 Tagen ohne Commit. Dann kommt eine E-Mail; ein Klick auf „Enable workflow“ unter Actions (oder eine kleine Änderung, z. B. ein neues Foto) reicht.
