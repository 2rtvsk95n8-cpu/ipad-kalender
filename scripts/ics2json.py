#!/usr/bin/env python3
"""Lädt einen iCloud-/Google-Kalender (ICS) und schreibt die Termine als kompaktes JSON.

Aufruf:  ICAL_URL=webcal://... python scripts/ics2json.py AUSGABE.json
Wiederkehrende Termine, Ausnahmen (EXDATE) und verschobene Einzeltermine
(RECURRENCE-ID) werden über die Bibliothek recurring_ical_events aufgelöst.
"""
import datetime as dt
import json
import os
import sys
import urllib.request
from zoneinfo import ZoneInfo

import icalendar
import recurring_ical_events

TZ = ZoneInfo("Europe/Berlin")
TAGE_ZURUECK = int(os.environ.get("TAGE_ZURUECK", "62"))
TAGE_VORAUS = int(os.environ.get("TAGE_VORAUS", "400"))
# "1" = auch den Ort mit veröffentlichen
MIT_ORT = os.environ.get("MIT_ORT", "1") == "1"


def lade_ics(url: str) -> bytes:
    url = url.strip()
    if url.startswith("webcal://"):
        url = "https://" + url[len("webcal://"):]
    req = urllib.request.Request(url, headers={"User-Agent": "ipad-kalender/1.0"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read()


def to_local(value):
    """date oder datetime -> (allDay, Wert)."""
    if isinstance(value, dt.datetime):
        if value.tzinfo is None:
            value = value.replace(tzinfo=TZ)
        return False, value
    return True, value


def konvertiere(ics_bytes: bytes, heute: dt.date) -> dict:
    cal = icalendar.Calendar.from_ical(ics_bytes)
    von = heute - dt.timedelta(days=TAGE_ZURUECK)
    bis = heute + dt.timedelta(days=TAGE_VORAUS)
    out = []
    for ev in recurring_ical_events.of(cal).between(von, bis):
        if str(ev.get("STATUS", "")).upper() == "CANCELLED":
            continue
        start = ev.get("DTSTART")
        if start is None:
            continue
        ende = ev.get("DTEND")
        all_day, s = to_local(start.dt)
        if ende is not None:
            _, e = to_local(ende.dt)
        elif ev.get("DURATION") is not None:
            e = s + ev.get("DURATION").dt
        else:
            e = s + dt.timedelta(days=1) if all_day else s
        item = {"t": str(ev.get("SUMMARY", "")).strip() or "(ohne Titel)"}
        if all_day:
            if isinstance(e, dt.datetime):
                e = e.date()
            if e <= s:
                e = s + dt.timedelta(days=1)
            item.update(a=1, s=s.isoformat(), e=e.isoformat())
        else:
            item.update(s=int(s.timestamp() * 1000), e=int(e.timestamp() * 1000))
        if MIT_ORT and ev.get("LOCATION"):
            item["l"] = str(ev.get("LOCATION")).strip()
        out.append(item)

    def sortkey(i):
        if i.get("a"):
            d = dt.date.fromisoformat(i["s"])
            return dt.datetime(d.year, d.month, d.day, tzinfo=TZ).timestamp() * 1000
        return i["s"]

    out.sort(key=sortkey)
    return {"updated": int(dt.datetime.now(dt.timezone.utc).timestamp() * 1000), "events": out}


def main():
    if len(sys.argv) != 2:
        sys.exit("Aufruf: ics2json.py AUSGABE.json")
    quelle = os.environ.get("ICS_FILE")
    if quelle:
        with open(quelle, "rb") as f:
            data = f.read()
    else:
        url = os.environ.get("ICAL_URL", "")
        if not url:
            sys.exit("ICAL_URL ist nicht gesetzt (Repository-Secret fehlt?)")
        data = lade_ics(url)
    result = konvertiere(data, dt.datetime.now(TZ).date())
    with open(sys.argv[1], "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, separators=(",", ":"))
    print(f"{len(result['events'])} Termine geschrieben")


if __name__ == "__main__":
    main()
