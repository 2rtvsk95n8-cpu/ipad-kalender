#!/usr/bin/env python3
"""Holt die Fotos aus einem öffentlich geteilten iCloud-Album und legt sie
verkleinert (für das iPad Air 1) in einem Ordner ab.

Aufruf:  ALBUM_URL=https://photos.icloud.com/shared/album/... \
         python scripts/album.py ZIELORDNER CACHEORDNER

Ergebnis: ZIELORDNER/<name>.jpg und ZIELORDNER/photos.json (Liste der Dateinamen).
Bereits verarbeitete Fotos werden im CACHEORDNER gemerkt und nicht neu geladen.

Apple bietet dafür keine offizielle Schnittstelle. Unterstützt werden:
- neue Links  https://photos.icloud.com/shared/album/<token>   (CloudKit)
- alte Links  https://www.icloud.com/sharedalbum/#<token>       (sharedstreams)
Das Album muss in der Fotos-App „Öffentliche Website“ eingeschaltet haben.
"""
import hashlib
import io
import json
import os
import random
import re
import shutil
import sys
import urllib.error
import urllib.parse
import urllib.request

from PIL import Image, ImageEnhance, ImageFilter, ImageOps

SCREEN_W, SCREEN_H = 2048, 1536   # iPad Air 1 im Querformat
# Seitenverhältnisse, die ohne Rand bildschirmfüllend gezeigt werden (4:3 = 1,33, 3:2 = 1,5)
RATIO_MIN, RATIO_MAX = 1.25, 1.55
VERSION = "v2"  # erhöhen, wenn sich die Bildaufbereitung ändert (lädt alles neu)
MAX_FOTOS = int(os.environ.get("MAX_FOTOS", "300"))
TIMEOUT = 60
CK = "https://ckdatabasews.icloud.com/database/1/com.apple.photos.cloud/production"


def post(url, body):
    req = urllib.request.Request(
        url, data=json.dumps(body).encode(), method="POST",
        headers={"Content-Type": "text/plain", "Origin": "https://www.icloud.com",
                 "User-Agent": "Mozilla/5.0 (ipad-kalender)"})
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
            return r.status, json.loads(r.read() or b"null")
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            return e.code, json.loads(raw or b"null")
        except ValueError:
            return e.code, None


def get_bytes(url):
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (ipad-kalender)"})
    with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
        return r.read()


def parse_link(link):
    link = link.strip()
    m = re.search(r"/shared/album/([A-Za-z0-9_-]+)", link)
    if m:
        return "cloudkit", m.group(1)
    m = re.search(r"#([A-Za-z0-9_-]+)", link)
    if m:
        return "sharedstreams", m.group(1)
    if re.fullmatch(r"[A-Za-z0-9_-]{6,80}", link):
        return ("sharedstreams" if link[0] in "AB" else "cloudkit"), link
    sys.exit("ALBUM_URL ist kein gültiger iCloud-Album-Link")


