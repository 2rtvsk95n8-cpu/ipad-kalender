/*
 * Klingel-Dienst (Cloudflare Worker): schaltet den Homematic-IP-Schalter "Klingel"
 * und merkt sich, wann der Fensterkontakt "Briefkasten" geöffnet wurde.
 *
 *   GET  /            -> {"klingel":"an"|"aus","bis":ms|null,"erreichbar":true|false,"wetter":{...}|null,"briefkasten":{...}|null}
 *   POST / {"klingel":"an"}
 *   POST / {"klingel":"aus"}              aus, bis wieder eingeschaltet wird
 *   POST / {"klingel":"aus","stunden":1}  schaltet nach Ablauf selbst wieder ein
 *   POST / {"briefkasten":"geleert"}      Fahne wieder herunter
 *
 * Achtung, umgekehrte Logik: Homematic "An" = Klingel stumm, Homematic "Aus" = Klingel an.
 *
 * Der Homematic-Zugang kann die ganze Anlage steuern. Er bleibt deshalb hier als Secret;
 * von außen lässt sich nur dieser eine Schalter bedienen (und die Briefkasten-Fahne senken),
 * und das nur mit dem Schlüssel.
 * "wetter" sind die Messwerte der eigenen Wetterstation. Sie stecken ohnehin in jeder
 * Homematic-Antwort und kosten keine zusätzliche Abfrage.
 *
 * Der Timer läuft hier (Durable-Object-Alarm), also auch wenn das iPad schläft.
 */
import { DurableObject } from "cloudflare:workers";

const LOOKUP = "https://lookup.homematic.com:48335/getHost";
const NAME = "klingel";
const SCHALTER = /SWITCH.*_CHANNEL$/;
const MINUTE = 60000;
// Homematic sperrt die ganze Anlage (auch die App), wenn sie zu oft abgefragt wird. Deshalb
// fragt nur dieser Dienst, und das selten. Wie oft das iPad hier nachfragt, ist egal.
const ZUSTAND_GILT = 15 * MINUTE;
const NACHSEHEN = 20000;               // ms: nach dem Schalten einmal früher nachsehen
const ZUSTAND_NOTFALLS = 60 * MINUTE;  // so alt darf der Stand sein, wenn Homematic nicht antwortet
const PAUSE_FEHLER = 5 * MINUTE;       // nach einem Fehler keine Abfrage
const PAUSE_DROSSELUNG = 30 * MINUTE;  // nach einer Drosselung keine Abfrage, dann jeweils doppelt so lang
const PAUSE_MAX = 120 * MINUTE;
const NOCHMAL = 5 * MINUTE;            // Wiederholung, wenn das Einschalten nach dem Timer scheitert
const MAX_STUNDEN = 12;

// Briefkasten: Eine Öffnung dauert nur Sekunden, die Abfrage alle 15 Minuten würde sie verpassen.
// Deshalb bleibt eine WebSocket-Verbindung offen, über die Homematic jede Änderung von sich aus
// meldet (wie bei der App). Das kostet keine Abfragen.
const BRIEFKASTEN = "briefkasten";
const PULS = MINUTE;                   // so oft prüfen, ob die Verbindung noch steht (hält den Dienst auch wach)
const STILLE = 30 * MINUTE;            // so lange ohne jede Meldung: Verbindung vorsichtshalber erneuern
const STABIL = MINUTE;                 // erst danach gilt eine Verbindung als gelungen
const WARTEN_MAX = 15 * MINUTE;        // längste Pause zwischen Verbindungsversuchen
const PULS_NACHTS = 10 * MINUTE;
// Nachts (Ortszeit) ruht die Verbindung: Eine dauernd offene verbraucht rund 10.800 der 13.000
// GB-s, die Cloudflare pro Tag gratis gibt, und bei Überschreitung stünde auch die Klingel still.
const TAG_VON = 4;
const TAG_BIS = 22;

function istTag() {
  const stunde = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Berlin", hour: "2-digit", hourCycle: "h23" })
    .format(new Date()));
  return stunde >= TAG_VON && stunde < TAG_BIS;
}

