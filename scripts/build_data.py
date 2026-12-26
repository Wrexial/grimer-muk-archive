#!/usr/bin/env python3
"""Build the static dataset for the Grimer & Muk Archive.

Sources
-------
* CardCorpus open JSON API: https://pokemon.cardcorpus.com/v1/  (CC BY 4.0)
* The starter spreadsheet: Grimer_Muk_Multilingual_and_Variants.xlsx

The script caches downloaded CardCorpus files under .cache/cardcorpus/ and
writes compact JSON files to data/.  Run it again whenever you want to refresh
the catalogue:  python scripts/build_data.py
"""

from __future__ import annotations

import difflib
import json
import re
import time
import unicodedata
import urllib.error
import urllib.request
import zipfile
import xml.etree.ElementTree as ET
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CACHE = ROOT / ".cache" / "cardcorpus"
DATA = ROOT / "data"
XLSX = ROOT / "Grimer_Muk_Multilingual_and_Variants.xlsx"

API = "https://pokemon.cardcorpus.com/v1/"
USER_AGENT = "MukGallary/1.0 (+https://github.com/; static fan archive)"
DEXES = (88, 89)
SPECIES = {88: "Grimer", 89: "Muk"}

LANGUAGE_INFO = {
    "en": {"name": "English", "short": "EN", "flag": "🇬🇧", "order": 1, "catalog": "english"},
    "ja": {"name": "Japanese", "short": "JP", "flag": "🇯🇵", "order": 2, "catalog": "japanese"},
    "fr": {"name": "French", "short": "FR", "flag": "🇫🇷", "order": 3, "catalog": "french"},
    "de": {"name": "German", "short": "DE", "flag": "🇩🇪", "order": 4, "catalog": "german"},
    "it": {"name": "Italian", "short": "IT", "flag": "🇮🇹", "order": 5, "catalog": "italian"},
    "es": {"name": "Spanish (Spain)", "short": "ES", "flag": "🇪🇸", "order": 6, "catalog": "spanish"},
    "es-419": {"name": "Latin American Spanish", "short": "ES-LA", "flag": "🇲🇽", "order": 7, "catalog": "latin-american-spanish"},
    "pt": {"name": "Portuguese", "short": "PT", "flag": "🇧🇷", "order": 8, "catalog": "portuguese"},
    "nl": {"name": "Dutch", "short": "NL", "flag": "🇳🇱", "order": 9, "catalog": "dutch"},
    "ko": {"name": "Korean", "short": "KO", "flag": "🇰🇷", "order": 10, "catalog": "korean"},
    "zh-Hans": {"name": "Simplified Chinese", "short": "ZH-S", "flag": "🇨🇳", "order": 11, "catalog": "zh-hans"},
    "zh-Hant": {"name": "Traditional Chinese", "short": "ZH-T", "flag": "🇹🇼", "order": 12, "catalog": "zh-hant"},
    "th": {"name": "Thai", "short": "TH", "flag": "🇹🇭", "order": 13, "catalog": "thai"},
    "id": {"name": "Indonesian", "short": "ID", "flag": "🇮🇩", "order": 14, "catalog": "indonesian"},
}

FORM_GROUPS = {
    "base": "Base form",
    "alolan": "Alolan form",
    "dual": "Base + Alolan",
}


# --------------------------------------------------------------------------
# CardCorpus download / cache
# --------------------------------------------------------------------------

def fetch_cardcorpus(path: str) -> bytes | None:
    """Return a CardCorpus file, using the local cache when available."""
    target = CACHE / path
    missing_marker = CACHE / (path + ".404")
    if target.exists():
        return target.read_bytes()
    if missing_marker.exists():
        return None
    target.parent.mkdir(parents=True, exist_ok=True)
    req = urllib.request.Request(API + path, headers={"User-Agent": USER_AGENT})
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=40) as resp:
                body = resp.read()
            target.write_bytes(body)
            return body
        except urllib.error.HTTPError as exc:
            if exc.code == 404:
                missing_marker.parent.mkdir(parents=True, exist_ok=True)
                missing_marker.write_text("404", encoding="utf-8")
                return None
            if attempt == 2:
                raise
            time.sleep(1)
        except Exception:
            if attempt == 2:
                raise
            time.sleep(1)
    return None


