"""ROM IS COOKING BK — Live Google Sheets Sales Dashboard Server."""

from __future__ import annotations

import concurrent.futures
import csv
import io
import json
import mimetypes
import os
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
DATA_DIR = BASE_DIR / "data"
SNAPSHOT_FILE = DATA_DIR / "snapshot.json"
CONFIG_FILE = DATA_DIR / "config.json"

DEFAULT_SPREADSHEET_ID = "1aZp7qHTBCTy2TsU8uWqaIgw-62MzhlQd5YHU76f6osw"
DEFAULT_GIDS = {
    "TARGET 2026": "0",
    "REKAP SMT DAILY SALES": "1360986116",
    "ARTIKEL": "1191034230",
    "SMT": "1119919167",
}

MONTH_MAP = {
    "january": 1, "januari": 1, "jan": 1,
    "february": 2, "februari": 2, "feb": 2,
    "march": 3, "maret": 3, "mar": 3,
    "april": 4, "apr": 4,
    "may": 5, "mei": 5,
    "june": 6, "juni": 6, "jun": 6,
    "july": 7, "juli": 7, "jul": 7,
    "august": 8, "agustus": 8, "aug": 8, "agu": 8,
    "september": 9, "sep": 9, "sept": 9,
    "october": 10, "oktober": 10, "oct": 10, "okt": 10,
    "november": 11, "nov": 11,
    "december": 12, "desember": 12, "dec": 12, "des": 12,
}

DAY_NAMES_EN = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]

CACHE_LOCK = threading.Lock()
MEMORY_CACHE: dict[str, Any] = {"timestamp": 0.0, "spreadsheet_id": "", "payload": None}
CACHE_TTL_SECONDS = 5.0


def load_config() -> dict[str, Any]:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    if CONFIG_FILE.exists():
        try:
            return json.loads(CONFIG_FILE.read_text(encoding="utf-8"))
        except Exception:
            pass
    return {"spreadsheet_id": DEFAULT_SPREADSHEET_ID}


def save_config(cfg: dict[str, Any]) -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    CONFIG_FILE.write_text(json.dumps(cfg, indent=2), encoding="utf-8")


def extract_spreadsheet_id(value: str) -> str:
    value = (value or "").strip()
    match = re.search(r"/spreadsheets/d/([a-zA-Z0-9_-]+)", value)
    if match:
        return match.group(1)
    if re.fullmatch(r"[a-zA-Z0-9_-]{20,}", value):
        return value
    return DEFAULT_SPREADSHEET_ID


def parse_number(value: Any) -> float:
    if value is None:
        return 0.0
    if isinstance(value, (int, float)):
        return float(value)
    text = str(value).strip()
    if not text or text in {"-", "N/A", "#N/A", "#DIV/0!", "#VALUE!"}:
        return 0.0
    negative = False
    if text.startswith("(") and text.endswith(")"):
        negative = True
        text = text[1:-1]
    text = text.replace("Rp", "").replace("rp", "").replace("%", "").replace(" ", "")
    # Standardize US/Google Sheets comma thousand separator (e.g. 2,998,198 or 12,345.67)
    if "," in text and "." in text:
        if text.rfind(".") > text.rfind(","):
            text = text.replace(",", "")
        else:
            text = text.replace(".", "").replace(",", ".")
    elif "," in text:
        parts = text.split(",")
        if len(parts) > 1 and all(len(p) == 3 for p in parts[1:]):
            text = "".join(parts)
        else:
            text = text.replace(",", ".")
    try:
        num = float(text)
        return -num if negative else num
    except ValueError:
        return 0.0


def parse_date_string(raw: str) -> tuple[str, str]:
    """Return (ISO YYYY-MM-DD, Day name in English) from spreadsheet date strings."""
    text = (raw or "").strip()
    if not text:
        return "", ""

    # Format: "Sunday, 1 November 2026" or "1 November 2026"
    m = re.match(r"^(?:[A-Za-z]+,\s*)?(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})$", text)
    if m:
        day = int(m.group(1))
        month_name = m.group(2).lower()
        year = int(m.group(3))
        month = MONTH_MAP.get(month_name)
        if month:
            dt = datetime(year, month, day)
            return dt.strftime("%Y-%m-%d"), DAY_NAMES_EN[dt.weekday()]

    # Format: DD/MM/YYYY or YYYY-MM-DD
    for fmt in ("%d/%m/%Y", "%Y-%m-%d", "%d-%m-%Y", "%m/%d/%Y"):
        try:
            dt = datetime.strptime(text, fmt)
            return dt.strftime("%Y-%m-%d"), DAY_NAMES_EN[dt.weekday()]
        except ValueError:
            continue

    return "", ""


