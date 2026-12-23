/*
 * Klingel-Dienst (Cloudflare Worker): schaltet den Homematic-IP-Schalter "Klingel".
 *
 *   GET  /            -> {"klingel":"an"|"aus","bis":ms|null,"erreichbar":true|false,"wetter":{...}|null}
 *   POST / {"klingel":"an"}
 *   POST / {"klingel":"aus"}              aus, bis wieder eingeschaltet wird
 *   POST / {"klingel":"aus","stunden":1}  schaltet nach Ablauf selbst wieder ein
 *
 * Achtung, umgekehrte Logik: Homematic "An" = Klingel stumm, Homematic "Aus" = Klingel an.
 *
 * Der Homematic-Zugang kann die ganze Anlage steuern. Er bleibt deshalb hier als Secret;
 * von außen lässt sich nur dieser eine Schalter bedienen, und nur mit dem Schlüssel.
 * "wetter" sind die Messwerte der eigenen Wetterstation. Sie stecken ohnehin in jeder
 * Homematic-Antwort und kosten keine zusätzliche Abfrage.
 *
 * Der Timer läuft hier (Durable-Object-Alarm), also auch wenn das iPad schläft.
 */
import { DurableObject } from "cloudflare:workers";

const LOOKUP = "https://lookup.homematic.com:48335/getHost";
const NAME = "klingel";
const SCHALTER = /SWITCH.*_CHANNEL$/;
const ZUSTAND_GILT = 20000; // ms: so lange keine neue Abfrage bei Homematic
const NOCHMAL = 60000;      // ms: Wiederholung, wenn das Einschalten nach dem Timer scheitert
const MAX_STUNDEN = 12;

// Wetterstation: Auswahl und Feldnamen wie in scripts/homematic.py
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
    let ergebnis;
    if (request.method === "GET") {
      ergebnis = await klingel.lesen();
    } else if (request.method === "POST") {
      const b = await request.json().catch(() => null);
      const stunden = b?.stunden ?? null;
      if (!b || !["an", "aus"].includes(b.klingel) ||
          (stunden !== null && !(b.klingel === "aus" && Number.isFinite(stunden) && stunden > 0 && stunden <= MAX_STUNDEN))) {
        return antwort({ fehler: "Ungültige Anfrage" }, 400);
      }
      ergebnis = await klingel.stellen(b.klingel === "an", stunden);
    } else {
      return antwort({ fehler: "Nicht erlaubt" }, 405);
    }
    return antwort(ergebnis, ergebnis.fehler ? 502 : 200);
  },
};

export class Klingel extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.schlange = Promise.resolve();
    this.zuletzt = null; // {an, erreichbar, zeit}
    this.wetter = null;  // letzte Messwerte der Wetterstation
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
      return { fehler: e instanceof Fehler ? e.message : "Homematic nicht erreichbar", wetter: this.wetter };
    }
  }

  lesen() {
    return this.sicher(async () => {
      const z = await this.zustand();
      // Von Hand (z. B. in der Homematic-App) wieder eingeschaltet: Timer ist hinfällig
      if (z.an) await this.timerLoeschen();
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
          // Antwort unklar? Nur zurücknehmen, wenn die Klingel nachweislich noch an ist.
          const z = await this.zustand(true).catch(() => null);
          if (z?.an) await this.timerLoeschen();
          else if (z && vorher) await this.timerStellen(vorher);
          throw e;
        }
      }
      return this.bericht(this.zuletzt);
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
        await this.schalten(true);
        await this.timerLoeschen();
      });
    } catch (e) {
      await this.ctx.storage.setAlarm(Date.now() + NOCHMAL);
    }
  }

  async timerStellen(bis) {
    await this.ctx.storage.put("bis", bis);
    await this.ctx.storage.setAlarm(bis);
  }

  async timerLoeschen() {
    await this.ctx.storage.delete("bis");
    await this.ctx.storage.deleteAlarm();
  }

  async bericht(z) {
    const bis = (await this.ctx.storage.get("bis")) || null;
    return { klingel: z.an ? "an" : "aus", bis, erreichbar: z.erreichbar, wetter: this.wetter };
  }

  /* ---------- Homematic IP ---------- */

  async zustand(frisch = false) {
    if (!frisch && this.zuletzt && Date.now() - this.zuletzt.zeit < ZUSTAND_GILT) return this.zuletzt;
    const alles = await this.post("home/getCurrentState", this.kennung());
    this.wetter = findeWetter(alles) || this.wetter;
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
    this.zuletzt = { an, erreichbar, zeit: Date.now() };
    return this.zuletzt;
  }

  async schalten(klingelAn) {
    // Vorher nachsehen: findet den Schalter und merkt, ob er überhaupt funkt
    const z = await this.zustand();
    if (!z.erreichbar) {
      this.zuletzt = null;
      throw new Fehler("Schalter ist nicht erreichbar");
    }
    const ziel = await this.ctx.storage.get("ziel");
    this.zuletzt = null;
    await this.post("device/control/setSwitchState", { channelIndex: ziel.kanal, deviceId: ziel.geraet, on: !klingelAn });
    this.zuletzt = { an: klingelAn, erreichbar: true, zeit: Date.now() };
  }

  kennung() {
    return {
      clientCharacteristics: {
        apiVersion: "10", applicationIdentifier: "homematicip-python", applicationVersion: "1.0",
        deviceManufacturer: "none", deviceType: "Computer", language: "de_DE", osType: "Linux", osVersion: "1",
      },
      id: this.env.HMIP_SGTIN,
    };
  }

  async host(neu) {
    let url = neu ? null : await this.ctx.storage.get("host");
    if (!url) {
      const r = await fetch(this.env.LOOKUP_URL || LOOKUP, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(this.kennung()),
        signal: AbortSignal.timeout(10000),
      });
      if (!r.ok) throw new Fehler("Homematic nicht erreichbar");
      url = (await r.json()).urlREST;
      await this.ctx.storage.put("host", url);
    }
    return url;
  }

  async post(pfad, daten) {
    const clientauth = [...(await sha("SHA-512", this.env.HMIP_SGTIN + "jiLpVitHvWnIGD1yo7MA"))]
      .map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
    const senden = async (neuerHost) => fetch(`${await this.host(neuerHost)}/hmip/${pfad}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json", VERSION: "12", AUTHTOKEN: this.env.HMIP_TOKEN,
        CLIENTAUTH: clientauth, "ACCESSPOINT-ID": this.env.HMIP_SGTIN,
      },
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
    if (r.status === 429) throw new Fehler("Homematic bremst gerade, bitte später");
    if (r.status === 401 || r.status === 403) throw new Fehler("Homematic-Zugang abgelehnt");
    if (!r.ok) throw new Fehler("Homematic meldet Fehler " + r.status);
    const text = await r.text();
    return text ? JSON.parse(text) : {};
  }
}
