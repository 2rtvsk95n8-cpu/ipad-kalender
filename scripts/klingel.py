#!/usr/bin/env python3
"""Helfer für den Workflow "Klingel-Dienst einrichten".

Aufruf:  python scripts/klingel.py adresse AUSGABE.json   workers.dev-Adresse ermitteln
         python scripts/klingel.py pruefen klingel.json   Dienst abfragen (schaltet nichts)

Umgebung: CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID bzw. DATA_KEY.
"""
import hashlib
import json
import os
import sys
import time
import urllib.error
import urllib.request

DIENST = "ipad-klingel"  # wie "name" in klingel/wrangler.toml
VERSUCHE = 12            # eine neue workers.dev-Adresse braucht anfangs etwas


def abruf(url: str, token: str, methode: str = "GET", daten: dict | None = None) -> tuple[int, dict]:
    anfrage = urllib.request.Request(
        url, method=methode, data=json.dumps(daten).encode() if daten else None,
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json", "User-Agent": "ipad-kalender"})
    try:
        with urllib.request.urlopen(anfrage, timeout=30) as r:
            return r.status, json.load(r)
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.load(e)
        except ValueError:
            return e.code, {}


def adresse(ausgabe: str) -> None:
    konto = os.environ["CLOUDFLARE_ACCOUNT_ID"].strip()
    token = os.environ["CLOUDFLARE_API_TOKEN"].strip()
    url = f"https://api.cloudflare.com/client/v4/accounts/{konto}/workers/subdomain"
    status, antwort = abruf(url, token)
    if status in (401, 403):
        sys.exit("::error::Cloudflare lehnt den Token ab. Passen CLOUDFLARE_API_TOKEN und CLOUDFLARE_ACCOUNT_ID zusammen?")
    name = (antwort.get("result") or {}).get("subdomain")
    if not name:  # neues Konto: einmalig eine Adresse reservieren
        wunsch = "kalender-" + hashlib.sha256(konto.encode()).hexdigest()[:10]
        status, antwort = abruf(url, token, "PUT", {"subdomain": wunsch})
        name = (antwort.get("result") or {}).get("subdomain")
        if not name:
            codes = ", ".join(str(f.get("code")) for f in antwort.get("errors") or [])
            sys.exit(f"::error::workers.dev-Adresse nicht angelegt (HTTP {status}, Code {codes or '?'})")
    with open(ausgabe, "w", encoding="utf-8") as f:
        json.dump({"url": f"https://{DIENST}.{name}.workers.dev/"}, f)
        f.write("\n")


def pruefe_briefkasten(url: str, antwort: dict) -> None:
    """Meldet nur, ob die Einrichtung stimmt. Ob Post da ist, gehört nicht ins öffentliche Log."""
    for _ in range(VERSUCHE):
        b = antwort.get("briefkasten") or {}
        if b.get("lauscht") is not False and b.get("gefunden") is not None:
            break
        time.sleep(10)
        _, antwort = abruf(url, os.environ["DATA_KEY"])
    if b.get("lauscht") is None:
        print("Briefkasten: Live-Verbindung ruht nachts")
    elif b["lauscht"]:
        print("Briefkasten: Live-Verbindung steht")
    else:
        print("::warning::Briefkasten: noch keine Live-Verbindung zu Homematic")
    if b.get("gefunden") is None:
        print("Briefkasten: Kontakt wird bei der nächsten Abfrage gesucht (höchstens 15 Minuten)")
    elif b["gefunden"]:
        print("Briefkasten: Kontakt gefunden")
    else:
        print("::warning::Kein Fensterkontakt heißt „Briefkasten“")


def pruefen(datei: str) -> None:
    with open(datei, encoding="utf-8") as f:
        url = json.load(f)["url"]
    meldung = ""
    for _ in range(VERSUCHE):
        try:
            status, antwort = abruf(url, os.environ["DATA_KEY"])
            # Log ist öffentlich: nicht ausgeben, ob die Klingel gerade an ist
            if status == 200 and "klingel" in antwort:
                if not antwort["erreichbar"]:
                    print("::warning::Schalter gefunden, funkt aber gerade nicht")
                print("Klingel-Dienst läuft, Schalter gefunden")
                pruefe_briefkasten(url, antwort)
                return
            meldung = antwort.get("fehler") or f"HTTP {status}"
            if "bremst" in meldung:
                print("::warning::Klingel-Dienst läuft, aber Homematic drosselt gerade")
                return
        except (OSError, ValueError) as e:
            meldung = type(e).__name__
        time.sleep(10)
    sys.exit(f"::error::Klingel-Dienst: {meldung}")


if __name__ == "__main__":
    befehle = {"adresse": adresse, "pruefen": pruefen}
    if len(sys.argv) != 3 or sys.argv[1] not in befehle:
        sys.exit("Aufruf: klingel.py adresse|pruefen DATEI")
    befehle[sys.argv[1]](sys.argv[2])