def categorize_article(article_name: str, dept: str = "") -> str:
    name = (article_name or "").upper()
    if any(k in name for k in ("WALL CLOCK", "CLOCK", "JAM ")):
        return "Wall Clock"
    if any(k in name for k in ("STANDING MIRROR", "WALL MIRROR", "TABLE MIRROR", "MIRROR")):
        return "Mirror"
    if any(k in name for k in ("ARTIFICIAL", "ORCHID", "MONSTERA", "YUCCA", "CACTUS", "BONSAI", "PALM", "OLIVE", "FLOWER", "ROSE", "TULIP", "LEAF", "LEAVES", "GRASS", "PLANT")):
        return "Artificial Plants"
    if any(k in name for k in ("VASE", "PLANTER", "POT ")):
        return "Vase & Planter"
    if "FIGURINE" in name or "STATUE" in name or "SCULPTURE" in name:
        return "Figurine & Decor"
    if any(k in name for k in ("WALL ART", "WALL DECOR", "CANVAS", "PAINTING", "FRAME", "POSTER")):
        return "Wall Art & Canvas"
    if any(k in name for k in ("CANDLE", "LANTERN", "LAMP", "DIFFUSER", "AROMA")):
        return "Lighting & Aroma"
    if any(k in name for k in ("BATTERY", "HOOK", "TAPE", "ACCESSOR")):
        return "Accessories"
    return dept.strip() or "Home Decor Lainnya"


def fetch_sheet_csv(spreadsheet_id: str, sheet_name: str, gid: str | None = None) -> list[list[str]]:
    nonce = int(time.time() * 1000)
    urls: list[str] = []
    if gid is not None and spreadsheet_id == DEFAULT_SPREADSHEET_ID:
        urls.append(
            f"https://docs.google.com/spreadsheets/d/{spreadsheet_id}/export?format=csv&gid={gid}&t={nonce}"
        )
    urls.append(
        f"https://docs.google.com/spreadsheets/d/{spreadsheet_id}/gviz/tq?tqx=out:csv&sheet={urllib.parse.quote(sheet_name)}&t={nonce}"
    )

    last_err: Exception | None = None
    for url in urls:
        try:
            req = urllib.request.Request(
                url,
                headers={
                    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
                    "Cache-Control": "no-cache",
                    "Pragma": "no-cache",
                },
            )
            with urllib.request.urlopen(req, timeout=15) as resp:
                raw_bytes = resp.read()
                text = raw_bytes.decode("utf-8-sig", errors="replace")
                if text.lstrip().startswith("<!DOCTYPE html") or "<html" in text[:300].lower():
                    raise RuntimeError("Spreadsheet membutuhkan akses publik atau login Google.")
                return list(csv.reader(io.StringIO(text)))
        except Exception as exc:
            last_err = exc
    raise RuntimeError(f"Gagal mengambil sheet '{sheet_name}': {last_err}")


def parse_target_sheet(rows: list[list[str]]) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    meta = {"period_label": "NOVEMBER 2026", "monthly_target": 0.0}
    daily_targets: list[dict[str, Any]] = []

    if rows:
        top_tokens = [c.strip() for c in rows[0] if c.strip()]
        month_tok = next((t for t in top_tokens if t.lower() in MONTH_MAP), "")
        year_tok = next((t for t in top_tokens if re.fullmatch(r"20\d{2}", t)), "")
        if month_tok and year_tok:
            meta["period_label"] = f"{month_tok.upper()} {year_tok}"
        for idx, val in enumerate(rows[0]):
            if "TARGET" in val.upper() and idx + 1 < len(rows[0]):
                meta["monthly_target"] = parse_number(rows[0][idx + 1])
            elif re.fullmatch(r"[\d,\.]+", val.strip()) and parse_number(val) > 1000000:
                meta["monthly_target"] = parse_number(val)

    header_idx = -1
    for i, r in enumerate(rows[:10]):
        joined = " ".join(c.upper() for c in r)
        if "DAILY TARGET" in joined and "MTD TARGET" in joined:
            header_idx = i
            break

    start_idx = header_idx + 1 if header_idx >= 0 else 2
    for r in rows[start_idx:]:
        if len(r) < 5:
            continue
        day_num_str = (r[0] or "").strip()
        if not day_num_str.isdigit():
            continue
        day_num = int(day_num_str)
        raw_date = (r[2] or "").strip()
        iso_date, parsed_day = parse_date_string(raw_date)
        day_name = (r[1] or "").strip() or parsed_day
        if not iso_date:
            continue
        daily_targets.append({
            "day_num": day_num,
            "day_name": day_name,
            "date": iso_date,
            "raw_date": raw_date,
            "daily_target": parse_number(r[3] if len(r) > 3 else 0),
            "mtd_target": parse_number(r[4] if len(r) > 4 else 0),
            "sheet_daily_sales": parse_number(r[7] if len(r) > 7 else 0),
            "sheet_mtd_sales": parse_number(r[8] if len(r) > 8 else 0),
        })

    if meta["monthly_target"] <= 0 and daily_targets:
        meta["monthly_target"] = sum(d["daily_target"] for d in daily_targets)
    return meta, daily_targets