# ---------- neue Links (CloudKit) ----------
def cloudkit_fotos(token):
    """Liefert Liste von (id, download_url)."""
    q = urllib.parse.urlencode({"remapEnums": "true", "getCurrentSyncToken": "true",
                                "sharing_url_key": token})
    status, data = post(f"{CK}/public/records/resolve?{q}", {"shortGUIDs": [{"value": token}]})
    res = (data or {}).get("results", [{}])[0] if data else {}
    if status != 200 or not res or res.get("serverErrorCode"):
        sys.exit(f"Album nicht gefunden ({res.get('serverErrorCode') or status})")
    access = res.get("anonymousPublicAccess") or {}
    if res.get("requireAppleLogin") or not access.get("token"):
        sys.exit("Album ist nicht öffentlich: in Fotos „Öffentliche Website“ einschalten")
    base = access["databasePartition"].rstrip("/") + "/database/1/com.apple.photos.cloud/production/shared"
    q = urllib.parse.urlencode({"remapEnums": "true", "getCurrentSyncToken": "true",
                                "sharing_url_key": token, "publicAccessAuthToken": access["token"]})
    keys = ["itemType", "resJPEGFullRes", "resJPEGMedRes", "resOriginalRes", "resOriginalFileType",
            "masterRef", "isHidden", "assetDate"]
    records, sync = [], None
    for _ in range(100):
        zone = {"zoneID": res["zoneID"], "resultsLimit": 200, "desiredKeys": keys}
        if sync:
            zone["syncToken"] = sync
        status, data = post(f"{base}/changes/zone?{q}", {"zones": [zone]})
        z = (data or {}).get("zones", [{}])[0] if data else {}
        if status != 200 or not z or z.get("serverErrorCode"):
            sys.exit(f"Album konnte nicht gelesen werden ({z.get('serverErrorCode') or status})")
        records += z.get("records", [])
        if not z.get("moreComing") or not z.get("syncToken"):
            break
        sync = z["syncToken"]

    hidden = set()
    for r in records:
        f = r.get("fields") or {}
        if r.get("recordType") == "CPLAsset" and (f.get("isHidden") or {}).get("value"):
            ref = ((f.get("masterRef") or {}).get("value") or {}).get("recordName")
            if ref:
                hidden.add(ref)
    out = []
    for r in records:
        if r.get("recordType") != "CPLMaster" or r.get("deleted") or r.get("recordName") in hidden:
            continue
        f = r.get("fields") or {}
        typ = str((f.get("itemType") or {}).get("value") or (f.get("resOriginalFileType") or {}).get("value") or "")
        if re.search(r"movie|video|mpeg-4|mp4", typ, re.I):
            continue
        url = None
        for key in ("resJPEGFullRes", "resJPEGMedRes"):
            v = (f.get(key) or {}).get("value") or {}
            if v.get("downloadURL"):
                url = v["downloadURL"].replace("${f}", "photo.jpg")
                break
        if not url:
            v = (f.get("resOriginalRes") or {}).get("value") or {}
            if v.get("downloadURL") and re.search(r"jpe?g|png", typ, re.I):
                url = v["downloadURL"].replace("${f}", "photo.jpg")
        if url:
            out.append((r["recordName"], url))
    return out


# ---------- alte Links (sharedstreams) ----------
B62 = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"


def ss_host(token):
    n = 0
    for c in (token[1:2] if token[0] == "A" else token[1:3]):
        n = n * 62 + max(0, B62.find(c))
    return f"p{n:02d}-sharedstreams.icloud.com"


def sharedstreams_fotos(token):
    host = ss_host(token)
    for _ in range(4):
        status, data = post(f"https://{host}/{token}/sharedstreams/webstream", {"streamCtag": None})
        if data and data.get("X-Apple-MMe-Host"):
            host = data["X-Apple-MMe-Host"]
            continue
        break
    if status != 200 or not data or "photos" not in data:
        sys.exit(f"Album konnte nicht gelesen werden ({status})")
    fotos = []  # (guid, checksum)
    for p in data["photos"]:
        if p.get("mediaAssetType") == "video":
            continue
        ders = [d for d in (p.get("derivatives") or {}).values() if d.get("checksum")]
        if not ders:
            continue
        # größte Variante, die nicht viel größer als nötig ist
        ders.sort(key=lambda d: int(d.get("width") or 0) * int(d.get("height") or 0))
        passend = [d for d in ders if int(d.get("width") or 0) <= 2600] or ders[:1]
        fotos.append((p["photoGuid"], passend[-1]["checksum"]))
    out = []
    for i in range(0, len(fotos), 25):
        teil = fotos[i:i + 25]
        status, assets = post(f"https://{host}/{token}/sharedstreams/webasseturls",
                              {"photoGuids": [g for g, _ in teil]})
        items = (assets or {}).get("items", {})
        locs = (assets or {}).get("locations", {})
        for guid, chk in teil:
            it = items.get(chk)
            if it:
                scheme = (locs.get(it["url_location"]) or {}).get("scheme", "https")
                out.append((guid, f"{scheme}://{it['url_location']}{it['url_path']}"))
    return out