// Gerät -> {offen, erreichbar, zeit} oder null, wenn es nicht der Briefkasten-Kontakt ist
function leseBriefkasten(geraet) {
  if ((geraet?.label || "").trim().toLowerCase() !== BRIEFKASTEN) return null;
  const kanaele = Object.values(geraet.functionalChannels || {});
  const kontakt = kanaele.find((k) => "windowState" in k);
  if (!kontakt) return null;
  return {
    offen: kontakt.windowState == null ? null : kontakt.windowState !== "CLOSED",
    erreichbar: !kanaele.some((k) => k.unreach),
    zeit: geraet.lastStatusUpdate || null,
  };
}

// Wetterstation: bestes Gerät zuerst. temp °C, feuchte %, wind km/h, windrichtung Grad,
// regenHeute mm, sonneHeute Minuten; nicht jedes Modell liefert alles.
const WETTER_KANAELE = ["WEATHER_SENSOR_PRO_CHANNEL", "WEATHER_SENSOR_PLUS_CHANNEL", "WEATHER_SENSOR_CHANNEL"];
const AUSSENSENSOR = "TEMPERATURE_HUMIDITY_SENSOR_OUTDOOR";
const WETTER_FELDER = {
  temp: "actualTemperature", feuchte: "humidity", wind: "windSpeed", windrichtung: "windDirection",
  regnet: "raining", regenHeute: "todayRainCounter", sonneHeute: "todaySunshineDuration", sturm: "storm",
};

function findeWetter(alles) {
  const geraete = Object.values(alles.devices || {})
    .map((g) => ({ typ: g.type, kanaele: Object.values(g.functionalChannels || {}) }))
    .filter((g) => !g.kanaele.some((k) => k.unreach));
  const vomTyp = (liste, typ) => liste.flatMap((g) => g.kanaele).filter((k) => k.functionalChannelType === typ);
  const kanal = [
    ...WETTER_KANAELE.flatMap((typ) => vomTyp(geraete, typ)),
    ...vomTyp(geraete.filter((g) => g.typ === AUSSENSENSOR), "CLIMATE_SENSOR_CHANNEL"),
  ].find((k) => k.actualTemperature != null);
  if (!kanal) return null;
  const werte = { stand: Date.now() };
  for (const [kurz, feld] of Object.entries(WETTER_FELDER)) {
    if (kanal[feld] != null) werte[kurz] = kanal[feld];
  }
  return werte;
}

class Fehler extends Error {}
class Gedrosselt extends Fehler {
  constructor() { super("Homematic bremst gerade, bitte später"); }
}

async function sha(verfahren, text) {
  return new Uint8Array(await crypto.subtle.digest(verfahren, new TextEncoder().encode(text)));
}

async function berechtigt(request, env) {
  const kopf = request.headers.get("Authorization") || "";
  if (!env.SCHLUESSEL || !kopf.startsWith("Bearer ")) return false;
  return crypto.subtle.timingSafeEqual(await sha("SHA-256", kopf.slice(7)), await sha("SHA-256", env.SCHLUESSEL));
}

function antwort(daten, status = 200) {
  return new Response(daten === null ? null : JSON.stringify(daten), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "Authorization, Content-Type",
      "Access-Control-Allow-Methods": "GET, POST",
      "Access-Control-Max-Age": "86400",
    },
  });
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return antwort(null, 204);
    if (!(await berechtigt(request, env))) return antwort({ fehler: "Kein Zugriff" }, 403);
    const klingel = env.KLINGEL.get(env.KLINGEL.idFromName("klingel"));
    const briefkasten = briefkastenVon(env);
    let ergebnis;
    if (request.method === "GET") {
      ergebnis = await klingel.lesen();
    } else if (request.method === "POST") {
      const b = await request.json().catch(() => null);
      if (b?.briefkasten === "geleert") return antwort({ briefkasten: await briefkasten.leeren() });
      const stunden = b?.stunden ?? null;
      if (!b || !["an", "aus"].includes(b.klingel) ||
          (stunden !== null && !(b.klingel === "aus" && Number.isFinite(stunden) && stunden > 0 && stunden <= MAX_STUNDEN))) {
        return antwort({ fehler: "Ungültige Anfrage" }, 400);
      }
      ergebnis = await klingel.stellen(b.klingel === "an", stunden);
    } else {
      return antwort({ fehler: "Nicht erlaubt" }, 405);
    }
    // Danach, weil das Lesen den Briefkasten mit abgleichen kann
    ergebnis.briefkasten = await briefkasten.bericht().catch(() => null);
    return antwort(ergebnis, ergebnis.fehler ? 502 : 200);
  },
};