def parse_rekap_sheet(rows: list[list[str]]) -> list[dict[str, Any]]:
    roster: list[dict[str, Any]] = []
    if not rows:
        return roster
    header = [c.strip() for c in rows[0]]
    date_cols: list[tuple[int, str]] = []
    for idx, col in enumerate(header):
        iso, _ = parse_date_string(col)
        if iso:
            date_cols.append((idx, iso))

    for r in rows[1:]:
        if not r or not (r[0] or "").strip():
            continue
        name = r[0].strip()
        if name.upper() == "TOTAL":
            continue
        target = parse_number(r[1] if len(r) > 1 else 0)
        mtd = parse_number(r[2] if len(r) > 2 else 0)
        daily_map: dict[str, float] = {}
        for idx, iso in date_cols:
            if idx < len(r):
                val = parse_number(r[idx])
                if val:
                    daily_map[iso] = val
        roster.append({
            "name": name,
            "target": target,
            "sheet_mtd": mtd,
            "daily_map": daily_map,
        })
    return roster


def parse_artikel_sheet(rows: list[list[str]]) -> list[dict[str, Any]]:
    if not rows:
        return []
    header = [c.strip().lower() for c in rows[0]]
    col_idx = {name: i for i, name in enumerate(header) if name}

    i_date = col_idx.get("date", 0)
    i_code = col_idx.get("code", 1)
    i_dept = col_idx.get("dept", 2)
    i_sku = col_idx.get("sku", 3)
    i_article = col_idx.get("article", 4)
    i_qty = col_idx.get("qty", 5)
    i_price = col_idx.get("price", 6)
    i_ppn = col_idx.get("price in. ppn", 7)

    items: list[dict[str, Any]] = []
    for r in rows[1:]:
        if not r:
            continue
        raw_date = (r[i_date] if i_date < len(r) else "").strip()
        if not raw_date:
            continue
        iso_date, day_name = parse_date_string(raw_date)
        if not iso_date:
            continue
        article = (r[i_article] if i_article < len(r) else "").strip()
        dept = (r[i_dept] if i_dept < len(r) else "").strip()
        items.append({
            "date": iso_date,
            "day_name": day_name,
            "raw_date": raw_date,
            "code": (r[i_code] if i_code < len(r) else "").strip(),
            "dept": dept or "Home Decor",
            "category": categorize_article(article, dept),
            "sku": (r[i_sku] if i_sku < len(r) else "").strip(),
            "article": article,
            "qty": int(round(parse_number(r[i_qty] if i_qty < len(r) else 0))),
            "price": parse_number(r[i_price] if i_price < len(r) else 0),
            "price_ppn": parse_number(r[i_ppn] if i_ppn < len(r) else 0),
        })
    return items


def parse_smt_sheet(rows: list[list[str]]) -> list[dict[str, Any]]:
    if not rows:
        return []
    header = [c.strip().lower() for c in rows[0]]
    col_idx = {name: i for i, name in enumerate(header) if name}

    i_date = col_idx.get("date", 0)
    i_id = col_idx.get("id", 1)
    i_name = col_idx.get("name", 2)
    i_code = col_idx.get("code", 3)
    i_price = col_idx.get("price", 4)

    entries: list[dict[str, Any]] = []
    for r in rows[1:]:
        if not r:
            continue
        raw_date = (r[i_date] if i_date < len(r) else "").strip()
        if not raw_date:
            continue
        iso_date, day_name = parse_date_string(raw_date)
        if not iso_date:
            continue
        name = (r[i_name] if i_name < len(r) else "").strip()
        if not name:
            continue
        entries.append({
            "date": iso_date,
            "day_name": day_name,
            "raw_date": raw_date,
            "smt_id": (r[i_id] if i_id < len(r) else "").strip(),
            "name": name,
            "code": (r[i_code] if i_code < len(r) else "").strip(),
            "price": parse_number(r[i_price] if i_price < len(r) else 0),
        })
    return entries


