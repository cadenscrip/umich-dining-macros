#!/usr/bin/env python3
"""Serve MaizeCal locally and read menu nutrition from U-M dining pages."""

from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date, datetime
from html.parser import HTMLParser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import json
import re
import threading
import time
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, urlsplit
from urllib.request import Request, urlopen


ROOT = Path(__file__).resolve().parent
BASE_URL = "https://dining.umich.edu/menus-locations/dining-halls"
HALLS = {
    "Bursley": "bursley",
    "East Quad": "east-quad",
    "Markley": "markley",
    "Mosher-Jordan": "mosher-jordan",
    "North Quad": "north-quad",
    "South Quad": "south-quad",
    "Twigs at Oxford": "twigs-at-oxford",
    "Wolverine Village": "wolverine-village-dining-hall",
}
CACHE_SECONDS = 300
_cache = {}
_cache_lock = threading.Lock()


def clean_text(value):
    return re.sub(r"\s+", " ", value or "").strip()


def nutrition_value(pattern, text):
    match = re.search(pattern, text, re.IGNORECASE)
    if not match:
        return None
    return float(match.group(1).replace(",", ""))


MICRONUTRIENT_PATTERNS = {
    "fiber": (r"\bDietary\s+Fiber\s*(<\s*)?([0-9]+(?:\.[0-9]+)?)\s*(g|mg|mcg|µg|ug)\b", "g"),
    "sugar": (r"\bTotal\s+Sugars?\s*(<\s*)?([0-9]+(?:\.[0-9]+)?)\s*(g|mg|mcg|µg|ug)\b", "g"),
    "saturatedFat": (r"\bSaturated\s+Fat\s*(<\s*)?([0-9]+(?:\.[0-9]+)?)\s*(g|mg|mcg|µg|ug)\b", "g"),
    "sodium": (r"\bSodium\s*(<\s*)?([0-9]+(?:\.[0-9]+)?)\s*(g|mg|mcg|µg|ug)\b", "mg"),
    "potassium": (r"\bPotassium\s*(<\s*)?([0-9]+(?:\.[0-9]+)?)\s*(g|mg|mcg|µg|ug)\b", "mg"),
    "calcium": (r"\bCalcium\s*(<\s*)?([0-9]+(?:\.[0-9]+)?)\s*(g|mg|mcg|µg|ug)\b", "mg"),
    "iron": (r"\bIron\s*(<\s*)?([0-9]+(?:\.[0-9]+)?)\s*(g|mg|mcg|µg|ug)\b", "mg"),
    "vitaminD": (r"\bVitamin\s+D\s*(<\s*)?([0-9]+(?:\.[0-9]+)?)\s*(g|mg|mcg|µg|ug)\b", "mcg"),
    "vitaminC": (r"\bVitamin\s+C\s*(<\s*)?([0-9]+(?:\.[0-9]+)?)\s*(g|mg|mcg|µg|ug)\b", "mg"),
    "magnesium": (r"\bMagnesium\s*(<\s*)?([0-9]+(?:\.[0-9]+)?)\s*(g|mg|mcg|µg|ug)\b", "mg"),
    "zinc": (r"\bZinc\s*(<\s*)?([0-9]+(?:\.[0-9]+)?)\s*(g|mg|mcg|µg|ug)\b", "mg"),
    "vitaminB12": (r"\bVitamin\s+B-?12\s*(<\s*)?([0-9]+(?:\.[0-9]+)?)\s*(g|mg|mcg|µg|ug)\b", "mcg"),
}
GRAMS_PER_UNIT = {"g": 1.0, "mg": 0.001, "mcg": 0.000001}


def parse_micronutrients(text):
    micros = {}
    for key, (pattern, target_unit) in MICRONUTRIENT_PATTERNS.items():
        match = re.search(pattern, text, re.IGNORECASE)
        if not match:
            micros[key] = 0
            continue
        value = float(match.group(2).replace(",", ""))
        if match.group(1) and value == 1:
            value = 0.5
        source_unit = match.group(3).lower().replace("µ", "u")
        if source_unit in ("ug", "mcg"):
            source_unit = "mcg"
        elif source_unit not in GRAMS_PER_UNIT:
            micros[key] = 0
            continue
        micros[key] = value * GRAMS_PER_UNIT[source_unit] / GRAMS_PER_UNIT[target_unit]
    return micros