function briefkastenVon(env) {
  return env.BRIEFKASTEN.get(env.BRIEFKASTEN.idFromName("briefkasten"));
}

function kennung(env) {
  return {
    clientCharacteristics: {
      apiVersion: "10", applicationIdentifier: "homematicip-python", applicationVersion: "1.0",
      deviceManufacturer: "none", deviceType: "Computer", language: "de_DE", osType: "Linux", osVersion: "1",
    },
    id: env.HMIP_SGTIN,
  };
}

async function ausweis(env) {
  const clientauth = [...(await sha("SHA-512", env.HMIP_SGTIN + "jiLpVitHvWnIGD1yo7MA"))]
    .map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
  return { AUTHTOKEN: env.HMIP_TOKEN, CLIENTAUTH: clientauth, "ACCESSPOINT-ID": env.HMIP_SGTIN };
}

// Auf welchem Server liegt die Anlage? -> {urlREST, urlWebSocket}
async function nachschlagen(env) {
  const r = await fetch(env.LOOKUP_URL || LOOKUP, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(kennung(env)),
    signal: AbortSignal.timeout(10000),
  });
  if (!r.ok) throw new Fehler("Homematic nicht erreichbar");
  return r.json();
}

export class Klingel extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.schlange = Promise.resolve();
  }

  // Immer nur ein Vorgang gleichzeitig, damit Timer und Tippen sich nicht überholen
  nacheinander(arbeit) {
    const lauf = this.schlange.then(arbeit);
    this.schlange = lauf.catch(() => {});
    return lauf;
  }

  async sicher(arbeit) {
    try {
      return await this.nacheinander(arbeit);
    } catch (e) {
      return { fehler: e instanceof Fehler ? e.message : "Homematic nicht erreichbar", wetter: await this.wetter() };
    }
  }

  lesen() {
    return this.sicher(async () => {
      const z = await this.zustand();
      // Von Hand (z. B. in der Homematic-App) wieder eingeschaltet: Timer ist hinfällig
      if (z.an && z.gelesen) await this.timerLoeschen();
      return this.bericht(z);
    });
  }

  stellen(an, stunden) {
    return this.sicher(async () => {
      if (an) {
        await this.schalten(true);
        await this.timerLoeschen(); // erst danach: scheitert das Schalten, bleibt der Timer bestehen
      } else if (stunden === null) {
        await this.schalten(false);
        await this.timerLoeschen();
      } else {
        // Timer zuerst sichern, damit die Klingel nie ohne Rückkehr stumm bleibt
        const vorher = await this.ctx.storage.get("bis");
        await this.timerStellen(Date.now() + stunden * (Number(this.env.STUNDE_MS) || 3600000));
        try {
          await this.schalten(false);
        } catch (e) {
          if (e instanceof Gedrosselt) {
            // Sicher nicht ausgeführt: alles wie vorher
            if (vorher) await this.timerStellen(vorher);
            else await this.timerLoeschen();
            throw e;
          }
          // Antwort unklar? Nur zurücknehmen, wenn die Klingel nachweislich noch an ist.
          const z = await this.abfragen().catch(() => null);
          if (z?.an) await this.timerLoeschen();
          else if (z && vorher) await this.timerStellen(vorher);
          throw e;
        }
      }
      return this.bericht(await this.ctx.storage.get("stand"));
    });
  }

  async alarm() {
    try {
      await this.nacheinander(async () => {
        const bis = await this.ctx.storage.get("bis");
        if (!bis) return;                 // inzwischen abgebrochen
        if (bis > Date.now() + 1000) {    // inzwischen verlängert
          await this.ctx.storage.setAlarm(bis);
          return;
        }
        // Erst schalten, kurz darauf nachsehen, ob die Klingel wirklich an ist
        if (await this.ctx.storage.get("kontrolle")) {
          const z = await this.abfragen();
          if (z.an && z.erreichbar) return this.timerLoeschen();
          await this.ctx.storage.delete("kontrolle");
          throw new Fehler("Klingel ist noch stumm");
        }
        await this.schalten(true);
        await this.ctx.storage.put("kontrolle", true);
        await this.ctx.storage.setAlarm(Date.now() + NACHSEHEN);
      });
    } catch (e) {
      // Gibt nie auf, sonst bliebe die Klingel stumm
      await this.ctx.storage.setAlarm(Date.now() + NOCHMAL);
    }
  }

  async timerStellen(bis) {
    await this.ctx.storage.delete("kontrolle");
    await this.ctx.storage.put("bis", bis);
    await this.ctx.storage.setAlarm(bis);
  }

  async timerLoeschen() {
    await this.ctx.storage.delete(["bis", "kontrolle"]);
    await this.ctx.storage.deleteAlarm();
  }

  async bericht(z) {
    const bis = (!z.an && (await this.ctx.storage.get("bis"))) || null;
    return { klingel: z.an ? "an" : "aus", bis, erreichbar: z.erreichbar, wetter: await this.wetter() };
  }

  async wetter() {
    return (await this.ctx.storage.get("wetter")) || null;
  }

  /* ---------- Homematic IP ---------- */

  // Gemerkter Stand {an, erreichbar, zeit, gelesen}, gelesen = false nach eigenem Schalten. Fragt Homematic nur, wenn er zu alt ist
  async zustand() {
    const stand = await this.ctx.storage.get("stand");
    const alter = stand ? Date.now() - stand.zeit : Infinity;
    if (stand && alter < (stand.gelesen ? ZUSTAND_GILT : NACHSEHEN)) return stand;
    const pause = await this.ctx.storage.get("pause"); // {bis, dauer, grund}
    if (pause && Date.now() < pause.bis) {
      if (alter < ZUSTAND_NOTFALLS) return stand;
      throw new Fehler(pause.grund);
    }
    try {
      return await this.abfragen();
    } catch (e) {
      if (alter < ZUSTAND_NOTFALLS) return stand;
      throw e;
    }
  }

  async abfragen() {
    try {
      const z = await this.ausHomematic();
      await this.ctx.storage.delete("pause");
      return z;
    } catch (e) {
      const alt = await this.ctx.storage.get("pause");
      const dauer = e instanceof Gedrosselt
        ? Math.min(Math.max(PAUSE_DROSSELUNG, 2 * (alt?.dauer || 0)), PAUSE_MAX) : PAUSE_FEHLER;
      const grund = e instanceof Fehler ? e.message : "Homematic nicht erreichbar";
      await this.ctx.storage.put("pause", { bis: Date.now() + dauer, dauer, grund });
      throw e;
    }
  }

  // Lädt den Zustand der ganzen Anlage. Teuer, nur über abfragen() benutzen.
  async ausHomematic() {
    const alles = await this.post("home/getCurrentState", kennung(this.env));
    const wetter = findeWetter(alles);
    if (wetter) await this.ctx.storage.put("wetter", wetter);
    const kontakt = Object.values(alles.devices || {}).map(leseBriefkasten).find(Boolean) || null;
    await briefkastenVon(this.env).abgleichen(kontakt).catch(() => {}); // darf die Klingel nie stören
    const treffer = [];
    for (const g of Object.values(alles.devices || {})) {
      const kanaele = Object.values(g.functionalChannels || {});
      const schalter = kanaele.filter((k) => SCHALTER.test(k.functionalChannelType || "") && typeof k.on === "boolean");
      const heisst = (x) => (x.label || "").trim().toLowerCase() === NAME;
      const passend = schalter.filter(heisst);
      // Der Name steht am Gerät oder (bei Mehrfachschaltern) am einzelnen Kanal
      const gewaehlt = passend.length ? passend : heisst(g) && schalter.length === 1 ? schalter : [];
      for (const k of gewaehlt) {
        treffer.push({ geraet: g.id, kanal: k.index, an: !k.on, erreichbar: !kanaele.some((x) => x.unreach) });
      }
    }
    if (treffer.length !== 1) {
      throw new Fehler(treffer.length ? "Mehrere Schalter heißen „Klingel“" : "Schalter „Klingel“ nicht gefunden");
    }
    const { geraet, kanal, an, erreichbar } = treffer[0];
    await this.ctx.storage.put("ziel", { geraet, kanal });
    const stand = { an, erreichbar, zeit: Date.now(), gelesen: true };
    await this.ctx.storage.put("stand", stand);
    return stand;
  }

  async schalten(klingelAn) {
    // Der Schalter ist meist schon bekannt, dann genügt ein einziger Befehl
    let stand = await this.ctx.storage.get("stand");
    if (!(await this.ctx.storage.get("ziel")) || !stand?.erreichbar) stand = await this.abfragen();
    if (!stand.erreichbar) throw new Fehler("Schalter ist nicht erreichbar");
    const ziel = await this.ctx.storage.get("ziel");
    await this.ctx.storage.delete("stand"); // ab jetzt ungewiss, falls keine Antwort kommt
    try {
      await this.post("device/control/setSwitchState", { channelIndex: ziel.kanal, deviceId: ziel.geraet, on: !klingelAn });
    } catch (e) {
      if (e instanceof Gedrosselt) await this.ctx.storage.put("stand", stand); // sicher nicht ausgeführt
      throw e;
    }
    await this.ctx.storage.put("stand", { an: klingelAn, erreichbar: true, zeit: Date.now(), gelesen: false });
  }

  async host(neu) {
    let url = neu ? null : await this.ctx.storage.get("host");
    if (!url) {
      url = (await nachschlagen(this.env)).urlREST;
      await this.ctx.storage.put("host", url);
    }
    return url;
  }

  async post(pfad, daten) {
    const zugang = await ausweis(this.env);
    const senden = async (neuerHost) => fetch(`${await this.host(neuerHost)}/hmip/${pfad}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", VERSION: "12", ...zugang },
      body: JSON.stringify(daten),
      signal: AbortSignal.timeout(10000),
    });
    let r;
    try {
      r = await senden(false);
      if (r.status >= 500) throw new Error("Serverfehler");
    } catch (e) {
      r = await senden(true); // Homematic verlegt Anlagen manchmal auf einen anderen Server
    }
    if (r.status === 429) throw new Gedrosselt();
    if (r.status === 401 || r.status === 403) throw new Fehler("Homematic-Zugang abgelehnt");
    if (!r.ok) throw new Fehler("Homematic meldet Fehler " + r.status);
    const text = await r.text();
    return text ? JSON.parse(text) : {};
  }
}

/*
 * Hört Homematic zu und merkt sich die Öffnungen des Briefkastens. Eigenes Objekt mit eigenem
 * Alarm, damit hier nichts den Timer der Klingel stören kann.
 *
 * Gespeichert: post {seit, zuletzt, geleert}  seit = erste Öffnung seit dem Leeren (null = Fahne unten)
 *              kontakt {offen, erreichbar, gefunden}
 */
export class Briefkasten extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ws = null;
    this.verbundenSeit = 0;
    this.letzteMeldung = 0;    // irgendeine Meldung der Anlage
    this.letzterKontakt = 0;   // Meldung des Briefkastens
    this.schlange = Promise.resolve();
  }

  async bericht() {
    // Startet die Verbindung nach dem Einrichten und falls der Alarm je verloren geht
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now());
    const kontakt = await this.ctx.storage.get("kontakt");
    const post = (await this.ctx.storage.get("post")) || {};
    return {
      gefunden: kontakt ? kontakt.gefunden : null,
      erreichbar: kontakt ? kontakt.erreichbar : null,
      lauscht: istTag() ? !!this.ws : null, // null = Nachtruhe
      seit: post.seit || null,
      zuletzt: post.zuletzt || null,
      geleert: post.geleert || null,
    };
  }

  async leeren() {
    const post = (await this.ctx.storage.get("post")) || {};
    await this.ctx.storage.put("post", { ...post, seit: null, geleert: Date.now() });
    return this.bericht();
  }

  // Stand aus der ohnehin laufenden Abfrage der Klingel: fängt auf, was ohne Verbindung geschah
  async abgleichen(k) {
    if (!k) {
      const alt = (await this.ctx.storage.get("kontakt")) || { offen: null, erreichbar: false };
      await this.ctx.storage.put("kontakt", { ...alt, gefunden: false });
      return;
    }
    // Die Abfrage kann älter sein als eine gerade eingetroffene Meldung
    if (Date.now() - this.letzterKontakt < MINUTE) return;
    await this.merken(k, Math.min(k.zeit || Date.now(), Date.now()));
  }

  async merken(k, zeit) {
    const alt = await this.ctx.storage.get("kontakt");
    const offen = k.offen ?? alt?.offen ?? null;
    // Der Kontakt meldet seinen Zustand regelmäßig erneut; nur der Wechsel auf "offen" zählt
    if (offen && !alt?.offen) {
      const post = (await this.ctx.storage.get("post")) || {};
      await this.ctx.storage.put("post", { ...post, seit: post.seit || zeit, zuletzt: zeit });
    }
    await this.ctx.storage.put("kontakt", { offen, erreichbar: k.erreichbar, gefunden: true });
  }

  /* ---------- Verbindung ---------- */

  async alarm() {
    let weiter = PULS;
    try {
      if (!istTag()) {
        this.trennen();
        weiter = PULS_NACHTS;
      } else {
        if (this.ws && Date.now() - this.letzteMeldung > STILLE) this.trennen();
        if (this.ws) {
          if (Date.now() - this.verbundenSeit >= STABIL) await this.ctx.storage.delete("fehlversuche");
        } else {
          await this.verbinden();
        }
      }
    } catch (e) {
      weiter = await this.pause(e instanceof Gedrosselt);
    }
    await this.ctx.storage.setAlarm(Date.now() + weiter);
  }

  // Nach jedem Fehlschlag doppelt so lange warten, bei einer Drosselung besonders lange
  async pause(gedrosselt) {
    const n = ((await this.ctx.storage.get("fehlversuche")) || 0) + 1;
    await this.ctx.storage.put("fehlversuche", n);
    return gedrosselt ? PAUSE_DROSSELUNG : Math.min(MINUTE * 2 ** (n - 1), WARTEN_MAX);
  }

  trennen() {
    const ws = this.ws;
    this.ws = null;
    try { ws?.close(1000); } catch (e) { /* war schon zu */ }
  }

  async verbinden() {
    const fehlversuche = (await this.ctx.storage.get("fehlversuche")) || 0;
    let url = await this.ctx.storage.get("url");
    if (!url || fehlversuche % 3 === 2) { // Homematic verlegt Anlagen manchmal auf einen anderen Server
      url = (await nachschlagen(this.env)).urlWebSocket;
      await this.ctx.storage.put("url", url);
    }
    // Die Frist gilt nur dem Aufbau: AbortSignal.timeout würde später die stehende Verbindung kappen
    const abbruch = new AbortController();
    const frist = setTimeout(() => abbruch.abort(), 20000);
    const r = await fetch(url.replace(/^ws/, "http"), {
      headers: { Upgrade: "websocket", ...(await ausweis(this.env)) },
      signal: abbruch.signal,
    }).finally(() => clearTimeout(frist));
    if (r.status === 429) throw new Gedrosselt();
    const ws = r.webSocket;
    if (!ws) throw new Fehler("Keine Live-Verbindung");
    ws.addEventListener("message", (e) => {
      if (this.ws !== ws) return;
      this.letzteMeldung = Date.now();
      // Der Reihe nach, sonst könnte "zu" ein "offen" überholen
      this.schlange = this.schlange.then(() => this.meldung(e.data)).catch(() => {});
    });
    const ende = () => {
      if (this.ws !== ws) return;
      this.trennen();
      this.ctx.waitUntil(this.neuVerbinden());
    };
    ws.addEventListener("close", ende);
    ws.addEventListener("error", ende);
    this.ws = ws;
    this.verbundenSeit = this.letzteMeldung = Date.now();
    ws.accept();
  }

  async neuVerbinden() {
    const kurz = Date.now() - this.verbundenSeit < STABIL;
    await this.ctx.storage.setAlarm(Date.now() + (kurz ? await this.pause(false) : 5000));
  }

  async meldung(daten) {
    const zeit = Date.now();
    const text = typeof daten === "string" ? daten : await new Response(daten).text();
    for (const e of Object.values(JSON.parse(text).events || {})) {
      const k = leseBriefkasten(e.device);
      if (!k) continue;
      this.letzterKontakt = zeit;
      await this.merken(k, zeit);
    }
  }
}