def fetch_many(paths: list[str]) -> None:
    """Download uncached files in parallel (keeps a small polite pool)."""
    missing = [
        p for p in paths
        if not (CACHE / p).exists() and not (CACHE / (p + ".404")).exists()
    ]
    if not missing:
        return
    print(f"Downloading {len(missing)} CardCorpus files…")
    done = 0
    with ThreadPoolExecutor(max_workers=8) as pool:
        futures = [pool.submit(fetch_cardcorpus, p) for p in missing]
        for fut in futures:
            fut.result()
            done += 1
            if done % 25 == 0 or done == len(missing):
                print(f"  {done}/{len(missing)}")


def load_json(path: str):
    raw = fetch_cardcorpus(path)
    if raw is None:
        return None
    return json.loads(raw)


# --------------------------------------------------------------------------
# Spreadsheet reader (stdlib only, no openpyxl needed)
# --------------------------------------------------------------------------

def read_xlsx(path: Path) -> dict[str, list[list[str]]]:
    ns = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
    main = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
    with zipfile.ZipFile(path) as zf:
        workbook = ET.fromstring(zf.read("xl/workbook.xml"))
        sheets = [
            (sheet.attrib["name"], f"xl/worksheets/sheet{i + 1}.xml")
            for i, sheet in enumerate(workbook.findall(".//m:sheets/m:sheet", ns))
        ]

        def col_num(ref: str) -> int:
            letters = "".join(ch for ch in ref if ch.isalpha())
            n = 0
            for ch in letters:
                n = n * 26 + ord(ch) - 64
            return n

        out: dict[str, list[list[str]]] = {}
        for name, sheet_path in sheets:
            root = ET.fromstring(zf.read(sheet_path))
            rows: list[list[str]] = []
            for row in root.findall(".//m:sheetData/m:row", ns):
                cells: dict[int, str] = {}
                for cell in row.findall("m:c", ns):
                    ref = cell.attrib.get("r", "A1")
                    ctype = cell.attrib.get("t")
                    if ctype == "inlineStr":
                        inline = cell.find("m:is", ns)
                        text = (
                            "".join(t.text or "" for t in inline.iter(main + "t"))
                            if inline is not None
                            else ""
                        )
                    else:
                        value = cell.find("m:v", ns)
                        text = value.text if value is not None else ""
                    cells[col_num(ref)] = text or ""
                if cells:
                    width = max(cells)
                    rows.append([cells.get(i, "") for i in range(1, width + 1)])
            out[name] = rows
    return out


def rows_to_dicts(rows: list[list[str]]) -> list[dict[str, str]]:
    if not rows:
        return []
    headers = rows[0]
    result = []
    for row in rows[1:]:
        result.append({headers[i]: (row[i] if i < len(row) else "") for i in range(len(headers))})
    return result


# --------------------------------------------------------------------------
# Helpers
# --------------------------------------------------------------------------

def norm(value: str | None) -> str:
    value = unicodedata.normalize("NFKD", value or "").lower()
    value = re.sub(r"[^a-z0-9]+", " ", value)
    return value.strip()


def num_norm(value: str | None) -> str:
    value = (value or "").strip().lower()
    if not value:
        return ""
    if "/" in value:
        value = value.split("/", 1)[0]
    value = value.replace("no.", "").strip()
    value = re.sub(r"^0+(\d)", r"\1", value)
    return value


def set_match_score(set_info: dict, wanted: str) -> float:
    if not wanted:
        return 0.0
    wanted_n = norm(wanted)
    names = [norm(set_info.get("name", "")), norm(set_info.get("englishName", ""))]
    best = 0.0
    for name in names:
        if not name:
            continue
        if name == wanted_n:
            best = max(best, 6.0)
        elif wanted_n and (wanted_n in name or name in wanted_n):
            best = max(best, 4.5)
        else:
            best = max(best, difflib.SequenceMatcher(None, name, wanted_n).ratio() * 3.0)
    return best


def compact_tell(value) -> str | None:
    if isinstance(value, dict):
        text = value.get("text")
        return text.strip() if isinstance(text, str) and text.strip() else None
    if isinstance(value, str) and value.strip():
        return value.strip()
    return None


# --------------------------------------------------------------------------
# Build cards
# --------------------------------------------------------------------------

