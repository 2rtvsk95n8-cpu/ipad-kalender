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

  // Bilder für die Always-On-Ansicht (liegen im Ordner "photos").
  // Mehrere Bilder wechseln automatisch.
  bilder: ["photos/bild1.jpg"],
  bildWechselMinuten: 30,

  // Nach so vielen Sekunden ohne Berührung zurück zur Always-On-Ansicht
  kalenderTimeoutSekunden: 60,

  // Wie viele kommende Termine in der Always-On-Ansicht stehen (0 = keine)
  anzahlNaechsteTermine: 3,

  // Nachts wird das Bild abgedunkelt (Stunden, 24h-Format)
  nachtVon: 22,
  nachtBis: 6,

  // Aktualisierung in Minuten
  wetterAlleMinuten: 15,
  kalenderAlleMinuten: 5
};