def build_payload(spreadsheet_id: str) -> dict[str, Any]:
    sheet_names = ["TARGET 2026", "REKAP SMT DAILY SALES", "ARTIKEL", "SMT"]
    results: dict[str, list[list[str]]] = {}

    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        futures = {
            pool.submit(fetch_sheet_csv, spreadsheet_id, name, DEFAULT_GIDS.get(name)): name
            for name in sheet_names
        }
        for fut in concurrent.futures.as_completed(futures):
            name = futures[fut]
            results[name] = fut.result()

    meta, daily_targets = parse_target_sheet(results["TARGET 2026"])
    smt_roster = parse_rekap_sheet(results["REKAP SMT DAILY SALES"])
    artikel = parse_artikel_sheet(results["ARTIKEL"])
    smt_entries = parse_smt_sheet(results["SMT"])

    payload = {
        "status": "ok",
        "source": "live",
        "spreadsheet_id": spreadsheet_id,
        "spreadsheet_url": f"https://docs.google.com/spreadsheets/d/{spreadsheet_id}/edit",
        "synced_at": datetime.now().isoformat(timespec="seconds"),
        "meta": {
            **meta,
            "artikel_rows": len(artikel),
            "smt_rows": len(smt_entries),
            "target_days": len(daily_targets),
        },
        "daily_targets": daily_targets,
        "smt_roster": smt_roster,
        "artikel": artikel,
        "smt_entries": smt_entries,
    }
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    SNAPSHOT_FILE.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    return payload


def get_dashboard_data(spreadsheet_id: str, force: bool = False) -> dict[str, Any]:
    now = time.time()
    with CACHE_LOCK:
        if (
            not force
            and MEMORY_CACHE["payload"] is not None
            and MEMORY_CACHE["spreadsheet_id"] == spreadsheet_id
            and (now - MEMORY_CACHE["timestamp"]) < CACHE_TTL_SECONDS
        ):
            return MEMORY_CACHE["payload"]

    try:
        payload = build_payload(spreadsheet_id)
        with CACHE_LOCK:
            MEMORY_CACHE["timestamp"] = time.time()
            MEMORY_CACHE["spreadsheet_id"] = spreadsheet_id
            MEMORY_CACHE["payload"] = payload
        return payload
    except Exception as exc:
        if SNAPSHOT_FILE.exists():
            cached = json.loads(SNAPSHOT_FILE.read_text(encoding="utf-8"))
            cached["source"] = "cache"
            cached["warning"] = str(exc)
            return cached
        raise


class DashboardHandler(BaseHTTPRequestHandler):
    server_version = "RomSalesDashboard/1.0"

    def log_message(self, format: str, *args: Any) -> None:
        pass

    def send_json(self, status: int, body: dict[str, Any]) -> None:
        raw = json.dumps(body, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        if path == "/api/health":
            self.send_json(HTTPStatus.OK, {"ok": True, "time": datetime.now().isoformat()})
            return

        if path == "/api/dashboard":
            qs = urllib.parse.parse_qs(parsed.query)
            cfg = load_config()
            sheet_id = extract_spreadsheet_id(qs.get("spreadsheet_id", [cfg.get("spreadsheet_id", DEFAULT_SPREADSHEET_ID)])[0])
            force = qs.get("force", ["0"])[0] in ("1", "true", "yes")
            try:
                payload = get_dashboard_data(sheet_id, force=force)
                self.send_json(HTTPStatus.OK, payload)
            except Exception as exc:
                self.send_json(HTTPStatus.BAD_GATEWAY, {"status": "error", "message": str(exc)})
            return

        if path == "/api/config":
            self.send_json(HTTPStatus.OK, load_config())
            return

        # Serve static files
        rel_path = "index.html" if path in ("/", "") else path.lstrip("/")
        target = (STATIC_DIR / rel_path).resolve()
        if not str(target).startswith(str(STATIC_DIR.resolve())) or not target.is_file():
            self.send_error(HTTPStatus.NOT_FOUND, "Not Found")
            return

        ctype, _ = mimetypes.guess_type(str(target))
        data = target.read_bytes()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", f"{ctype or 'application/octet-stream'}; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path != "/api/config":
            self.send_error(HTTPStatus.NOT_FOUND, "Not Found")
            return
        length = int(self.headers.get("Content-Length", "0") or 0)
        raw = self.rfile.read(length) if length > 0 else b"{}"
        try:
            body = json.loads(raw.decode("utf-8"))
        except json.JSONDecodeError:
            self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid JSON"})
            return
        sheet_id = extract_spreadsheet_id(str(body.get("spreadsheet_url_or_id", DEFAULT_SPREADSHEET_ID)))
        cfg = {"spreadsheet_id": sheet_id}
        save_config(cfg)
        try:
            payload = get_dashboard_data(sheet_id, force=True)
            self.send_json(HTTPStatus.OK, {"ok": True, "config": cfg, "meta": payload["meta"]})
        except Exception as exc:
            self.send_json(HTTPStatus.BAD_GATEWAY, {"ok": False, "error": str(exc)})


def main() -> None:
    port = int(os.environ.get("PORT", "8765"))
    host = os.environ.get("HOST", "127.0.0.1")
    server = ThreadingHTTPServer((host, port), DashboardHandler)
    print(f"ROM IS COOKING BK Dashboard running at http://{host}:{port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down...")
        server.server_close()


if __name__ == "__main__":
    main()