def parse_nutrition(text):
    facts = {
        "calories": nutrition_value(r"\bCalories\s*([0-9][0-9,]*)", text),
        "fat": nutrition_value(r"\bTotal\s+Fat\s*([0-9]+(?:\.[0-9]+)?)\s*g\b", text),
        "carbs": nutrition_value(r"\bTotal\s+Carbohydrate\s*([0-9]+(?:\.[0-9]+)?)\s*g\b", text),
        "protein": nutrition_value(r"\bProtein\s*([0-9]+(?:\.[0-9]+)?)\s*g\b", text),
        "micros": parse_micronutrients(text),
    }
    serving = re.search(
        r"\bServing\s+Size\s*(.+?)\s*Amount\s+Per\s+Serving\b",
        text,
        re.IGNORECASE,
    )
    facts["servingSize"] = clean_text(serving.group(1)) if serving else ""
    return facts


class DiningMenuParser(HTMLParser):
    """Read each menu item's adjacent Nutrition Facts panel."""

    def __init__(self, hall):
        super().__init__(convert_charrefs=True)
        self.hall = hall
        self.meal = "Other"
        self._heading_depth = 0
        self._heading_text = []
        self._name_depth = 0
        self._name_text = []
        self._pending_item = None
        self._nutrition_depth = 0
        self._nutrition_text = []
        self._nutrition_item = None
        self.items = []
        self.missing_nutrition = 0
        self._seen = set()

    def handle_starttag(self, tag, attrs):
        classes = set((dict(attrs).get("class") or "").split())
        if tag == "h3":
            self._heading_depth += 1
            self._heading_text = []
        if tag == "span" and "item-name" in classes:
            self._name_depth = 1
            self._name_text = []
        elif self._name_depth and tag == "span":
            self._name_depth += 1

        if "nutrition" in classes and tag == "div" and self._nutrition_depth == 0:
            self._nutrition_depth = 1
            self._nutrition_text = []
            self._nutrition_item = self._pending_item
            self._pending_item = None
        elif self._nutrition_depth and tag == "div":
            self._nutrition_depth += 1

    def handle_endtag(self, tag):
        if self._name_depth and tag == "span":
            self._name_depth -= 1
            if self._name_depth == 0:
                name = clean_text("".join(self._name_text))
                if name:
                    self._pending_item = {"name": name, "meal": self.meal}

        if self._heading_depth and tag == "h3":
            self._heading_depth -= 1
            heading = clean_text("".join(self._heading_text))
            if heading:
                self.meal = heading

        if self._nutrition_depth and tag == "div":
            self._nutrition_depth -= 1
            if self._nutrition_depth == 0:
                self._finish_nutrition()

    def handle_data(self, data):
        if self._heading_depth:
            self._heading_text.append(data)
        if self._name_depth:
            self._name_text.append(data)
        if self._nutrition_depth:
            self._nutrition_text.append(data)

    def _finish_nutrition(self):
        item = self._nutrition_item
        if not item:
            return
        facts = parse_nutrition(clean_text(" ".join(self._nutrition_text)))
        if any(facts[key] is None for key in ("calories", "protein", "carbs", "fat")):
            self.missing_nutrition += 1
            return
        key = (item["name"].casefold(), item["meal"].casefold(), self.hall)
        if key in self._seen:
            return
        self._seen.add(key)
        source_meal = item["meal"]
        if source_meal.casefold().startswith("breakfast"):
            meal = category = "Breakfast"
        elif source_meal.casefold().startswith("lunch"):
            meal = category = "Lunch"
        elif source_meal.casefold().startswith(("dinner", "late night")):
            meal = category = "Dinner"
        else:
            meal = category = "Sides"
        self.items.append(
            {
                "id": "{}-{}".format(HALLS[self.hall], len(self.items)),
                "name": item["name"],
                "hall": self.hall,
                "meal": meal,
                "category": category,
                "calories": facts["calories"],
                "protein": facts["protein"],
                "carbs": facts["carbs"],
                "fat": facts["fat"],
                "micros": facts["micros"],
                "servingSize": facts["servingSize"],
                "source": "live",
            }
        )