def build_cards():
    index = load_json("index.json")
    vocab = load_json("vocabulary.json")
    if not index or not vocab:
        raise SystemExit("Could not load CardCorpus index/vocabulary. Check your connection.")

    catalogs = [c["id"] for c in index["catalogs"]]
    # These files are needed before we know which set files exist.
    fetch_many([f"sets/{cat}.json" for cat in catalogs])
    fetch_many(
        [
            f"pokemon-cards/{cat}/{dex}.json"
            for cat in catalogs
            for dex in DEXES
        ]
    )

    set_lists: dict[str, dict[str, dict]] = {}
    for cat in catalogs:
        data = load_json(f"sets/{cat}.json")
        if not data:
            set_lists[cat] = {}
            continue
        set_lists[cat] = {s["id"]: s for s in data.get("sets", [])}

    # Union every card that shows Grimer/Muk, including Alolan forms.
    raw_cards: dict[str, dict] = {}
    for dex in DEXES:
        for cat in catalogs:
            data = load_json(f"pokemon-cards/{cat}/{dex}.json")
            if not data:
                continue
            groups = [data.get("cards", [])]
            for form in data.get("forms", []):
                groups.append(form.get("cards", []))
            for group in groups:
                for card in group:
                    key = f"{card['set']}|{card['id']}"
                    if key not in raw_cards:
                        raw_cards[key] = {"dex": dex, "summary": card}

    # Find every set file needed to get the full card (variants, tells, etc.).
    fetch_many([f"sets/{entry['summary']['set']}.json" for entry in raw_cards.values()])

    full_cards: dict[str, dict] = {}
    for key, entry in raw_cards.items():
        summary = entry["summary"]
        set_data = load_json(f"sets/{summary['set']}.json")
        if not set_data:
            continue
        full = next((c for c in set_data.get("cards", []) if c["id"] == summary["id"]), None)
        if full is None:
            continue
        full_cards[key] = {"dex": entry["dex"], "summary": summary, "full": full, "set_data": set_data}

    # Cardmarket / TCGplayer product pairings (only sets listed in marketplaces.json have a file).
    marketplaces_manifest = load_json("marketplaces.json") or {}
    marketplace_set_ids = set(marketplaces_manifest.get("sets") or [])
    needed_market_sets = sorted({
        entry["full"]["set"] for entry in full_cards.values()
        if entry["full"]["set"] in marketplace_set_ids
    })
    fetch_many([f"marketplaces/{set_id}.json" for set_id in needed_market_sets])
    marketplaces = {
        set_id: load_json(f"marketplaces/{set_id}.json")
        for set_id in needed_market_sets
    }

    def label(kind: str, code) -> str | None:
        if code is None:
            return None
        group = vocab.get(kind, {})
        item = group.get(str(code)) if isinstance(group, dict) else None
        if isinstance(item, dict):
            return item.get("label") or str(code)
        return str(code)

    cards = []
    for key, entry in full_cards.items():
        dex = entry["dex"]
        summary = entry["summary"]
        full = entry["full"]
        set_data = entry["set_data"]
        set_summary = set_lists.get(set_data["catalog"], {}).get(full["set"], {})

        # Form information lives on the card's species entry when it is not ordinary.
        species_entry = (full.get("species") or [{}])[0]
        forms = species_entry.get("forms") or []
        has_alolan = any(":alola" in str(f.get("id", "")) for f in forms)
        has_ordinary = any(str(f.get("id", "")) == str(dex) for f in forms)
        if not forms:
            form_group = "base"
        elif has_alolan and has_ordinary:
            form_group = "dual"
        elif has_alolan:
            form_group = "alolan"
        else:
            form_group = "base"

        market_root = marketplaces.get(full["set"]) or {}
        market_card = (market_root.get("cards") or {}).get(full["id"]) or {}
        market_card_ids = market_card.get("cardmarket") or []
        market_variants = market_card.get("variants") or {}

        variants = []
        for v in full.get("variants", []):
            picture = v.get("picture") or {}
            front = picture.get("front") or {}
            image = front.get("image")
            image_of = front.get("of")
            distributions = [
                {
                    "id": d.get("id"),
                    "name": d.get("name"),
                    "category": d.get("category"),
                }
                for d in (v.get("distributions") or [])
            ]
            tell = compact_tell(v.get("tell"))
            if not tell and v.get("finish"):
                finish_vocab = vocab.get("finish", {}).get(v.get("finish"), {})
                tell = finish_vocab.get("tell")
            description = compact_tell(v.get("description"))
            if not description and v.get("role"):
                role_vocab = vocab.get("role", {}).get(v.get("role"), {})
                description = role_vocab.get("description")
            stamp = v.get("stamp")
            if isinstance(stamp, list):
                stamp_label = ", ".join(label("stamp", s) or str(s) for s in stamp)
            elif stamp is not None:
                stamp_label = label("stamp", stamp)
            else:
                stamp_label = None
            market_variant = market_variants.get(v["id"]) or {}
            market_product = (market_variant.get("cardmarket") or {}).get("product")
            variants.append(
                {
                    "key": f"{full['set']}|{full['id']}|{v['id']}",
                    "id": v["id"],
                    "name": v.get("name") or "Standard",
                    "role": v.get("role"),
                    "roleLabel": label("role", v.get("role")),
                    "finish": v.get("finish"),
                    "finishLabel": label("finish", v.get("finish")),
                    "edition": v.get("edition"),
                    "editionLabel": label("edition", v.get("edition")),
                    "stamp": stamp,
                    "stampLabel": stamp_label,
                    "printRun": v.get("printRun"),
                    "serialCode": v.get("serialCode"),
                    "eReaderStrip": v.get("eReaderStrip") or None,
                    "tell": tell,
                    "description": description,
                    "distributions": distributions,
                    "image": image,
                    "imageOf": image_of.get("id") if isinstance(image_of, dict) else None,
                    "watermark": front.get("watermark"),
                    "default": v.get("id") == full.get("defaultVariant"),
                    "cardmarket": market_product if isinstance(market_product, int) else None,
                }
            )

        card_picture = full.get("picture") or {}
        front = card_picture.get("front") or {}
        card_image = front.get("image")
        painting = full.get("painting") or {}
        painting_id = painting.get("id") if isinstance(painting, dict) else None

        released = full.get("released") or summary.get("released") or {}
        if not released.get("sort"):
            released = {
                **released,
                "sort": f"{released.get('date', '9999-99-99')}.99 {full['set']} {full['id']}",
            }

        set_type = set_data.get("type")
        set_info = {
            "id": full["set"],
            "name": set_data.get("name") or full["set"],
            "englishName": set_data.get("englishName") or set_data.get("name") or full["set"],
            "catalog": set_data.get("catalog"),
            "language": set_data.get("language"),
            "era": (set_data.get("era") or {}).get("name"),
            "type": set_type,
            "typeLabel": label("setType", set_type),
            "code": set_data.get("code"),
            "printedCode": set_data.get("printedCode"),
            "printedTotal": set_data.get("printedTotal"),
            "actualTotal": set_data.get("actualTotal"),
            "released": (set_data.get("released") or {}).get("date"),
            "logo": set_data.get("logo"),
            "symbol": set_data.get("symbol"),
        }

        language = full.get("language") or set_data.get("language") or ""
        lang_info = LANGUAGE_INFO.get(language, {
            "name": language,
            "short": language.upper(),
            "flag": "🏳️",
            "order": 99,
            "catalog": full.get("catalog") or set_data.get("catalog"),
        })

        artists = []
        for a in full.get("artists") or []:
            if isinstance(a, dict) and a.get("name"):
                artists.append(a["name"])
        if not artists and full.get("credit"):
            artists.append(full["credit"])

        card = {
            "key": key,
            "dex": dex,
            "speciesName": SPECIES[dex],
            "formGroup": form_group,
            "formLabel": FORM_GROUPS[form_group],
            "formNames": [f.get("name") for f in forms if f.get("name")] or [SPECIES[dex]],
            "name": full.get("name") or summary.get("name"),
            "englishName": full.get("englishName") or summary.get("englishName") or full.get("name"),
            "language": language,
            "languageName": lang_info["name"],
            "languageShort": lang_info["short"],
            "languageFlag": lang_info["flag"],
            "languageOrder": lang_info["order"],
            "catalog": full.get("catalog") or set_data.get("catalog"),
            "set": set_info,
            "number": full.get("number") or {"short": full["id"]},
            "rarity": full.get("rarity"),
            "rarityLabel": label("rarity", full.get("rarity")) if full.get("rarity") else None,
            "cardType": full.get("cardType"),
            "released": released,
            "credit": full.get("credit"),
            "artists": artists,
            "artworkId": painting_id or f"solo:{full['set']}/{full['id']}",
            "paintingId": painting_id,
            "image": card_image,
            "displayImage": card_image,
            "displayImageSource": "own" if card_image else None,
            "displayImageFrom": None,
            "watermark": front.get("watermark"),
            "backImage": (card_picture.get("back") or {}).get("image"),
            "oversized": bool(card_picture.get("oversized")),
            "variants": variants,
            "variantCount": len(variants),
            "defaultVariant": full.get("defaultVariant"),
            "cardmarket": [p for p in market_card_ids if isinstance(p, int)],
            "xlsxNotes": [],
        }
        # If the card-level picture is missing, fall back to a variant picture.
        if not card["displayImage"]:
            for variant in variants:
                if variant.get("image"):
                    card["displayImage"] = variant["image"]
                    card["displayImageSource"] = "variant"
                    card["displayImageFrom"] = variant["key"]
                    break
        cards.append(card)

    # Sort oldest first using CardCorpus' own sort key, with stable tie-breakers.
    cards.sort(key=lambda c: (c["released"].get("sort") or c["released"].get("date") or "9999", c["set"]["id"], c["number"].get("short", "")))

    # Fill cards that still have no image with the same artwork from another printing.
    by_artwork: dict[str, list[dict]] = defaultdict(list)
    for card in cards:
        by_artwork[card["artworkId"]].append(card)
    for group in by_artwork.values():
        donor = next((c for c in group if c["displayImage"]), None)
        if not donor:
            continue
        for card in group:
            if not card["displayImage"]:
                card["displayImage"] = donor["displayImage"]
                card["displayImageSource"] = "artwork"
                card["displayImageFrom"] = donor["key"]

    # Fill variants without a picture using the card's resolved image or a sibling variant.
    for card in cards:
        fallback = card["displayImage"]
        for variant in card["variants"]:
            if not variant["image"]:
                fallback_variant = next((v for v in card["variants"] if v.get("image")), None)
                variant["image"] = (
                    fallback_variant["image"] if fallback_variant else fallback
                )
                variant["imageIsFallback"] = True
            else:
                variant["imageIsFallback"] = False
        card["finishSummary"] = sorted(
            {v["finishLabel"] for v in card["variants"] if v.get("finishLabel")}
        )

    # Build compact artwork metadata for the Artworks view.
    artworks = []
    for artwork_id, group in by_artwork.items():
        first = group[0]
        languages = sorted(
            {c["language"] for c in group},
            key=lambda code: LANGUAGE_INFO.get(code, {}).get("order", 99),
        )
        cover = next((c["displayImage"] for c in group if c["displayImage"]), None)
        artworks.append(
            {
                "id": artwork_id,
                "title": first["englishName"],
                "speciesName": first["speciesName"],
                "formGroup": first["formGroup"],
                "kind": "painting" if not artwork_id.startswith("solo:") else "solo",
                "cover": cover,
                "coverKey": first["key"],
                "firstYear": (first["released"].get("date") or "")[:4],
                "languages": languages,
                "languageCount": len(languages),
                "cardCount": len(group),
                "cardKeys": [c["key"] for c in group],
            }
        )
    artworks.sort(key=lambda a: (a["title"].lower(), a["firstYear"], a["id"]))

    for card in cards:
        artwork = next(a for a in artworks if a["id"] == card["artworkId"])
        card["artworkTitle"] = artwork["title"]
        card["artworkCardCount"] = artwork["cardCount"]
        card["artworkLanguageCount"] = artwork["languageCount"]

    # Search blob used by the client.
    for card in cards:
        pieces = [
            card["name"],
            card["englishName"],
            card["set"]["name"],
            card["set"]["englishName"],
            card["set"].get("era") or "",
            card["set"].get("code") or "",
            card["number"].get("printed") or "",
            card["number"].get("short") or "",
            card["rarity"] or "",
            card["languageName"],
            card["languageShort"],
            " ".join(card["formNames"]),
            " ".join(card["artists"]),
            card["speciesName"],
            *card["finishSummary"],
            *[v.get("name", "") for v in card["variants"]],
        ]
        card["search"] = " ".join(str(p) for p in pieces if p).lower()

    return cards, artworks, vocab, index, set_lists