def verkleinern(raw):
    """Bild für das Querformat-Display (2048 x 1536) aufbereiten.

    Querformatfotos, die ungefähr 4:3 oder 3:2 sind, füllen den Bildschirm
    (am Rand wird nur wenig abgeschnitten). Hochformat-, quadratische und
    Panoramafotos werden vollständig gezeigt; der freie Rand wird mit einer
    unscharfen, abgedunkelten Version desselben Fotos gefüllt.
    """
    img = Image.open(io.BytesIO(raw))
    img = ImageOps.exif_transpose(img).convert("RGB")
    ratio = img.width / img.height
    if RATIO_MIN <= ratio <= RATIO_MAX:
        return jpeg(ImageOps.fit(img, (SCREEN_W, SCREEN_H), Image.LANCZOS))

    # Hintergrund: klein rechnen, weichzeichnen, abdunkeln, wieder vergrößern
    bg = ImageOps.fit(img, (SCREEN_W // 8, SCREEN_H // 8), Image.BILINEAR)
    bg = bg.filter(ImageFilter.GaussianBlur(6))
    bg = ImageEnhance.Brightness(bg).enhance(0.55)
    bg = bg.resize((SCREEN_W, SCREEN_H), Image.BICUBIC)

    fg = img.copy()
    fg.thumbnail((SCREEN_W, SCREEN_H), Image.LANCZOS)
    bg.paste(fg, ((SCREEN_W - fg.width) // 2, (SCREEN_H - fg.height) // 2))
    return jpeg(bg)


def jpeg(img):
    buf = io.BytesIO()
    img.save(buf, "JPEG", quality=82, progressive=True)
    return buf.getvalue()


def main():
    if len(sys.argv) != 3:
        sys.exit("Aufruf: album.py ZIELORDNER CACHEORDNER")
    ziel, cache = sys.argv[1], sys.argv[2]
    os.makedirs(ziel, exist_ok=True)
    os.makedirs(cache, exist_ok=True)
    link = os.environ.get("ALBUM_URL", "")
    if not link:
        print("ALBUM_URL nicht gesetzt, keine Album-Fotos")
        json.dump([], open(os.path.join(ziel, "photos.json"), "w"))
        return
    art, token = parse_link(link)
    try:
        fotos = cloudkit_fotos(token) if art == "cloudkit" else sharedstreams_fotos(token)
    except (SystemExit, Exception) as e:
        # Apple antwortet nicht wie erwartet: die zuletzt geladenen Fotos weiter zeigen
        print(f"::warning::Album nicht abrufbar ({e}); nutze zwischengespeicherte Fotos")
        namen = sorted(os.listdir(cache))
        for name in namen:
            shutil.copyfile(os.path.join(cache, name), os.path.join(ziel, name))
        namen.sort()  # feste Reihenfolge; gemischt wird auf dem iPad
        with open(os.path.join(ziel, "photos.json"), "w") as f:
            json.dump(namen, f)
        return
    fotos = fotos[-MAX_FOTOS:]
    namen, neu = [], 0
    for fid, url in fotos:
        name = hashlib.sha1((VERSION + fid).encode()).hexdigest()[:16] + ".jpg"
        cpath = os.path.join(cache, name)
        if not os.path.exists(cpath):
            try:
                data = verkleinern(get_bytes(url))
            except Exception as e:  # einzelnes kaputtes Foto überspringen
                print(f"Foto übersprungen: {type(e).__name__}")
                continue
            with open(cpath, "wb") as f:
                f.write(data)
            neu += 1
        shutil.copyfile(cpath, os.path.join(ziel, name))
        namen.append(name)
    # Cache aufräumen: gelöschte Fotos entfernen
    geloescht = 0
    for f in os.listdir(cache):
        if f not in namen:
            os.remove(os.path.join(cache, f))
            geloescht += 1
    if os.environ.get("GITHUB_OUTPUT"):
        with open(os.environ["GITHUB_OUTPUT"], "a") as f:
            f.write(f"changed={1 if (neu or geloescht) else 0}\n")
    namen.sort()  # feste Reihenfolge; gemischt wird auf dem iPad
    with open(os.path.join(ziel, "photos.json"), "w") as f:
        json.dump(namen, f)
    print(f"{len(namen)} Fotos im Album, {neu} neu geladen")


if __name__ == "__main__":
    main()