def fetch_hall_menu(hall, menu_date):
    url = "{}/{}/?menuDate={}".format(BASE_URL, HALLS[hall], menu_date)
    request = Request(
        url,
        headers={
            "User-Agent": "MaizeCalLocal/1.0 (personal U-M dining tracker)",
            "Accept": "text/html,application/xhtml+xml",
            "Accept-Language": "en-US,en;q=0.9",
        },
    )
    try:
        with urlopen(request, timeout=20) as response:
            html = response.read().decode("utf-8", errors="replace")
    except HTTPError as error:
        if error.code == 403:
            raise RuntimeError(
                "U-M's website returned HTTP 403 (access blocked). "
                "The menu site may be applying an anti-bot check."
            ) from error
        raise RuntimeError("U-M's website returned HTTP {}.".format(error.code)) from error
    except URLError as error:
        raise RuntimeError("Could not reach dining.umich.edu: {}.".format(error.reason)) from error
    except TimeoutError as error:
        raise RuntimeError("The request to dining.umich.edu timed out. Try Refresh menu again.") from error

    if any(marker in html.lower() for marker in ("cf-chl-", "just a moment", "checking your browser")):
        raise RuntimeError(
            "U-M's website showed a browser security check instead of the menu."
        )

    parser = DiningMenuParser(hall)
    parser.feed(html)
    if not parser.items:
        raise RuntimeError(
            "No complete nutrition facts were found for {} on {}. "
            "The menu may be unavailable for that date or the site may have changed."
            .format(hall, menu_date)
        )
    return parser.items, parser.missing_nutrition


def load_menu(menu_date, requested_hall, force_refresh=False):
    hall_names = list(HALLS) if requested_hall == "all" else [requested_hall]
    key = (menu_date, requested_hall)
    now = time.time()
    if not force_refresh:
        with _cache_lock:
            cached = _cache.get(key)
            if cached and now - cached[0] < CACHE_SECONDS:
                return cached[1]

    all_items = []
    warnings = []
    with ThreadPoolExecutor(max_workers=min(4, len(hall_names))) as executor:
        futures = {executor.submit(fetch_hall_menu, hall, menu_date): hall for hall in hall_names}
        for future in as_completed(futures):
            hall = futures[future]
            try:
                items, missing = future.result()
                all_items.extend(items)
                if missing:
                    warnings.append(
                        "{} item(s) at {} did not include complete nutrition facts."
                        .format(missing, hall)
                    )
            except RuntimeError as error:
                warnings.append("{}: {}".format(hall, error))

    if not all_items:
        detail = " ".join(warnings) or "No menu items were returned."
        raise RuntimeError(detail)

    all_items.sort(key=lambda item: (list(HALLS).index(item["hall"]), item["meal"], item["name"].casefold()))
    result = {
        "date": menu_date,
        "items": all_items,
        "warnings": warnings,
        "source": "https://dining.umich.edu/menus-locations/dining-halls/",
    }
    with _cache_lock:
        _cache[key] = (time.time(), result)
    return result


class LocalAppHandler(BaseHTTPRequestHandler):
    def send_json(self, status, payload):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        parsed = urlsplit(self.path)
        if parsed.path == "/api/menu":
            self.handle_menu(parse_qs(parsed.query))
            return
        if parsed.path in ("/", "/index.html"):
            try:
                body = (ROOT / "index.html").read_bytes()
            except OSError as error:
                self.send_json(500, {"error": "Could not read index.html: {}".format(error)})
                return
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        static_files = {
            "/icon.svg": ("image/svg+xml", "icon.svg"),
            "/icon-180.png": ("image/png", "icon-180.png"),
            "/icon-192.png": ("image/png", "icon-192.png"),
            "/icon-512.png": ("image/png", "icon-512.png"),
            "/manifest.json": ("application/manifest+json", "manifest.json"),
            "/sw.js": ("application/javascript; charset=utf-8", "sw.js"),
        }
        if parsed.path in static_files:
            content_type, filename = static_files[parsed.path]
            try:
                body = (ROOT / filename).read_bytes()
            except OSError as error:
                self.send_json(500, {"error": "Could not read {}: {}".format(filename, error)})
                return
            self.send_response(200)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            if filename == "sw.js":
                self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            self.wfile.write(body)
            return
        self.send_json(404, {"error": "Not found"})

    def handle_menu(self, query):
        menu_date = query.get("date", [date.today().isoformat()])[0]
        hall = query.get("hall", ["all"])[0]
        force_refresh = query.get("refresh", ["0"])[0] == "1"
        try:
            datetime.strptime(menu_date, "%Y-%m-%d")
        except ValueError:
            self.send_json(400, {"error": "Date must use YYYY-MM-DD format."})
            return
        if hall != "all" and hall not in HALLS:
            self.send_json(400, {"error": "Choose a listed U-M dining hall."})
            return
        try:
            self.send_json(200, load_menu(menu_date, hall, force_refresh))
        except RuntimeError as error:
            self.send_json(502, {"error": str(error)})

    def log_message(self, format_string, *args):
        print("{} - {}".format(self.address_string(), format_string % args))


def main():
    address = ("127.0.0.1", 8000)
    server = ThreadingHTTPServer(address, LocalAppHandler)
    print("MaizeCal is running at http://127.0.0.1:8000")
    print("Keep this window open while you use the app. Press Ctrl+C to stop.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping MaizeCal.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