# --------------------------------------------------------------------------
# Match the spreadsheet rows to CardCorpus cards
# --------------------------------------------------------------------------

def match_checklist(rows: list[dict], cards: list[dict]) -> list[dict]:
    """Attach a matchedKey to each spreadsheet row.

    Most rows are English cards with a set and number.  Two rows are
    Japanese-only products; those have explicit aliases below because
    CardCorpus uses the product's own name (Vending Sheet 2 / V Starter Decks).
    """
    by_dex = {
        88: [c for c in cards if c["dex"] == 88],
        89: [c for c in cards if c["dex"] == 89],
    }
    # Explicit aliases for the two Japanese-only lines in the starter sheet.
    aliases = {
        "japanese expansion sheet 2": ("japanese/vending-sheet-2", "no-088"),
        "expansion sheet 2": ("japanese/vending-sheet-2", "no-088"),
        "darkness galarian slowbro v deck": ("japanese/v-starter-decks", "060"),
    }
    index = {c["key"]: c for c in cards}

    matched_rows = []
    for i, row in enumerate(rows, start=2):
        pokemon = (row.get("Pokémon") or "").strip()
        dex = 88 if pokemon == "Grimer" else 89
        card_name = (row.get("Card name") or "").strip()
        en_set = (row.get("English set / product") or "").strip()
        en_no = (row.get("English card no.") or "").strip()
        jp_set = (row.get("Japanese set / product") or "").strip()
        jp_no = (row.get("Japanese card no.") or "").strip()

        def number_matches(card: dict, wanted: str) -> bool:
            if not wanted:
                return False
            wanted_n = num_norm(wanted)
            return wanted_n in {
                num_norm(card["number"].get("printed", "")),
                num_norm(card["number"].get("short", "")),
            }

        def name_score(card: dict) -> float:
            wanted = norm(card_name)
            names = {norm(card["englishName"]), norm(card["name"])}
            return 5.0 if wanted in names else 0.0

        best_key = None
        best_score = 0.0
        method = None

        # 1. English rows: require name + number, prefer a matching set.
        if en_set and en_no:
            for card in by_dex[dex]:
                if card["catalog"] != "english":
                    continue
                ns = name_score(card)
                if not ns:
                    continue
                if not number_matches(card, en_no):
                    continue
                ss = set_match_score(card["set"], en_set)
                score = ns + 8.0 + ss
                if ss <= 0 and en_set.lower() not in {"151"}:
                    continue
                if score > best_score:
                    best_score, best_key, method = score, card["key"], "english-set-number"
            if best_key is None:
                # Some spreadsheet set names are only close, not exact.
                for card in by_dex[dex]:
                    if card["catalog"] != "english":
                        continue
                    if not name_score(card) or not number_matches(card, en_no):
                        continue
                    ss = set_match_score(card["set"], en_set)
                    score = name_score(card) + 6.0 + ss
                    if score > best_score:
                        best_score, best_key, method = score, card["key"], "english-number"

        # 2. Japanese-only rows (or a fallback): try set/number, then alias.
        if best_key is None and (jp_set or jp_no):
            for card in by_dex[dex]:
                if card["catalog"] != "japanese":
                    continue
                ns = name_score(card)
                if not ns:
                    continue
                nm = number_matches(card, jp_no) if jp_no else False
                ss = set_match_score(card["set"], jp_set)
                if jp_no and not nm:
                    continue
                score = ns + ss + (8.0 if nm else 0.0)
                if ss <= 0 and not nm:
                    continue
                if score > best_score:
                    best_score, best_key, method = score, card["key"], "japanese"
            if best_key is None:
                for alias_text, key in aliases.items():
                    if alias_text in (en_set.lower(), jp_set.lower()) and key in index:
                        best_key, method = key, "japanese-alias"
                        break

        matched = None
        if best_key and best_key in index:
            matched = index[best_key]
            matched["xlsxNotes"].append(
                {
                    "rowNumber": i,
                    "cardName": card_name,
                    "englishSet": en_set,
                    "englishNo": en_no,
                    "japaneseSet": jp_set,
                    "japaneseNo": jp_no,
                    "notes": row.get("Language / printing notes") or "",
                    "conditionNotes": row.get("Condition / variant notes") or "",
                    "scope": row.get("Checklist scope") or "",
                    "reference": row.get("Reference") or "",
                    "method": method,
                }
            )

        matched_rows.append(
            {
                "rowNumber": i,
                "pokemon": pokemon,
                "cardName": card_name,
                "englishSet": en_set,
                "englishNo": en_no,
                "japaneseSet": jp_set,
                "japaneseNo": jp_no,
                "notes": row.get("Language / printing notes") or "",
                "collectedRaw": row.get("Collected?") or "",
                "conditionNotes": row.get("Condition / variant notes") or "",
                "scope": row.get("Checklist scope") or "",
                "reference": row.get("Reference") or "",
                "matchedKey": best_key,
                "matchedName": matched["name"] if matched else None,
                "matchedSet": matched["set"]["name"] if matched else None,
                "matchedNumber": (matched["number"].get("printed") or "") if matched else None,
                "matchedLanguage": matched["languageName"] if matched else None,
                "matchedImage": matched["displayImage"] if matched else None,
                "matchedEnglishName": matched["englishName"] if matched else None,
                "matchedCatalog": matched["catalog"] if matched else None,
                "matchMethod": method,
            }
        )
    return matched_rows


