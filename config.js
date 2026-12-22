/*
 * Einstellungen für den iPad-Kalender.
 * Diese Datei kannst du direkt auf GitHub bearbeiten (Stift-Symbol).
 * Nach dem Speichern dauert es 1-2 Minuten, bis die Seite neu veröffentlicht ist.
 */
var CONFIG = {
  // Ort für das Wetter (26689 Apen, Ammerland)
  ortName: "Apen",
  breitengrad: 53.2214,
  laengengrad: 7.8086,

  // Name der eigenen Homematic-IP-Wetterstation in der Anzeige ("" = nicht anzeigen)
  stationName: "Im Garten",

  // Hintergrundbilder kommen automatisch aus dem geteilten iCloud-Album
  // (Secret ALBUM_URL). Nur wenn dort keine Fotos sind, werden diese hier genutzt:
  bilder: ["photos/bild1.jpg"],
  // Wechsel des Hintergrundbilds in Minuten
  bildWechselMinuten: 10,

  // Nach so vielen Sekunden ohne Berührung zurück zur Always-On-Ansicht
  kalenderTimeoutSekunden: 60,

  // Wie viele kommende Termine in der Always-On-Ansicht stehen (0 = keine)
  anzahlNaechsteTermine: 3,

  // Ruhezeit: In dieser Zeit hält die Seite das iPad nicht mehr wach,
  // es sperrt sich dann nach der eingestellten Auto-Sperre (z. B. 2 Minuten).
  // Morgens mit der Home-Taste wecken und einmal auf den Bildschirm tippen.
  ruheVon: "23:00",
  ruheBis: "06:30",

  // Diagnose-Zeile oben links anzeigen (true = an, false = aus)
  diagnose: false,

  // Nachts wird das Bild abgedunkelt (Stunden, 24h-Format)
  nachtVon: 22,
  nachtBis: 6,

  // Aktualisierung in Minuten
  wetterAlleMinuten: 15,
  kalenderAlleMinuten: 5
};
