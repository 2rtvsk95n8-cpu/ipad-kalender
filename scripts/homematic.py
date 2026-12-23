#!/usr/bin/env python3
"""Homematic IP: einmalig koppeln und Klingel-Dienst versorgen.

Aufruf:  python scripts/homematic.py koppeln homematic.enc
         python scripts/homematic.py dienst homematic.enc SECRETS.json

Umgebung: HMIP_SGTIN (Access Point/HCU), HMIP_PIN (nur falls vergeben), ICAL_URL,
DATA_KEY (nur für "dienst").

Der Zugangsschlüssel (Token) entsteht erst beim Koppeln. Er wird verschlüsselt in
homematic.enc abgelegt; der Schlüssel dafür wird aus den Secrets ICAL_URL und
HMIP_SGTIN abgeleitet. Die Action-Logs sind öffentlich, deshalb werden hier weder
Zugangsdaten noch Messwerte oder Gerätenamen ausgegeben.
"""
import asyncio
import base64
import json
import logging
import os
import sys
import time

from cryptography.fernet import Fernet, InvalidToken
from cryptography.hazmat.primitives.kdf.scrypt import Scrypt
from homematicip.auth import Auth
from homematicip.connection.connection_context import ConnectionContextBuilder
from homematicip.connection.rest_connection import RestConnection

WARTEZEIT = 300  # Sekunden, um die Taste am Gerät zu drücken
PAUSE = 4


def sgtin() -> str:
    wert = os.environ.get("HMIP_SGTIN", "").replace("-", "").replace(" ", "").strip().upper()
    if len(wert) != 24:
        sys.exit("::error::Secret HMIP_SGTIN fehlt oder ist nicht 24 Zeichen lang (ohne Bindestriche gezählt)")
    return wert


def verschluesselung(salz: bytes) -> Fernet:
    ical = os.environ.get("ICAL_URL", "").strip()
    if not ical:
        sys.exit("::error::Secret ICAL_URL fehlt")
    kdf = Scrypt(salt=salz, length=32, n=2**15, r=8, p=1)
    return Fernet(base64.urlsafe_b64encode(kdf.derive(f"{ical}\n{sgtin()}".encode())))


def speichere_token(pfad: str, token: str) -> None:
    salz = os.urandom(16)
    with open(pfad, "w", encoding="ascii") as f:
        f.write(base64.b64encode(salz).decode() + "\n" + verschluesselung(salz).encrypt(token.encode()).decode() + "\n")


def lade_token(pfad: str) -> str:
    with open(pfad, encoding="ascii") as f:
        salz, daten = f.read().split()
    try:
        return verschluesselung(base64.b64decode(salz)).decrypt(daten.encode()).decode()
    except InvalidToken:
        sys.exit("::error::homematic.enc passt nicht zu den Secrets. Bitte neu koppeln.")


async def koppeln(pfad: str) -> None:
    ap = sgtin()
    kontext = await ConnectionContextBuilder.build_context_async(ap)
    auth = Auth(RestConnection(kontext, log_status_exceptions=False), kontext.client_auth_token, ap)
    pin = os.environ.get("HMIP_PIN", "").strip()
    if pin:
        auth.set_pin(pin)

    ende = time.monotonic() + WARTEZEIT
    while True:
        antwort = await auth.connection_request(ap, "iPad-Kalender")
        if antwort.success:
            break
        if antwort.error_code == "INVALID_PIN":
            sys.exit("::error::Die PIN stimmt nicht oder fehlt (Secret HMIP_PIN)")
        if antwort.error_code != "ASSIGNMENT_LOCKED":
            sys.exit(f"::error::Kopplung abgelehnt: {antwort.error_code or antwort.status}")
        if time.monotonic() > ende:
            sys.exit("::error::Die Home Control Unit wurde nicht per Taste freigegeben")
        print("Bitte die Taste oben auf der Home Control Unit drücken ...", flush=True)
        await asyncio.sleep(PAUSE)

    print("Bitte jetzt die blau leuchtende Taste am Access Point drücken ...", flush=True)
    while not await auth.is_request_acknowledged():
        if time.monotonic() > ende:
            sys.exit("::error::Taste wurde nicht innerhalb von 5 Minuten gedrückt")
        await asyncio.sleep(PAUSE)

    token = await auth.request_auth_token()
    if os.environ.get("GITHUB_ACTIONS"):
        print(f"::add-mask::{token}", flush=True)
    await auth.confirm_auth_token(token)
    speichere_token(pfad, token)
    print("Kopplung erfolgreich")


def dienst(pfad: str, ausgabe: str) -> None:
    """Schreibt die Secrets für den Cloudflare Worker (klingel/worker.js) in eine Datei."""
    geheim = {"HMIP_TOKEN": lade_token(pfad), "HMIP_SGTIN": sgtin(), "SCHLUESSEL": os.environ["DATA_KEY"]}
    with open(os.open(ausgabe, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w", encoding="utf-8") as f:
        json.dump(geheim, f)


def main() -> None:
    logging.disable(logging.CRITICAL)  # Bibliothek soll nichts ins öffentliche Log schreiben
    args = sys.argv[1:]
    try:
        if len(args) == 2 and args[0] == "koppeln":
            asyncio.run(koppeln(args[1]))
        elif len(args) == 3 and args[0] == "dienst":
            dienst(args[1], args[2])
        else:
            sys.exit("Aufruf: homematic.py koppeln DATEI | dienst DATEI SECRETS.json")
    except Exception as e:  # nur die Art des Fehlers nennen, Details könnten Zugangsdaten enthalten
        sys.exit(f"::error::Homematic IP: {type(e).__name__}")


if __name__ == "__main__":
    main()
