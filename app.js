/*
 * iPad-Kalender – bewusst in ES5 geschrieben (kein let/const, keine Pfeilfunktionen,
 * kein fetch/Promise), damit es auf dem iPad Air 1 mit iOS 12 / Safari 12 läuft.
 */
(function () {
  "use strict";

  var C = window.CONFIG || {};
  var WOCHENTAGE = ["Sonntag", "Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag"];
  var WT_KURZ = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"];
  var MONATE = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli",
    "August", "September", "Oktober", "November", "Dezember"];

  var events = [];          // {title, start: Date, end: Date, allDay, loc}
  var calUpdated = null;
  var calError = "";
  var viewMonth = null;     // Date (1. des angezeigten Monats)
  var selectedDay = null;   // Date (Mitternacht)
  var idleTimer = null;

  function $(id) { return document.getElementById(id); }
  function pad(n) { return n < 10 ? "0" + n : "" + n; }
  function hm(d) { return pad(d.getHours()) + ":" + pad(d.getMinutes()); }
  function dayStart(d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
  function addDays(d, n) { return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n); }
  function sameDay(a, b) {
    return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  }
  function esc(s) {
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function getParam(name) {
    var m = new RegExp("[?&#]" + name + "=([^&#]*)").exec(window.location.href);
    return m ? decodeURIComponent(m[1]) : null;
  }

  function getJSON(url, ok, fail) {
    var x = new XMLHttpRequest();
    x.open("GET", url + (url.indexOf("?") < 0 ? "?" : "&") + "_=" + new Date().getTime(), true);
    x.timeout = 20000;
    x.onreadystatechange = function () {
      if (x.readyState !== 4) { return; }
      if (x.status >= 200 && x.status < 300) {
        var data;
        try { data = JSON.parse(x.responseText); } catch (e) { if (fail) { fail("Ungültige Daten"); } return; }
        ok(data);
      } else if (fail) {
        fail("HTTP " + x.status);
      }
    };
    x.ontimeout = function () { if (fail) { fail("Zeitüberschreitung"); } };
    x.send();
  }

  /* ---------------- Uhr & Datum ---------------- */
  function tickClock() {
    var now = new Date();
    $("clock").innerHTML = hm(now);
    $("date").innerHTML = WOCHENTAGE[now.getDay()] + ", " + now.getDate() + ". " + MONATE[now.getMonth()] + " " + now.getFullYear();

    var h = now.getHours();
    var von = C.nachtVon, bis = C.nachtBis;
    var nacht = von > bis ? (h >= von || h < bis) : (h >= von && h < bis);
    $("night").className = "night" + (nacht ? " on" : "");

    // Leichtes Verschieben gegen Einbrennen
    if (now.getSeconds() < 2) {
      var dx = Math.round(Math.sin(now.getMinutes() / 3) * 10);
      var dy = Math.round(Math.cos(now.getMinutes() / 4) * 8);
      var t = "translate(" + dx + "px," + dy + "px)";
      $("overlay").style.webkitTransform = t;
      $("overlay").style.transform = t;
    }

    // Tageswechsel: Liste neu zeichnen
    if (now.getHours() === 0 && now.getMinutes() === 0 && now.getSeconds() < 2) {
      renderUpcoming();
    }
  }

  /* ---------------- Bilder ---------------- */
  // Fotos aus dem iCloud-Album (von der GitHub Action unter data/<schluessel>/ abgelegt),
  // sonst die Bilder aus config.js
  var albumFotos = [];
  var aktuellesBild = "";

  function photoList() {
    return albumFotos.length ? albumFotos : (C.bilder && C.bilder.length ? C.bilder : ["photos/bild1.jpg"]);
  }

  // Reihenfolge: alle Bilder einmal in zufälliger Reihenfolge, erst dann wieder von vorn.
  // Die Warteschlange wird auf dem iPad gespeichert und übersteht Neustarts der App.
  var queue = [];

  function speichereQueue() {
    try { window.localStorage.setItem("bildQueue", JSON.stringify({ q: queue, cur: aktuellesBild })); } catch (e) { /* egal */ }
  }

  function ladeQueue() {
    try {
      var d = JSON.parse(window.localStorage.getItem("bildQueue") || "null");
      if (d && d.q) { queue = d.q; return d.cur || ""; }
    } catch (e) { /* egal */ }
    return "";
  }

  function mischen(arr) {
    for (var i = arr.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = arr[i]; arr[i] = arr[j]; arr[j] = t;
    }
    return arr;
  }

  // Warteschlange an die aktuelle Bilderliste anpassen (gelöschte raus, neue rein)
  function abgleichen(list, cur) {
    var vorhanden = {}, inQueue = {}, i, neu = [];
    for (i = 0; i < list.length; i++) { vorhanden[list[i]] = true; }
    var q = [];
    for (i = 0; i < queue.length; i++) {
      if (vorhanden[queue[i]] && !inQueue[queue[i]]) { q.push(queue[i]); inQueue[queue[i]] = true; }
    }
    // Neue Fotos (noch nie gesehen) kommen zufällig verteilt in die laufende Runde
    var bekannt = {};
    try { bekannt = JSON.parse(window.localStorage.getItem("bildBekannt") || "{}") || {}; } catch (e) { bekannt = {}; }
    var leer = true;
    for (var k in bekannt) { if (bekannt.hasOwnProperty(k)) { leer = false; break; } }
    for (i = 0; i < list.length; i++) {
      if (!bekannt[list[i]] && !inQueue[list[i]] && list[i] !== cur) { neu.push(list[i]); }
    }
    if (!leer) {
      for (i = 0; i < neu.length; i++) { q.splice(Math.floor(Math.random() * (q.length + 1)), 0, neu[i]); }
    } else {
      q = []; // erster Start: neue Runde
    }
    var b2 = {};
    for (i = 0; i < list.length; i++) { b2[list[i]] = true; }
    try { window.localStorage.setItem("bildBekannt", JSON.stringify(b2)); } catch (e) { /* egal */ }
    queue = q;
  }

  function naechstesBild() {
    var list = photoList();
    if (!queue.length) {
      queue = mischen(list.slice(0));
      // nicht dasselbe Bild zweimal hintereinander beim Rundenwechsel
      if (queue.length > 1 && queue[0] === aktuellesBild) { queue.push(queue.shift()); }
    }
    return queue.shift();
  }

  function zeigeBild(src) {
    if (!src || src === aktuellesBild) { return; }
    var a = $("photo"), b = $("photo2");
    if (!aktuellesBild) {
      a.style.backgroundImage = "url('" + src + "')";
      aktuellesBild = src;
      speichereQueue();
      return;
    }
    // Erst laden, dann überblenden (kein schwarzes Bild beim Wechsel)
    var img = new Image();
    img.onload = function () {
      b.style.backgroundImage = "url('" + src + "')";
      b.className = "photo fade";
      setTimeout(function () {
        b.className = "photo";
        setTimeout(function () {
          a.style.backgroundImage = b.style.backgroundImage;
          b.className = "photo hidden";
        }, 2200);
      }, 50);
    };
    img.src = src;
    aktuellesBild = src;
    speichereQueue();
  }

  function nextPhoto() { zeigeBild(naechstesBild()); }

  var bilderGestartet = false;

  function loadPhotos() {
    var key = getParam("k");
    var fertig = function () {
      if (!bilderGestartet) {
        bilderGestartet = true;
        var cur = ladeQueue();
        abgleichen(photoList(), cur);
        var list = photoList(), ok = false;
        for (var i = 0; i < list.length; i++) { if (list[i] === cur) { ok = true; } }
        zeigeBild(ok ? cur : naechstesBild()); // nach Neustart beim zuletzt gezeigten Bild weitermachen
      } else {
        abgleichen(photoList(), aktuellesBild);
        speichereQueue();
      }
    };
    if (!key) { fertig(); return; }
    var dir = "data/" + encodeURIComponent(key) + "/";
    getJSON(dir + "photos.json", function (names) {
      var list = [];
      for (var i = 0; i < names.length; i++) { list.push(dir + names[i]); }
      albumFotos = list;
      fertig();
    }, fertig);
  }

  /* ---------------- Wetter (Open-Meteo) ---------------- */
  function wetterText(code) {
    var map = {
      0: ["☀️", "Klar"], 1: ["🌤", "Überwiegend klar"], 2: ["⛅️", "Teilweise bewölkt"], 3: ["☁️", "Bedeckt"],
      45: ["🌫", "Nebel"], 48: ["🌫", "Reifnebel"],
      51: ["🌦", "Leichter Niesel"], 53: ["🌦", "Niesel"], 55: ["🌧", "Starker Niesel"],
      56: ["🌧", "Gefrierender Niesel"], 57: ["🌧", "Gefrierender Niesel"],
      61: ["🌦", "Leichter Regen"], 63: ["🌧", "Regen"], 65: ["🌧", "Starker Regen"],
      66: ["🌧", "Gefrierender Regen"], 67: ["🌧", "Gefrierender Regen"],
      71: ["🌨", "Leichter Schneefall"], 73: ["🌨", "Schneefall"], 75: ["❄️", "Starker Schneefall"],
      77: ["🌨", "Schneegriesel"],
      80: ["🌦", "Regenschauer"], 81: ["🌧", "Regenschauer"], 82: ["🌧", "Heftige Schauer"],
      85: ["🌨", "Schneeschauer"], 86: ["🌨", "Schneeschauer"],
      95: ["⛈", "Gewitter"], 96: ["⛈", "Gewitter mit Hagel"], 99: ["⛈", "Gewitter mit Hagel"]
    };
    return map[code] || ["🌡", ""];
  }

  // Vorhersage immer in einer Zeile: Schrift so weit verkleinern, bis alle Tage passen
  function passeVorhersageAn() {
    var el = $("forecast"), px = 20;
    el.style.fontSize = px + "px";
    while (px > 12 && el.scrollWidth > el.clientWidth) {
      px--;
      el.style.fontSize = px + "px";
    }
  }

  function loadWeather() {
    var url = "https://api.open-meteo.com/v1/forecast?latitude=" + C.breitengrad + "&longitude=" + C.laengengrad +
      "&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,is_day,wind_speed_10m" +
      "&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max" +
      "&timezone=Europe%2FBerlin&forecast_days=4";
    getJSON(url, function (d) {
      var c = d.current || {};
      var w = wetterText(c.weather_code);
      var icon = w[0];
      if (c.is_day === 0 && (c.weather_code === 0 || c.weather_code === 1)) { icon = "🌙"; }
      var html = '<span class="icon">' + icon + '</span>' +
        '<span class="temp">' + Math.round(c.temperature_2m) + '°</span>' +
        '<span class="desc">' + esc(w[1]) + ' in ' + esc(C.ortName) + '</span>' +
        '<span class="small">gefühlt ' + Math.round(c.apparent_temperature) + '° · Wind ' +
        Math.round(c.wind_speed_10m) + ' km/h · ' + Math.round(c.relative_humidity_2m) + ' %</span>';
      $("weather").innerHTML = html;

      var dl = d.daily || {};
      var f = "";
      if (dl.time) {
        for (var i = 0; i < dl.time.length && i < 4; i++) {
          var p = dl.time[i].split("-");
          var dt = new Date(+p[0], +p[1] - 1, +p[2]);
          var name = i === 0 ? "Heute" : WT_KURZ[dt.getDay()];
          var rain = dl.precipitation_probability_max && dl.precipitation_probability_max[i] != null ?
            " ☂︎ " + dl.precipitation_probability_max[i] + " %" : "";
          f += "<span>" + name + " " + wetterText(dl.weather_code[i])[0] + " " +
            Math.round(dl.temperature_2m_min[i]) + "°/" + Math.round(dl.temperature_2m_max[i]) + "°" + rain + "</span>";
        }
      }
      $("forecast").innerHTML = f;
      passeVorhersageAn();
    }, function () {
      // Alte Anzeige stehen lassen; nur wenn noch nichts da ist, Hinweis zeigen
      if (!$("weather").innerHTML) { $("weather").innerHTML = '<span class="small">Wetter nicht verfügbar</span>'; }
    });
  }

  /* ---------------- Eigene Wetterstation (Homematic IP) ---------------- */
  // Die Messwerte kommen mit der Antwort des Klingel-Dienstes, der sie etwa alle 15 Minuten
  // bei Homematic abfragt. Eigene Abfragen darf es nicht geben, sonst drosselt Homematic die Anlage.
  var station = null;
  var STATION_MAX_ALTER = 90 * 60000; // ältere Werte nicht mehr zeigen

  function komma(n) { return n.toFixed(1).replace(".", ","); }

  function renderStation() {
    var s = station, html = "";
    if (s && C.stationName && new Date().getTime() - s.stand < STATION_MAX_ALTER) {
      html = "<span>" + esc(C.stationName) + " <b>" + komma(s.temp) + "°</b></span>";
      if (s.feuchte != null) { html += "<span>" + Math.round(s.feuchte) + " %</span>"; }
      if (s.wind != null) {
        var r = ["N", "NO", "O", "SO", "S", "SW", "W", "NW"];
        html += "<span>Wind " + Math.round(s.wind) + " km/h" +
          (s.windrichtung != null && s.wind > 0 ? " " + r[Math.round(s.windrichtung / 45) % 8] : "") +
          (s.sturm ? " (Sturm)" : "") + "</span>";
      }
      if (s.regenHeute != null) {
        html += "<span>" + (s.regnet ? "Es regnet, heute " : "Regen heute ") + komma(s.regenHeute) + " mm</span>";
      }
      if (s.sonneHeute != null) {
        html += "<span>Sonne " + Math.floor(s.sonneHeute / 60) + ":" + pad(Math.round(s.sonneHeute) % 60) + " h</span>";
      }
    }
    $("station").innerHTML = html;
  }

  function merkeStation(d) {
    if (d && typeof d.temp === "number") { station = d; }
    renderStation();
  }

  /* ---------------- Klingel (Homematic IP über den Klingel-Dienst) ---------------- */
  // klingel.json nennt die Adresse des Cloudflare Workers (klingel/worker.js). Er schaltet
  // und führt den Timer, deshalb geht die Klingel auch bei schlafendem iPad wieder an.
  var klingelUrl = "";
  var klingel = null;          // {klingel: "an"|"aus", bis: ms|null, erreichbar}
  var klingelStand = 0;        // wann zuletzt erfolgreich gelesen
  var klingelFehler = "";
  var klingelLaeuft = false;   // Schaltbefehl unterwegs
  var klingelNr = 0;           // Antworten auf überholte Abfragen verwerfen
  var KLINGEL_MAX_ALTER = 6 * 60000;

  function klingelBekannt() {
    return !!klingel && new Date().getTime() - klingelStand < KLINGEL_MAX_ALTER;
  }

  function renderKlingel() {
    if (!klingelUrl) { return; }
    var bekannt = klingelBekannt(), an = bekannt && klingel.klingel === "an", text;
    if (klingelLaeuft) { text = "wird geschaltet …"; }
    else if (klingelFehler) { text = klingelFehler; }
    else if (!bekannt) { text = klingelStand ? "Stand unbekannt" : "wird abgefragt …"; }
    else if (!klingel.erreichbar) { text = "Schalter nicht erreichbar"; }
    else if (an) { text = "eingeschaltet"; }
    else if (klingel.bis) { text = "aus bis " + hm(new Date(klingel.bis)) + " Uhr"; }
    else { text = "ausgeschaltet"; }
    $("klingel-status").innerHTML = esc(text);
    $("klingel").className = "klingel" + (bekannt ? (an ? " an" : " aus") : "") + (klingelLaeuft ? " laeuft" : "");
  }

  function klingelAnfrage(befehl) {
    var nr = ++klingelNr, x = new XMLHttpRequest();
    x.open(befehl ? "POST" : "GET", klingelUrl, true);
    x.setRequestHeader("Authorization", "Bearer " + getParam("k"));
    if (befehl) { x.setRequestHeader("Content-Type", "application/json"); }
    x.timeout = 45000;
    x.onreadystatechange = function () {
      if (x.readyState !== 4 || nr !== klingelNr) { return; }
      var d = null;
      try { d = JSON.parse(x.responseText); } catch (e) { /* unten behandelt */ }
      klingelLaeuft = false;
      if (d && d.wetter) { merkeStation(d.wetter); }
      if (d && d.briefkasten) { merkeBriefkasten(d.briefkasten); }
      if (x.status === 200 && d && d.klingel) {
        klingel = d;
        klingelStand = new Date().getTime();
        klingelFehler = "";
      } else if (befehl) {
        // Ob der Befehl noch ankam, ist offen: nichts behaupten, sondern gleich nachsehen
        klingelStand = 1;
        klingelFehler = (d && d.fehler) || "Keine Verbindung";
      } else if (!klingelBekannt()) {
        klingelFehler = (d && d.fehler) || "Keine Verbindung";
      }
      renderKlingel();
      // Nach dem Schalten den echten Stand bei Homematic nachlesen
      if (befehl) { setTimeout(ladeKlingel, 25000); }
    };
    x.send(befehl ? JSON.stringify(befehl) : null);
  }

  function ladeKlingel() {
    if (!klingelUrl || klingelLaeuft) { return; }
    klingelAnfrage(null);
  }

  function stelleKlingel(befehl) {
    if (!klingelUrl || klingelLaeuft) { return; }
    klingelLaeuft = true;
    klingelAnfrage(befehl);
    renderKlingel();
  }

  function initKlingel() {
    if (!getParam("k")) { return; }
    $("klingel").addEventListener("click", function (e) { e.stopPropagation(); }, false); // nicht den Kalender öffnen
    $("klingel-kopf").addEventListener("click", function () {
      if (!klingelBekannt()) { klingelFehler = ""; ladeKlingel(); renderKlingel(); return; }
      stelleKlingel({ klingel: klingel.klingel === "an" ? "aus" : "an" });
    }, false);
    $("klingel-1").addEventListener("click", function () { stelleKlingel({ klingel: "aus", stunden: 1 }); }, false);
    $("klingel-2").addEventListener("click", function () { stelleKlingel({ klingel: "aus", stunden: 2 }); }, false);
    setInterval(function () { if (!document.hidden) { ladeKlingel(); } }, 2 * 60000);
    $("briefkasten").addEventListener("click", briefkastenGeleert, false);
    setInterval(function () {
      renderKlingel();
      renderBriefkasten();
      // Timer abgelaufen: neuen Stand gleich holen
      if (klingel && klingel.bis && klingel.bis > klingelStand && new Date().getTime() > klingel.bis + 5000) { ladeKlingel(); }
    }, 15000);
    document.addEventListener("visibilitychange", function () { if (!document.hidden) { ladeKlingel(); } }, false);
    ladeKlingelAdresse();
  }

  function ladeKlingelAdresse() {
    getJSON("klingel.json", function (d) {
      if (d && d.url) { klingelUrl = d.url; renderKlingel(); ladeKlingel(); }
    }, function (err) {
      if (err !== "HTTP 404") { setTimeout(ladeKlingelAdresse, 60000); } // 404 = Dienst nicht eingerichtet
    });
  }

  /* ---------------- Briefkasten (Fensterkontakt über den Klingel-Dienst) ---------------- */
  // Der Dienst hört Homematic zu und merkt sich die Öffnungen, auch wenn das iPad schläft.
  // Der Stand kommt mit jeder Antwort des Klingel-Dienstes.
  var briefkasten = null;      // {gefunden, erreichbar, lauscht, seit, zuletzt, geleert}
  var briefkastenStand = 0;
  var briefkastenFehler = "";
  var briefkastenLaeuft = false;

  function merkeBriefkasten(b) {
    if (briefkastenLaeuft) { return; } // Antwort könnte noch von vor dem Leeren sein
    briefkasten = b;
    briefkastenStand = new Date().getTime();
    briefkastenFehler = "";
    renderBriefkasten();
  }

  function zeitpunkt(ms) {
    var d = new Date(ms), heute = new Date(), tag = "";
    if (sameDay(d, addDays(heute, -1))) { tag = "gestern "; }
    else if (!sameDay(d, heute)) { tag = WT_KURZ[d.getDay()] + " " + d.getDate() + "." + (d.getMonth() + 1) + ". "; }
    return tag + hm(d) + " Uhr";
  }

  function renderBriefkasten() {
    var b = briefkasten;
    if (!b || (b.gefunden === null && !b.seit)) { return; } // Kontakt noch nicht gesucht
    var titel, text = "", klein = "";
    if (b.seit) {
      titel = "Post ist da";
      text = "seit " + zeitpunkt(b.seit);
      if (b.zuletzt - b.seit > 5 * 60000) { klein = "zuletzt geöffnet " + zeitpunkt(b.zuletzt); }
      else { klein = "Geleert? Antippen"; }
    } else {
      titel = "Keine Post";
      if (b.geleert) { text = "geleert " + zeitpunkt(b.geleert); }
    }
    // Störungen zeigen, sonst sähe ein Ausfall aus wie „keine Post“
    if (briefkastenLaeuft) { klein = "wird gespeichert …"; }
    else if (briefkastenFehler) { klein = briefkastenFehler; }
    else if (new Date().getTime() - briefkastenStand > KLINGEL_MAX_ALTER) { klein = "Stand unbekannt"; }
    else if (b.gefunden === false) { klein = "Kontakt nicht gefunden"; }
    else if (b.erreichbar === false) { klein = "Kontakt nicht erreichbar"; }
    else if (b.lauscht === false) { klein = "Verbindung gestört"; }
    $("bk-titel").innerHTML = titel;
    $("bk-text").innerHTML = esc(text) + (klein ? '<div class="klein">' + esc(klein) + "</div>" : "");
    $("briefkasten").className = "briefkasten" + (b.seit ? " post" : "");
  }

  function briefkastenGeleert(e) {
    e.stopPropagation(); // nicht den Kalender öffnen
    if (!briefkasten || !briefkasten.seit || briefkastenLaeuft) { return; }
    var x = new XMLHttpRequest();
    briefkastenLaeuft = true;
    renderBriefkasten();
    x.open("POST", klingelUrl, true);
    x.setRequestHeader("Authorization", "Bearer " + getParam("k"));
    x.setRequestHeader("Content-Type", "application/json");
    x.timeout = 20000;
    x.onreadystatechange = function () {
      if (x.readyState !== 4) { return; }
      var d = null;
      try { d = JSON.parse(x.responseText); } catch (err) { /* unten behandelt */ }
      briefkastenLaeuft = false;
      if (x.status === 200 && d && d.briefkasten) { merkeBriefkasten(d.briefkasten); }
      else { briefkastenFehler = "Nicht gespeichert, bitte nochmal"; renderBriefkasten(); }
    };
    x.send(JSON.stringify({ briefkasten: "geleert" }));
  }

  /* ---------------- Kalenderdaten ---------------- */
  function parseDay(s) { // "YYYY-MM-DD" -> lokale Mitternacht
    var p = s.split("-");
    return new Date(+p[0], +p[1] - 1, +p[2]);
  }

  function loadCalendar() {
    var key = getParam("k");
    if (!key) {
      calError = "Kein Kalender-Schlüssel in der Adresse (?k=...)";
      renderStatus();
      return;
    }
    getJSON("data/" + encodeURIComponent(key) + ".json", function (d) {
      var list = [];
      var src = d.events || [];
      for (var i = 0; i < src.length; i++) {
        var e = src[i];
        var ev = { title: e.t || "(ohne Titel)", allDay: !!e.a, loc: e.l || "" };
        if (ev.allDay) {
          ev.start = parseDay(e.s);
          ev.end = e.e ? parseDay(e.e) : addDays(ev.start, 1);
        } else {
          ev.start = new Date(e.s);
          ev.end = new Date(e.e || e.s);
        }
        list.push(ev);
      }
      list.sort(function (a, b) {
        if (a.start - b.start !== 0) { return a.start - b.start; }
        return (b.allDay ? 1 : 0) - (a.allDay ? 1 : 0);
      });
      events = list;
      calUpdated = d.updated ? new Date(d.updated) : null;
      calError = "";
      renderUpcoming();
      if (!$("calendar").className.match(/hidden/)) { renderCalendar(); }
      renderStatus();
    }, function (err) {
      calError = "Kalender nicht geladen (" + err + ")";
      renderStatus();
    });
  }

  // Termine, die den Tag d berühren
  function eventsOn(d) {
    var s = dayStart(d), e = addDays(s, 1), out = [];
    for (var i = 0; i < events.length; i++) {
      var ev = events[i];
      if (ev.start < e && (ev.end > s || (ev.end - ev.start === 0 && ev.start >= s))) { out.push(ev); }
    }
    return out;
  }

  function whenText(ev, now) {
    var today = dayStart(now);
    var d = dayStart(ev.start);
    var tag;
    if (ev.start < today && ev.allDay) { tag = "Heute"; }
    else if (sameDay(d, today)) { tag = "Heute"; }
    else if (sameDay(d, addDays(today, 1))) { tag = "Morgen"; }
    else { tag = WT_KURZ[d.getDay()] + " " + d.getDate() + "." + (d.getMonth() + 1) + "."; }
    return ev.allDay ? tag : tag + " " + hm(ev.start);
  }

  function renderUpcoming() {
    var n = C.anzahlNaechsteTermine || 0;
    var box = $("upcoming");
    if (!n) { box.innerHTML = ""; return; }
    var now = new Date(), html = "", count = 0;
    for (var i = 0; i < events.length && count < n; i++) {
      var ev = events[i];
      if (ev.end > now) {
        html += '<div class="ev"><span class="when">' + esc(whenText(ev, now)) + '</span>' + esc(ev.title) + '</div>';
        count++;
      }
    }
    box.innerHTML = html;
  }

  function renderStatus() {
    var s = calError;
    if (!s && calUpdated) { s = "Stand " + calUpdated.getDate() + "." + (calUpdated.getMonth() + 1) + ". " + hm(calUpdated); }
    $("cal-status").innerHTML = esc(s);
  }

  /* ---------------- Kalender-Ansicht ---------------- */
  function renderCalendar() {
    var today = dayStart(new Date());
    $("month-title").innerHTML = MONATE[viewMonth.getMonth()] + " " + viewMonth.getFullYear();

    var wd = "";
    for (var w = 1; w <= 7; w++) { wd += "<div>" + WT_KURZ[w % 7] + "</div>"; }
    $("weekdays").innerHTML = wd;

    // Montag vor (oder am) 1. des Monats
    var first = new Date(viewMonth.getFullYear(), viewMonth.getMonth(), 1);
    var offset = (first.getDay() + 6) % 7;
    var start = addDays(first, -offset);
    var weeks = Math.ceil((offset + new Date(viewMonth.getFullYear(), viewMonth.getMonth() + 1, 0).getDate()) / 7);

    var html = "";
    for (var r = 0; r < weeks; r++) {
      html += '<div class="week">';
      for (var c = 0; c < 7; c++) {
        var d = addDays(start, r * 7 + c);
        var cls = "day";
        if (d.getMonth() !== viewMonth.getMonth()) { cls += " other"; }
        if (sameDay(d, today)) { cls += " today"; }
        if (selectedDay && sameDay(d, selectedDay)) { cls += " sel"; }
        var evs = eventsOn(d);
        var maxShow = weeks > 5 ? 3 : 4;
        var inner = '<div class="num">' + d.getDate() + '</div>';
        for (var i = 0; i < evs.length && i < maxShow; i++) {
          var ev = evs[i];
          inner += '<div class="e' + (ev.allDay ? " allday" : "") + '">' +
            (ev.allDay ? "" : hm(ev.start) + " ") + esc(ev.title) + '</div>';
        }
        if (evs.length > maxShow) { inner += '<div class="more">+' + (evs.length - maxShow) + ' weitere</div>'; }
        html += '<div class="' + cls + '" data-d="' + d.getTime() + '">' + inner + '</div>';
      }
      html += '</div>';
    }
    $("grid").innerHTML = html;
    renderAgenda();
  }

  function renderAgenda() {
    var d = selectedDay || dayStart(new Date());
    var today = dayStart(new Date());
    var title = sameDay(d, today) ? "Heute" : (sameDay(d, addDays(today, 1)) ? "Morgen" : WOCHENTAGE[d.getDay()]);
    $("agenda-title").innerHTML = title + ", " + d.getDate() + ". " + MONATE[d.getMonth()];
    var evs = eventsOn(d), html = "";
    for (var i = 0; i < evs.length; i++) {
      var ev = evs[i];
      var t = ev.allDay ? "Ganztägig" : hm(ev.start) + " – " + hm(ev.end);
      html += '<div class="agenda-item"><div class="t">' + t + '</div><div class="n">' + esc(ev.title) + '</div>' +
        (ev.loc ? '<div class="l">' + esc(ev.loc) + '</div>' : "") + '</div>';
    }
    $("agenda-list").innerHTML = html || '<div class="agenda-empty">Keine Termine</div>';
  }

  /* ---------------- Ansichten wechseln ---------------- */
  function resetIdle() {
    if (idleTimer) { clearTimeout(idleTimer); }
    idleTimer = setTimeout(showAmbient, (C.kalenderTimeoutSekunden || 60) * 1000);
  }

  function showCalendar() {
    var now = new Date();
    viewMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    selectedDay = dayStart(now);
    renderCalendar();
    renderStatus();
    $("ambient").className = "view hidden";
    $("calendar").className = "view";
    resetIdle();
  }

  function showAmbient() {
    if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
    $("calendar").className = "view hidden";
    $("ambient").className = "view";
    passeVorhersageAn(); // ausgeblendet lässt sich die Breite nicht messen
  }

  function shiftMonth(n) {
    viewMonth = new Date(viewMonth.getFullYear(), viewMonth.getMonth() + n, 1);
    renderCalendar();
  }

  function bind() {
    $("ambient").addEventListener("click", showCalendar, false);
    $("btn-close").addEventListener("click", showAmbient, false);
    $("btn-prev").addEventListener("click", function () { shiftMonth(-1); }, false);
    $("btn-next").addEventListener("click", function () { shiftMonth(1); }, false);
    $("btn-today").addEventListener("click", function () {
      var now = new Date();
      viewMonth = new Date(now.getFullYear(), now.getMonth(), 1);
      selectedDay = dayStart(now);
      renderCalendar();
    }, false);
    $("grid").addEventListener("click", function (e) {
      var el = e.target;
      while (el && el !== this && !el.getAttribute("data-d")) { el = el.parentNode; }
      if (el && el.getAttribute && el.getAttribute("data-d")) {
        selectedDay = new Date(+el.getAttribute("data-d"));
        renderCalendar();
      }
    }, false);
    // Jede Berührung im Kalender verlängert die Anzeige
    $("calendar").addEventListener("touchstart", resetIdle, false);
    $("calendar").addEventListener("click", resetIdle, false);
    // Wischen links/rechts = Monat wechseln
    var sx = null;
    $("grid").addEventListener("touchstart", function (e) { sx = e.touches[0].clientX; }, false);
    $("grid").addEventListener("touchend", function (e) {
      if (sx === null) { return; }
      var dx = e.changedTouches[0].clientX - sx;
      sx = null;
      if (Math.abs(dx) > 80) { shiftMonth(dx < 0 ? 1 : -1); }
    }, false);
    // Scrollen/Zoomen der Seite verhindern (nicht in der Terminliste)
    document.addEventListener("touchmove", function (e) {
      var el = e.target;
      while (el && el !== document.body) {
        if (el.className === "agenda") { return; }
        el = el.parentNode;
      }
      e.preventDefault();
    }, false);
  }

  /* ---------------- Wachhalten (iOS 12 hat keine Wake-Lock-Schnittstelle) ---------------- */
  // Ein winziges Video mit stummer Tonspur läuft in Endlosschleife. Solange es spielt,
  // geht das iPad nicht in die Auto-Sperre. iOS startet es nur nach einer Berührung.
  // Idee und Video aus NoSleep.js (MIT-Lizenz, Rich Tibbett).
  var wakeVideo = null;

  function minuten(hhmm) {
    var p = String(hhmm || "0:0").split(":");
    return (+p[0]) * 60 + (+p[1] || 0);
  }

  // Schalter unten rechts: Ruhemodus (nächtliche Sperre) an oder aus, wird auf dem iPad gespeichert
  function ruheAktiv() {
    try { return window.localStorage.getItem("ruheAktiv") !== "0"; } catch (e) { return true; }
  }

  function zeigeRuheSchalter() {
    var el = $("ruhe-schalter");
    if (ruheAktiv()) {
      el.className = "ruhe-schalter an";
      el.innerHTML = "&#9790; " + esc(C.ruheVon || "") + "–" + esc(C.ruheBis || "");
    } else {
      el.className = "ruhe-schalter";
      el.innerHTML = "&#9790; aus";
    }
  }

  function toggleRuhe(e) {
    if (e) { e.stopPropagation(); }
    try { window.localStorage.setItem("ruheAktiv", ruheAktiv() ? "0" : "1"); } catch (err) { /* egal */ }
    zeigeRuheSchalter();
    pruefeWake();
  }

  function istRuhezeit() {
    if (!ruheAktiv()) { return false; }
    if (!C.ruheVon || !C.ruheBis) { return false; }
    var now = new Date();
    var m = now.getHours() * 60 + now.getMinutes();
    var von = minuten(C.ruheVon), bis = minuten(C.ruheBis);
    return von > bis ? (m >= von || m < bis) : (m >= von && m < bis);
  }

  function initWake() {
    wakeVideo = document.createElement("video");
    wakeVideo.setAttribute("playsinline", "");
    wakeVideo.setAttribute("webkit-playsinline", "");
    wakeVideo.setAttribute("title", "Kalender");
    wakeVideo.src = "nosleep.mp4";
    wakeVideo.style.position = "absolute";
    wakeVideo.style.width = "1px";
    wakeVideo.style.height = "1px";
    wakeVideo.style.opacity = "0";
    wakeVideo.style.pointerEvents = "none";
    wakeVideo.style.top = "0";
    wakeVideo.style.left = "0";
    // Das Video ist 1 s lang: kurz vor dem Ende zurückspringen (so macht es NoSleep.js)
    wakeVideo.addEventListener("timeupdate", function () {
      if (wakeVideo.currentTime > 0.5) { wakeVideo.currentTime = Math.random() * 0.4; }
    }, false);
    document.body.appendChild(wakeVideo);
    $("ruhe-schalter").addEventListener("click", toggleRuhe, false);
    zeigeRuheSchalter();
    // Bei jeder Berührung: wach halten, wenn keine Ruhezeit ist
    document.addEventListener("touchend", pruefeWake, false);
    document.addEventListener("click", pruefeWake, false);
    document.addEventListener("visibilitychange", pruefeWake, false);
    setInterval(pruefeWake, 15000);
  }

  var configGeladen = new Date();
  var videoFehler = "";

  function pruefeWake() {
    if (!wakeVideo) { return; }
    if (istRuhezeit()) {
      // Video ganz freigeben (nicht nur pausieren), damit iOS sicher sperren darf
      if (wakeVideo.getAttribute("src")) {
        wakeVideo.pause();
        wakeVideo.removeAttribute("src");
        try { wakeVideo.load(); } catch (e) { /* egal */ }
      }
    } else {
      if (!wakeVideo.getAttribute("src")) { wakeVideo.src = "nosleep.mp4"; }
      if (wakeVideo.paused) {
        var r = wakeVideo.play(); // ohne Berührung lehnt iOS das evtl. ab, dann beim nächsten Tippen
        if (r && r["catch"]) { r["catch"](function (e) { videoFehler = (e && e.name) || "abgelehnt"; }); }
      }
    }
    zeigeDiagnose();
  }

  function zeigeDiagnose() {
    var el = $("diag");
    if (!C.diagnose) { el.className = "diag hidden"; return; }
    var now = new Date();
    var lauft = wakeVideo && !wakeVideo.paused && wakeVideo.getAttribute("src");
    el.className = "diag";
    el.innerHTML = "Version " + esc(window.BUILD_ID || "?") +
      " · Uhrzeit iPad " + hm(now) +
      " · Ruhezeit " + esc(C.ruheVon) + "–" + esc(C.ruheBis) +
      " · Ruhemodus " + (istRuhezeit() ? "AN" : "aus") +
      " · Wach-Video " + (lauft ? "läuft" : "aus") + (videoFehler && !lauft ? " (" + esc(videoFehler) + ")" : "") +
      " · Einstellungen von " + hm(configGeladen);
  }

  /* ---------------- Einstellungen neu laden ---------------- */
  // config.js regelmäßig frisch holen (am Zwischenspeicher vorbei), damit Änderungen
  // wie die Ruhezeit ohne Neustart der App greifen.
  function reloadConfig() {
    var x = new XMLHttpRequest();
    x.open("GET", "config.js?_=" + new Date().getTime(), true);
    x.onreadystatechange = function () {
      if (x.readyState !== 4 || x.status !== 200) { return; }
      try {
        var neu = new Function(x.responseText + "\n;return CONFIG;")();
        if (neu && typeof neu === "object") {
          for (var k in neu) { if (neu.hasOwnProperty(k)) { C[k] = neu[k]; } }
          configGeladen = new Date();
          zeigeRuheSchalter();
          pruefeWake();
        }
      } catch (e) { /* fehlerhafte config.js ignorieren */ }
    };
    x.send();
  }

  /* ---------------- Neue Version der Seite erkennen ---------------- */
  // Die Home-Bildschirm-App hält alte Dateien gern fest. Ist auf GitHub eine neue
  // Version veröffentlicht, lädt die Seite sich mit neuer Adresse komplett neu.
  function pruefeVersion() {
    var mein = window.BUILD_ID;
    if (!mein || mein === "BUILD") { return; }
    getJSON("version.json", function (d) {
      if (d && d.v && d.v !== mein && $("calendar").className.match(/hidden/)) {
        var key = getParam("k") || "";
        window.location.replace(window.location.pathname + "?k=" + encodeURIComponent(key) + "&v=" + encodeURIComponent(d.v));
      }
    });
  }

  /* ---------------- Start ---------------- */
  function start() {
    bind();
    initWake();
    loadPhotos();
    setInterval(loadPhotos, 30 * 60000);
    tickClock();
    setInterval(tickClock, 1000);
    loadWeather();
    window.addEventListener("resize", passeVorhersageAn, false);
    setInterval(loadWeather, (C.wetterAlleMinuten || 15) * 60000);
    setInterval(renderStation, 5 * 60000); // blendet zu alte Werte aus
    initKlingel();
    loadCalendar();
    setInterval(loadCalendar, (C.kalenderAlleMinuten || 5) * 60000);
    setInterval(reloadConfig, 3 * 60000);
    setInterval(pruefeVersion, 3 * 60000);
    setTimeout(pruefeVersion, 5000);
    setInterval(nextPhoto, (C.bildWechselMinuten || 10) * 60000);
    // Einmal am Tag zu Beginn der Ruhezeit neu laden (holt neue Version der Seite).
    // Nicht tagsüber, weil danach erst wieder getippt werden müsste, um wach zu bleiben.
    var geladen = new Date().getTime();
    setInterval(function () {
      if (istRuhezeit() && new Date().getTime() - geladen > 3 * 3600000 &&
          $("calendar").className.match(/hidden/)) {
        window.location.reload();
      }
    }, 60000);
  }

  start();
})();