# --------------------------------------------------------------------------
# Main
# --------------------------------------------------------------------------

def main():
    DATA.mkdir(parents=True, exist_ok=True)

    print("Building cards from CardCorpus…")
    cards, artworks, vocab, index, set_lists = build_cards()
    print(f"  {len(cards)} unique cards, {sum(c['variantCount'] for c in cards)} variants, {len(artworks)} artworks")

    # Spreadsheet data
    sheets = read_xlsx(XLSX)
    checklist_rows = rows_to_dicts(sheets["Starter checklist"])
    checklist = match_checklist(checklist_rows, cards)
    unmatched = [r for r in checklist if not r["matchedKey"]]
    if unmatched:
        print(f"WARNING: {len(unmatched)} checklist rows did not match:")
        for row in unmatched:
            print("  row", row["rowNumber"], row["cardName"], "|", row["englishSet"], row["englishNo"])

    guide = {
        "languageCoverage": rows_to_dicts(sheets["Language coverage"]),
        "foilGuide": rows_to_dicts(sheets["Foil and stamp guide"]),
        "readme": rows_to_dicts(sheets["Read me"]),
    }

    # ---- Meta ----
    lang_counts = Counter(c["language"] for c in cards)
    variant_lang_counts = Counter()
    for card in cards:
        variant_lang_counts[card["language"]] += card["variantCount"]
    languages = []
    for code, info in sorted(LANGUAGE_INFO.items(), key=lambda kv: kv[1]["order"]):
        count = lang_counts.get(code, 0)
        languages.append(
            {
                "code": code,
                "name": info["name"],
                "short": info["short"],
                "flag": info["flag"],
                "catalog": info["catalog"],
                "cardCount": count,
                "variantCount": variant_lang_counts.get(code, 0),
            }
        )

    # Sets present in the collection, with counts.
    set_counts = defaultdict(lambda: {"cardCount": 0, "variantCount": 0, "languages": set()})
    for card in cards:
        info = set_counts[card["set"]["id"]]
        info["cardCount"] += 1
        info["variantCount"] += card["variantCount"]
        info["languages"].add(card["language"])
    sets = []
    for set_id, counts in set_counts.items():
        card = next(c for c in cards if c["set"]["id"] == set_id)
        sets.append(
            {
                **card["set"],
                "cardCount": counts["cardCount"],
                "variantCount": counts["variantCount"],
                "languages": sorted(counts["languages"], key=lambda x: LANGUAGE_INFO.get(x, {}).get("order", 99)),
            }
        )
    sets.sort(key=lambda s: (s.get("released") or "9999", s["name"].lower()))

    def count_by(getter):
        counter = Counter()
        for card in cards:
            value = getter(card)
            if isinstance(value, list):
                for item in value:
                    if item:
                        counter[item] += 1
            elif value:
                counter[value] += 1
        return [{"value": k, "count": v} for k, v in counter.most_common()]

    finish_counts = Counter()
    role_counts = Counter()
    for card in cards:
        for variant in card["variants"]:
            finish_counts[variant.get("finishLabel") or "Unknown"] += 1
            role_counts[variant.get("roleLabel") or "Unknown"] += 1

    dates = sorted(c["released"].get("date") for c in cards if c["released"].get("date"))
    meta = {
        "generated": date.today().isoformat(),
        "source": {
            "name": "CardCorpus",
            "url": "https://www.cardcorpus.com/",
            "api": "https://pokemon.cardcorpus.com/v1/",
            "license": "CC BY 4.0",
            "credit": "Card data from CardCorpus (cardcorpus.com)",
        },
        "stats": {
            "cardCount": len(cards),
            "variantCount": sum(c["variantCount"] for c in cards),
            "languageCount": len([l for l in languages if l["cardCount"] > 0]),
            "artworkCount": len(artworks),
            "setCount": len(sets),
            "checklistRows": len(checklist),
            "checklistMatched": len(checklist) - len(unmatched),
            "earliest": dates[0] if dates else None,
            "latest": dates[-1] if dates else None,
            "grimerCards": sum(1 for c in cards if c["dex"] == 88),
            "mukCards": sum(1 for c in cards if c["dex"] == 89),
            "alolanCards": sum(1 for c in cards if c["formGroup"] == "alolan"),
            "dualCards": sum(1 for c in cards if c["formGroup"] == "dual"),
        },
        "languages": languages,
        "formGroups": [
            {"value": k, "label": v, "count": sum(1 for c in cards if c["formGroup"] == k)}
            for k, v in FORM_GROUPS.items()
        ],
        "species": [
            {"dex": 88, "name": "Grimer", "count": sum(1 for c in cards if c["dex"] == 88)},
            {"dex": 89, "name": "Muk", "count": sum(1 for c in cards if c["dex"] == 89)},
        ],
        "rarities": count_by(lambda c: c.get("rarityLabel") or c.get("rarity") or ""),
        "finishes": [{"value": k, "count": v} for k, v in finish_counts.most_common()],
        "roles": [{"value": k, "count": v} for k, v in role_counts.most_common()],
        "artists": count_by(lambda c: c.get("artists", [])),
        "sets": sets,
        "artworks": artworks,
        "guide": guide,
        "vocab": {
            "finish": {k: v.get("label") for k, v in vocab.get("finish", {}).items() if isinstance(v, dict)},
            "edition": {k: v.get("label") for k, v in vocab.get("edition", {}).items() if isinstance(v, dict)},
            "stamp": {k: v.get("label") for k, v in vocab.get("stamp", {}).items() if isinstance(v, dict)},
        },
    }

    # Trim internal/search fields? Keep search for fast client filtering.
    out_cards = []
    for card in cards:
        out_cards.append(
            {
                **card,
                "set": card["set"],
            }
        )

    (DATA / "cards.json").write_text(
        json.dumps(out_cards, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    (DATA / "meta.json").write_text(
        json.dumps(meta, ensure_ascii=False, indent=1),
        encoding="utf-8",
    )
    (DATA / "checklist.json").write_text(
        json.dumps(checklist, ensure_ascii=False, indent=1),
        encoding="utf-8",
    )

    # ---- Compact species index for the All Pokémon tab ----
    pokemon_raw = load_json("pokemon.json")
    if pokemon_raw:
        species_index = []
        for sp in pokemon_raw.get("species", []):
            species_index.append(
                {
                    "dex": sp.get("dex"),
                    "name": sp.get("name"),
                    "names": sp.get("names", {}),
                    "types": sp.get("types", []),
                    "generation": sp.get("generation"),
                    "category": sp.get("category"),
                    "tagline": sp.get("tagline"),
                    "forms": [{"id": f.get("id"), "name": f.get("name")} for f in sp.get("forms", [])],
                    "cardCount": sp.get("cardCount"),
                    "catalogs": sp.get("catalogs", []),
                    "picture": (sp.get("pictures") or {}).get("artwork") or None,
                }
            )
        (DATA / "pokemon.json").write_text(
            json.dumps(species_index, ensure_ascii=False, separators=(",", ":")),
            encoding="utf-8",
        )

    # ---- Set lookup for lazy per-species loading ----
    marketplaces_manifest = load_json("marketplaces.json") or {}
    marketplace_set_ids = set(marketplaces_manifest.get("sets") or [])
    sets_index = []
    for mapping in set_lists.values():
        for st in mapping.values():
            sets_index.append(
                {
                    "id": st.get("id"),
                    "catalog": st.get("catalog"),
                    "name": st.get("name"),
                    "englishName": st.get("englishName") or st.get("name"),
                    "era": (st.get("era") or {}).get("name"),
                    "type": st.get("type"),
                    "language": st.get("language"),
                    "released": (st.get("released") or {}).get("date"),
                    "code": st.get("code"),
                    "printedCode": st.get("printedCode"),
                    "printedTotal": st.get("printedTotal"),
                    "actualTotal": st.get("actualTotal"),
                    "logo": st.get("logo"),
                    "symbol": st.get("symbol"),
                    "hasMarketplaces": st.get("id") in marketplace_set_ids,
                }
            )
    sets_index.sort(key=lambda item: item.get("id") or "")
    (DATA / "sets.json").write_text(
        json.dumps(sets_index, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )

    print(f"Wrote {DATA / 'pokemon.json'} ({(DATA / 'pokemon.json').stat().st_size / 1024:.0f} KB)")
    print(f"Wrote {DATA / 'sets.json'} ({(DATA / 'sets.json').stat().st_size / 1024:.0f} KB)")
    print(f"Wrote {DATA / 'cards.json'} ({(DATA / 'cards.json').stat().st_size / 1024:.0f} KB)")
    print(f"Wrote {DATA / 'meta.json'} ({(DATA / 'meta.json').stat().st_size / 1024:.0f} KB)")
    print(f"Wrote {DATA / 'checklist.json'} ({(DATA / 'checklist.json').stat().st_size / 1024:.0f} KB)")
    print(
        f"Stats: {meta['stats']['cardCount']} cards, {meta['stats']['variantCount']} variants, "
        f"{meta['stats']['languageCount']} languages, {meta['stats']['artworkCount']} artworks, "
        f"{meta['stats']['setCount']} sets, checklist {meta['stats']['checklistMatched']}/{meta['stats']['checklistRows']} matched"
    )


if __name__ == "__main__":
    main()
