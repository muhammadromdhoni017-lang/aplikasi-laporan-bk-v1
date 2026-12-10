(() => {
  "use strict";

  const DEFAULT_SPREADSHEET_ID = "1aZp7qHTBCTy2TsU8uWqaIgw-62MzhlQd5YHU76f6osw";
  const DEFAULT_GIDS = {
    "TARGET 2026": "0",
    "REKAP SMT DAILY SALES": "1360986116",
    "ARTIKEL": "1191034230",
    "SMT": "1119919167",
  };

  const MONTH_MAP = {
    january: 1, januari: 1, jan: 1,
    february: 2, februari: 2, feb: 2,
    march: 3, maret: 3, mar: 3,
    april: 4, apr: 4,
    may: 5, mei: 5,
    june: 6, juni: 6, jun: 6,
    july: 7, juli: 7, jul: 7,
    august: 8, agustus: 8, aug: 8, agu: 8,
    september: 9, sep: 9, sept: 9,
    october: 10, oktober: 10, oct: 10, okt: 10,
    november: 11, nov: 11,
    december: 12, desember: 12, dec: 12, des: 12,
  };

  const DAY_NAMES_EN = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

  const PALETTE = [
    "#4f46e5", "#0ea5e9", "#10b981", "#f59e0b",
    "#ec4899", "#8b5cf6", "#14b8a6", "#f97316", "#64748b"
  ];

  const DAY_ORDER = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
  const DAY_ID_MAP = {
    Monday: "Senin", Tuesday: "Selasa", Wednesday: "Rabu",
    Thursday: "Kamis", Friday: "Jumat", Saturday: "Sabtu", Sunday: "Minggu"
  };

  const state = {
    raw: null,
    prevCounts: null,
    filters: {
      dateStart: "",
      dateEnd: "",
      preset: "all",
      category: "ALL",
      smt: "ALL",
      priceMode: "excl",
    },
    smtScope: "core",
    explorerTab: "top-sku",
    explorerSearch: "",
    skuSort: "sales",
    page: 1,
    pageSize: 25,
    autoRefreshSec: 60,
    countdown: 60,
    timerId: null,
    charts: {
      daily: null,
      mtd: null,
      dow: null,
      category: null,
      drawer: null,
    },
  };

  const $ = (id) => document.getElementById(id);

  // --- GOOGLE SHEETS PARSER ENGINE (PORTED FROM SERVER.PY) ---

  function extractSpreadsheetId(value) {
    const val = String(value || "").trim();
    const match = val.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/);
    if (match) return match[1];
    if (/^[a-zA-Z0-9_-]{20,}$/.test(val)) return val;
    return DEFAULT_SPREADSHEET_ID;
  }

  function getSavedSpreadsheetId() {
    try {
      const saved = localStorage.getItem("rom_spreadsheet_id");
      if (saved) return extractSpreadsheetId(saved);
    } catch (_) {}
    return DEFAULT_SPREADSHEET_ID;
  }

  function parseNumber(value) {
    if (value === null || value === undefined) return 0;
    if (typeof value === "number") return Number.isFinite(value) ? value : 0;
    let text = String(value).trim();
    if (!text || ["-", "N/A", "#N/A", "#DIV/0!", "#VALUE!"].includes(text)) return 0;
    let negative = false;
    if (text.startsWith("(") && text.endsWith(")")) {
      negative = true;
      text = text.slice(1, -1);
    }
    text = text.replace(/Rp/gi, "").replace(/%/g, "").replace(/\s+/g, "");
    if (text.includes(",") && text.includes(".")) {
      if (text.lastIndexOf(".") > text.lastIndexOf(",")) {
        text = text.replace(/,/g, "");
      } else {
        text = text.replace(/\./g, "").replace(/,/g, ".");
      }
    } else if (text.includes(",")) {
      const parts = text.split(",");
      if (parts.length > 1 && parts.slice(1).every((p) => p.length === 3)) {
        text = parts.join("");
      } else {
        text = text.replace(/,/g, ".");
      }
    }
    const num = parseFloat(text);
    if (Number.isNaN(num)) return 0;
    return negative ? -num : num;
  }

  function getEnglishDayName(year, month, day) {
    const dt = new Date(Date.UTC(year, month - 1, day));
    if (Number.isNaN(dt.getTime())) return "";
    const jsDay = dt.getUTCDay(); // 0=Sun..6=Sat
    return DAY_NAMES_EN[(jsDay + 6) % 7];
  }

  function parseDateString(raw) {
    const text = String(raw || "").trim();
    if (!text) return ["", ""];

    // Format: "Sunday, 1 November 2026" or "1 November 2026"
    const m = text.match(/^(?:[A-Za-z]+,\s*)?(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})$/);
    if (m) {
      const day = parseInt(m[1], 10);
      const month = MONTH_MAP[m[2].toLowerCase()];
      const year = parseInt(m[3], 10);
      if (month) {
        const iso = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
        return [iso, getEnglishDayName(year, month, day)];
      }
    }

    // Format: YYYY-MM-DD
    const ymd = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (ymd) {
      const y = parseInt(ymd[1], 10), mo = parseInt(ymd[2], 10), d = parseInt(ymd[3], 10);
      return [`${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`, getEnglishDayName(y, mo, d)];
    }

    // Format: DD/MM/YYYY or DD-MM-YYYY
    const dmy = text.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
    if (dmy) {
      const a = parseInt(dmy[1], 10), b = parseInt(dmy[2], 10), y = parseInt(dmy[3], 10);
      const day = a <= 12 && b > 12 ? b : a;
      const month = a <= 12 && b > 12 ? a : b;
      if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
        return [`${y}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`, getEnglishDayName(y, month, day)];
      }
    }

    return ["", ""];
  }

  function categorizeArticle(articleName, dept = "") {
    const name = String(articleName || "").toUpperCase();
    if (["WALL CLOCK", "CLOCK", "JAM "].some((k) => name.includes(k))) return "Wall Clock";
    if (["STANDING MIRROR", "WALL MIRROR", "TABLE MIRROR", "MIRROR"].some((k) => name.includes(k))) return "Mirror";
    if (["ARTIFICIAL", "ORCHID", "MONSTERA", "YUCCA", "CACTUS", "BONSAI", "PALM", "OLIVE", "FLOWER", "ROSE", "TULIP", "LEAF", "LEAVES", "GRASS", "PLANT"].some((k) => name.includes(k))) return "Artificial Plants";
    if (["VASE", "PLANTER", "POT "].some((k) => name.includes(k))) return "Vase & Planter";
    if (name.includes("FIGURINE") || name.includes("STATUE") || name.includes("SCULPTURE")) return "Figurine & Decor";
    if (["WALL ART", "WALL DECOR", "CANVAS", "PAINTING", "FRAME", "POSTER"].some((k) => name.includes(k))) return "Wall Art & Canvas";
    if (["CANDLE", "LANTERN", "LAMP", "DIFFUSER", "AROMA"].some((k) => name.includes(k))) return "Lighting & Aroma";
    if (["BATTERY", "HOOK", "TAPE", "ACCESSOR"].some((k) => name.includes(k))) return "Accessories";
    return String(dept || "").trim() || "Home Decor Lainnya";
  }

  function parseCsvText(text) {
    const rows = [];
    let row = [];
    let field = "";
    let inQuotes = false;
    const clean = text.replace(/^\uFEFF/, "");

    for (let i = 0; i < clean.length; i++) {
      const ch = clean[i];
      const next = clean[i + 1];
      if (inQuotes) {
        if (ch === '"' && next === '"') {
          field += '"';
          i++;
        } else if (ch === '"') {
          inQuotes = false;
        } else {
          field += ch;
        }
      } else {
        if (ch === '"') {
          inQuotes = true;
        } else if (ch === ",") {
          row.push(field);
          field = "";
        } else if (ch === "\r" && next === "\n") {
          row.push(field);
          rows.push(row);
          row = [];
          field = "";
          i++;
        } else if (ch === "\n" || ch === "\r") {
          row.push(field);
          rows.push(row);
          row = [];
          field = "";
        } else {
          field += ch;
        }
      }
    }
    if (field.length > 0 || row.length > 0) {
      row.push(field);
      rows.push(row);
    }
    return rows;
  }

  async function fetchSheetCsv(spreadsheetId, sheetName, gid = null) {
    const nonce = Date.now();
    const urls = [];
    if (gid !== null && spreadsheetId === DEFAULT_SPREADSHEET_ID) {
      urls.push(`https://docs.google.com/spreadsheets/d/${spreadsheetId}/export?format=csv&gid=${gid}&t=${nonce}`);
    }
    urls.push(`https://docs.google.com/spreadsheets/d/${spreadsheetId}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(sheetName)}&t=${nonce}`);

    let lastErr = null;
    for (const url of urls) {
      try {
        const resp = await fetch(url, { cache: "no-store" });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const text = await resp.text();
        if (text.trimStart().startsWith("<!DOCTYPE html") || text.slice(0, 300).toLowerCase().includes("<html")) {
          throw new Error("Spreadsheet membutuhkan akses publik (Anyone with the link).");
        }
        return parseCsvText(text);
      } catch (err) {
        lastErr = err;
      }
    }
    throw new Error(`Gagal mengambil sheet '${sheetName}': ${lastErr?.message || lastErr}`);
  }

  function parseTargetSheet(rows) {
    const meta = { period_label: "LIVE DATA", monthly_target: 0 };
    const daily_targets = [];

    if (rows.length > 0) {
      const topTokens = rows[0].map((c) => String(c || "").trim()).filter(Boolean);
      const monthTok = topTokens.find((t) => MONTH_MAP[t.toLowerCase()]) || "";
      const yearTok = topTokens.find((t) => /^20\d{2}$/.test(t)) || "";
      if (monthTok && yearTok) {
        meta.period_label = `${monthTok.toUpperCase()} ${yearTok}`;
      }
      rows[0].forEach((val, idx) => {
        const s = String(val || "");
        if (s.toUpperCase().includes("TARGET") && idx + 1 < rows[0].length) {
          meta.monthly_target = parseNumber(rows[0][idx + 1]);
        } else if (/^[\d,\.]+$/.test(s.trim()) && parseNumber(s) > 1000000) {
          meta.monthly_target = parseNumber(s);
        }
      });
    }

    let headerIdx = -1;
    for (let i = 0; i < Math.min(10, rows.length); i++) {
      const joined = rows[i].map((c) => String(c || "").toUpperCase()).join(" ");
      if (joined.includes("DAILY TARGET") && joined.includes("MTD TARGET")) {
        headerIdx = i;
        break;
      }
    }

    const startIdx = headerIdx >= 0 ? headerIdx + 1 : 2;
    for (let i = startIdx; i < rows.length; i++) {
      const r = rows[i];
      if (!r || r.length < 5) continue;
      const dayNumStr = String(r[0] || "").trim();
      if (!/^\d+$/.test(dayNumStr)) continue;
      const dayNum = parseInt(dayNumStr, 10);
      const rawDate = String(r[2] || "").trim();
      const [isoDate, parsedDay] = parseDateString(rawDate);
      const dayName = String(r[1] || "").trim() || parsedDay;
      if (!isoDate) continue;

      daily_targets.push({
        day_num: dayNum,
        day_name: dayName,
        date: isoDate,
        raw_date: rawDate,
        daily_target: parseNumber(r[3]),
        mtd_target: parseNumber(r[4]),
        sheet_daily_sales: parseNumber(r[7]),
        sheet_mtd_sales: parseNumber(r[8]),
      });
    }

    if (meta.monthly_target <= 0 && daily_targets.length > 0) {
      meta.monthly_target = daily_targets.reduce((s, d) => s + d.daily_target, 0);
    }
    return [meta, daily_targets];
  }

  function parseRekapSheet(rows) {
    const roster = [];
    if (!rows.length) return roster;
    const header = rows[0].map((c) => String(c || "").trim());
    const dateCols = [];
    header.forEach((col, idx) => {
      const [iso] = parseDateString(col);
      if (iso) dateCols.push([idx, iso]);
    });

    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      if (!r || !String(r[0] || "").trim()) continue;
      const name = String(r[0]).trim();
      if (name.toUpperCase() === "TOTAL") continue;
      const target = parseNumber(r[1]);
      const mtd = parseNumber(r[2]);
      const dailyMap = {};
      for (const [idx, iso] of dateCols) {
        if (idx < r.length) {
          const val = parseNumber(r[idx]);
          if (val) dailyMap[iso] = val;
        }
      }
      roster.push({ name, target, sheet_mtd: mtd, daily_map: dailyMap });
    }
    return roster;
  }

  function parseArtikelSheet(rows) {
    if (!rows.length) return [];
    const header = rows[0].map((c) => String(c || "").trim().toLowerCase());
    const colIdx = {};
    header.forEach((name, i) => { if (name) colIdx[name] = i; });

    const iDate = colIdx["date"] ?? 0;
    const iCode = colIdx["code"] ?? 1;
    const iDept = colIdx["dept"] ?? 2;
    const iSku = colIdx["sku"] ?? 3;
    const iArticle = colIdx["article"] ?? 4;
    const iQty = colIdx["qty"] ?? 5;
    const iPrice = colIdx["price"] ?? 6;
    const iPpn = colIdx["price in. ppn"] ?? 7;

    const items = [];
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      if (!r) continue;
      const rawDate = String(r[iDate] || "").trim();
      if (!rawDate) continue;
      const [isoDate, dayName] = parseDateString(rawDate);
      if (!isoDate) continue;
      const article = String(r[iArticle] || "").trim();
      const dept = String(r[iDept] || "").trim();
      items.push({
        date: isoDate,
        day_name: dayName,
        raw_date: rawDate,
        code: String(r[iCode] || "").trim(),
        dept: dept || "Home Decor",
        category: categorizeArticle(article, dept),
        sku: String(r[iSku] || "").trim(),
        article,
        qty: Math.round(parseNumber(r[iQty])),
        price: parseNumber(r[iPrice]),
        price_ppn: parseNumber(r[iPpn]),
      });
    }
    return items;
  }

  function parseSmtSheet(rows) {
    if (!rows.length) return [];
    const header = rows[0].map((c) => String(c || "").trim().toLowerCase());
    const colIdx = {};
    header.forEach((name, i) => { if (name) colIdx[name] = i; });

    const iDate = colIdx["date"] ?? 0;
    const iId = colIdx["id"] ?? 1;
    const iName = colIdx["name"] ?? 2;
    const iCode = colIdx["code"] ?? 3;
    const iPrice = colIdx["price"] ?? 4;

    const entries = [];
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      if (!r) continue;
      const rawDate = String(r[iDate] || "").trim();
      if (!rawDate) continue;
      const [isoDate, dayName] = parseDateString(rawDate);
      if (!isoDate) continue;
      const name = String(r[iName] || "").trim();
      if (!name) continue;
      entries.push({
        date: isoDate,
        day_name: dayName,
        raw_date: rawDate,
        smt_id: String(r[iId] || "").trim(),
        name,
        code: String(r[iCode] || "").trim(),
        price: parseNumber(r[iPrice]),
      });
    }
    return entries;
  }

  async function buildLivePayload(spreadsheetId) {
    const sheetNames = ["TARGET 2026", "REKAP SMT DAILY SALES", "ARTIKEL", "SMT"];
    const fetched = await Promise.all(
      sheetNames.map((name) => fetchSheetCsv(spreadsheetId, name, DEFAULT_GIDS[name] ?? null))
    );
    const [targetRows, rekapRows, artikelRows, smtRows] = fetched;
    const [meta, daily_targets] = parseTargetSheet(targetRows);
    const smt_roster = parseRekapSheet(rekapRows);
    const artikel = parseArtikelSheet(artikelRows);
    const smt_entries = parseSmtSheet(smtRows);

    return {
      status: "ok",
      source: "live",
      spreadsheet_id: spreadsheetId,
      spreadsheet_url: `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`,
      synced_at: new Date().toISOString(),
      meta: {
        ...meta,
        artikel_rows: artikel.length,
        smt_rows: smt_entries.length,
        target_days: daily_targets.length,
      },
      daily_targets,
      smt_roster,
      artikel,
      smt_entries,
    };
  }

  // --- UI FORMATTING & RENDERING ---

  function fmtRp(val, compact = false) {
    const n = Math.round(Number(val) || 0);
    const abs = Math.abs(n);
    const sign = n < 0 ? "-" : "";
    if (compact) {
      if (abs >= 1e9) return `${sign}Rp${(abs / 1e9).toFixed(2)}M`;
      if (abs >= 1e6) return `${sign}Rp${(abs / 1e6).toFixed(1)}Jt`;
      if (abs >= 1e3) return `${sign}Rp${(abs / 1e3).toFixed(0)}Rb`;
    }
    return `${sign}Rp${abs.toLocaleString("id-ID")}`;
  }

  function fmtNum(val) {
    return Math.round(Number(val) || 0).toLocaleString("id-ID");
  }

  function fmtPct(val) {
    return `${(Number(val) || 0).toFixed(1)}%`;
  }

  function fmtDateShort(iso) {
    if (!iso) return "–";
    const [y, m, d] = iso.split("-");
    const months = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
    return `${Number(d)} ${months[Number(m) - 1] || m}`;
  }

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function showToast(msg, duration = 4000) {
    const container = $("toast-container");
    if (!container) return;
    const el = document.createElement("div");
    el.className = "toast";
    el.textContent = msg;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = "0";
      setTimeout(() => el.remove(), 250);
    }, duration);
  }

  function getArticlePrice(item) {
    return state.filters.priceMode === "incl" ? (item.price_ppn || item.price) : item.price;
  }

  async function fetchDashboard(force = false) {
    const btn = $("btn-sync-now");
    const icon = btn?.querySelector("svg");
    if (btn) btn.disabled = true;
    if (icon) icon.classList.add("spin");

    const sheetId = getSavedSpreadsheetId();

    try {
      let data;
      try {
        data = await buildLivePayload(sheetId);
      } catch (liveErr) {
        // Fallback ke snapshot.json jika Google Sheets gagal diakses
        const snapRes = await fetch(`./snapshot.json?t=${Date.now()}`, { cache: "no-store" });
        if (!snapRes.ok) throw liveErr;
        data = await snapRes.json();
        data.source = "cache";
        data.warning = liveErr.message;
      }

      const newCounts = {
        artikel: data.artikel.length,
        smt: data.smt_entries.length,
        sales: data.artikel.reduce((s, x) => s + x.price, 0),
      };

      if (state.prevCounts) {
        const diffArt = newCounts.artikel - state.prevCounts.artikel;
        const diffSmt = newCounts.smt - state.prevCounts.smt;
        const diffSales = newCounts.sales - state.prevCounts.sales;
        if (diffArt !== 0 || diffSmt !== 0 || Math.abs(diffSales) > 100) {
          showToast(
            `Data terbaru terdeteksi! (${diffArt >= 0 ? "+" : ""}${diffArt} baris artikel, ${diffSmt >= 0 ? "+" : ""}${diffSmt} entri SMT)`
          );
        } else if (force) {
          showToast("Sinkronisasi selesai — data sudah paling mutakhir.");
        }
      }
      state.prevCounts = newCounts;
      state.raw = data;

      initDynamicOptions();
      updateSyncHeader();
      renderAll();
    } catch (err) {
      showToast(`Gagal sinkronisasi: ${err.message}`, 5500);
    } finally {
      if (btn) btn.disabled = false;
      if (icon) icon.classList.remove("spin");
      resetCountdown();
    }
  }

  function updateSyncHeader() {
    const d = state.raw;
    if (!d) return;
    $("period-badge").textContent = d.meta?.period_label || "LIVE";
    $("btn-open-sheet").href = d.spreadsheet_url || "#";

    const pill = $("sync-status-pill");
    const isLive = d.source === "live";
    pill.className = `sync-pill ${isLive ? "status-live" : "status-cache"}`;
    $("sync-status-text").textContent = isLive ? "LIVE" : "CACHE";

    const dt = d.synced_at ? new Date(d.synced_at) : new Date();
    $("last-sync-time").textContent = dt.toLocaleTimeString("id-ID", {
      hour: "2-digit", minute: "2-digit", second: "2-digit"
    });

    const warn = $("warning-banner");
    if (!isLive && d.warning) {
      warn.textContent = `Mode Cache Offline: ${d.warning}. Menampilkan snapshot terakhir (${d.synced_at}).`;
      warn.classList.remove("hidden");
    } else {
      warn.classList.add("hidden");
    }
  }

  function initDynamicOptions() {
    const d = state.raw;
    if (!d) return;

    const dates = d.daily_targets.map((x) => x.date).filter(Boolean).sort();
    const minDate = dates[0] || "";
    const maxDate = dates[dates.length - 1] || "";

    const startInput = $("filter-date-start");
    const endInput = $("filter-date-end");
    startInput.min = minDate;
    startInput.max = maxDate;
    endInput.min = minDate;
    endInput.max = maxDate;

    if (!state.filters.dateStart) state.filters.dateStart = minDate;
    if (!state.filters.dateEnd) state.filters.dateEnd = maxDate;
    startInput.value = state.filters.dateStart;
    endInput.value = state.filters.dateEnd;

    const catSelect = $("filter-category");
    const prevCat = state.filters.category;
    const cats = Array.from(new Set(d.artikel.map((x) => x.category))).sort();
    catSelect.innerHTML = `<option value="ALL">Semua Kategori (${cats.length})</option>` +
      cats.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join("");
    catSelect.value = cats.includes(prevCat) ? prevCat : "ALL";
    state.filters.category = catSelect.value;

    const smtSelect = $("filter-smt");
    const prevSmt = state.filters.smt;
    const names = Array.from(new Set([
      ...d.smt_roster.map((r) => r.name),
      ...d.smt_entries.map((e) => e.name),
    ])).sort();
    smtSelect.innerHTML = `<option value="ALL">Semua SMT (${names.length})</option>` +
      names.map((n) => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`).join("");
    smtSelect.value = names.includes(prevSmt) ? prevSmt : "ALL";
    state.filters.smt = smtSelect.value;
  }

  function getActiveDateSet() {
    const d = state.raw;
    if (!d) return new Set();
    const { dateStart, dateEnd, preset } = state.filters;

    const salesDates = Array.from(new Set([
      ...d.artikel.map((x) => x.date),
      ...d.smt_entries.map((x) => x.date),
    ])).sort();
    const lastActiveDate = salesDates[salesDates.length - 1] || dateEnd;

    let candidates = d.daily_targets.map((x) => x.date);
    if (!candidates.length) candidates = salesDates;

    return new Set(candidates.filter((iso) => {
      if (dateStart && iso < dateStart) return false;
      if (dateEnd && iso > dateEnd) return false;
      const targetObj = d.daily_targets.find((t) => t.date === iso);
      const dayName = targetObj?.day_name || "";
      if (preset === "active") return salesDates.includes(iso);
      if (preset === "weekday") return !["Saturday", "Sunday"].includes(dayName);
      if (preset === "weekend") return ["Saturday", "Sunday"].includes(dayName);
      if (preset === "last7") {
        const idx = salesDates.indexOf(lastActiveDate);
        const start7 = salesDates[Math.max(0, idx - 6)] || "";
        return iso >= start7 && iso <= lastActiveDate;
      }
      if (preset === "last14") {
        const idx = salesDates.indexOf(lastActiveDate);
        const start14 = salesDates[Math.max(0, idx - 13)] || "";
        return iso >= start14 && iso <= lastActiveDate;
      }
      return true;
    }));
  }

  function computeAnalytics() {
    const d = state.raw;
    const activeDates = getActiveDateSet();
    const { category, smt } = state.filters;

    const filteredArtikel = d.artikel.filter((item) => {
      if (!activeDates.has(item.date)) return false;
      if (category !== "ALL" && item.category !== category) return false;
      return true;
    });

    const filteredSmt = d.smt_entries.filter((entry) => {
      if (!activeDates.has(entry.date)) return false;
      if (smt !== "ALL" && entry.name !== smt) return false;
      return true;
    });

    const filteredTargets = d.daily_targets.filter((t) => activeDates.has(t.date));

    const dailyArtMap = new Map();
    const dailyQtyMap = new Map();
    for (const item of filteredArtikel) {
      dailyArtMap.set(item.date, (dailyArtMap.get(item.date) || 0) + getArticlePrice(item));
      dailyQtyMap.set(item.date, (dailyQtyMap.get(item.date) || 0) + item.qty);
    }

    const dailySmtMap = new Map();
    for (const entry of filteredSmt) {
      dailySmtMap.set(entry.date, (dailySmtMap.get(entry.date) || 0) + entry.price);
    }

    const useSmtForTotal = smt !== "ALL" && category === "ALL";
    const dailySeries = filteredTargets.map((t) => {
      const artVal = dailyArtMap.get(t.date) || 0;
      const smtVal = dailySmtMap.get(t.date) || 0;
      const sales = useSmtForTotal ? smtVal : artVal;
      return {
        ...t,
        sales,
        artSales: artVal,
        smtSales: smtVal,
        qty: dailyQtyMap.get(t.date) || 0,
      };
    });

    let cumSales = 0;
    let cumTarget = 0;
    const activeSalesDays = dailySeries.filter((x) => x.sales > 0);
    const lastActiveIdx = dailySeries.reduce((acc, x, idx) => (x.sales > 0 ? idx : acc), -1);
    const avgActiveDaily = activeSalesDays.length
      ? activeSalesDays.reduce((s, x) => s + x.sales, 0) / activeSalesDays.length
      : 0;

    let projRunning = 0;
    for (let i = 0; i < dailySeries.length; i++) {
      cumSales += dailySeries[i].sales;
      cumTarget += dailySeries[i].daily_target;
      dailySeries[i].cumSales = cumSales;
      dailySeries[i].cumTarget = cumTarget;
      if (i <= lastActiveIdx) {
        projRunning = cumSales;
        dailySeries[i].cumProjection = i === lastActiveIdx ? cumSales : null;
      } else {
        projRunning += avgActiveDaily;
        dailySeries[i].cumProjection = projRunning;
      }
    }

    const totalSales = dailySeries.reduce((s, x) => s + x.sales, 0);
    const periodTarget = smt !== "ALL"
      ? (d.smt_roster.find((r) => r.name === smt)?.target || 0)
      : dailySeries.reduce((s, x) => s + x.daily_target, 0);

    const achPct = periodTarget > 0 ? (totalSales / periodTarget) * 100 : 0;
    const gap = totalSales - periodTarget;
    const remainingDays = Math.max(0, dailySeries.length - (lastActiveIdx + 1));
    const requiredDaily = remainingDays > 0 && gap < 0 ? Math.abs(gap) / remainingDays : 0;
    const projectedEndTotal = cumSales + avgActiveDaily * remainingDays;
    const projectedPct = periodTarget > 0 ? (projectedEndTotal / periodTarget) * 100 : 0;

    const hitTargetDays = activeSalesDays.filter((x) => x.daily_target > 0 && x.sales >= x.daily_target).length;
    const bestDay = activeSalesDays.reduce((best, cur) => (!best || cur.sales > best.sales ? cur : best), null);

    const totalQty = filteredArtikel.reduce((s, x) => s + x.qty, 0);
    const totalArtSales = filteredArtikel.reduce((s, x) => s + getArticlePrice(x), 0);
    const skuMap = new Map();
    const catMap = new Map();

    for (const item of filteredArtikel) {
      const val = getArticlePrice(item);
      const key = item.sku || item.article;
      if (!skuMap.has(key)) {
        skuMap.set(key, {
          sku: item.sku,
          article: item.article,
          category: item.category,
          qty: 0,
          sales: 0,
          dates: new Set(),
        });
      }
      const sObj = skuMap.get(key);
      sObj.qty += item.qty;
      sObj.sales += val;
      sObj.dates.add(item.date);

      if (!catMap.has(item.category)) {
        catMap.set(item.category, { category: item.category, sales: 0, qty: 0, tx: 0 });
      }
      const cObj = catMap.get(item.category);
      cObj.sales += val;
      cObj.qty += item.qty;
      cObj.tx += 1;
    }

    const skuRanking = Array.from(skuMap.values()).map((s) => ({
      ...s,
      daysCount: s.dates.size,
      avgPrice: s.qty > 0 ? s.sales / s.qty : 0,
      sharePct: totalArtSales > 0 ? (s.sales / totalArtSales) * 100 : 0,
    }));

    const categories = Array.from(catMap.values())
      .map((c) => ({ ...c, sharePct: totalArtSales > 0 ? (c.sales / totalArtSales) * 100 : 0 }))
      .sort((a, b) => b.sales - a.sales);

    const dowStats = DAY_ORDER.map((dayName) => {
      const matching = dailySeries.filter((x) => x.day_name === dayName && x.sales > 0);
      const total = matching.reduce((s, x) => s + x.sales, 0);
      return {
        dayName,
        label: DAY_ID_MAP[dayName] || dayName,
        total,
        avg: matching.length ? total / matching.length : 0,
        count: matching.length,
      };
    });

    const coreTargetMap = new Map(d.smt_roster.map((r) => [r.name, r.target]));
    const smtAgg = new Map();

    for (const r of d.smt_roster) {
      smtAgg.set(r.name, {
        name: r.name,
        smtId: "",
        isCore: true,
        target: r.target,
        sales: 0,
        daily: new Map(),
      });
    }

    for (const entry of d.smt_entries) {
      if (!activeDates.has(entry.date)) continue;
      if (!smtAgg.has(entry.name)) {
        smtAgg.set(entry.name, {
          name: entry.name,
          smtId: entry.smt_id,
          isCore: false,
          target: 0,
          sales: 0,
          daily: new Map(),
        });
      }
      const obj = smtAgg.get(entry.name);
      if (entry.smt_id && !obj.smtId) obj.smtId = entry.smt_id;
      obj.sales += entry.price;
      obj.daily.set(entry.date, (obj.daily.get(entry.date) || 0) + entry.price);
    }

    const smtAllList = Array.from(smtAgg.values()).map((s) => {
      const activeDays = Array.from(s.daily.values()).filter((v) => v > 0).length;
      return {
        ...s,
        activeDays,
        avgActive: activeDays > 0 ? s.sales / activeDays : 0,
        achPct: s.target > 0 ? (s.sales / s.target) * 100 : null,
        gap: s.target > 0 ? s.sales - s.target : null,
      };
    }).sort((a, b) => b.sales - a.sales);

    const smtCoreList = smtAllList.filter((s) => s.isCore);
    const smtCoreTotal = smtCoreList.reduce((s, x) => s + x.sales, 0);
    const smtNonTargetTotal = smtAllList.filter((s) => !s.isCore).reduce((s, x) => s + x.sales, 0);
    const smtGrandTotal = smtCoreTotal + smtNonTargetTotal;
    const smtHitCount = smtCoreList.filter((s) => (s.achPct || 0) >= 100).length;

    return {
      activeDates,
      dailySeries,
      activeSalesDays,
      filteredArtikel,
      filteredSmt,
      totalSales,
      periodTarget,
      achPct,
      gap,
      remainingDays,
      requiredDaily,
      avgActiveDaily,
      projectedEndTotal,
      projectedPct,
      hitTargetDays,
      bestDay,
      totalQty,
      totalArtSales,
      skuRanking,
      categories,
      dowStats,
      smtAllList,
      smtCoreList,
      smtCoreTotal,
      smtNonTargetTotal,
      smtGrandTotal,
      smtHitCount,
      coreTargetCount: coreTargetMap.size,
      useSmtForTotal,
    };
  }

  function renderAll() {
    if (!state.raw) return;
    const a = computeAnalytics();
    renderFilterBadge();
    renderKpis(a);
    renderDailyChart(a);
    renderMtdChart(a);
    renderDowChart(a);
    renderCategoryChart(a);
    renderAuditInsights(a);
    renderSmtLeaderboard(a);
    renderSmtHeatmap(a);
    renderExplorer(a);
  }

  function renderFilterBadge() {
    const f = state.filters;
    const d = state.raw;
    const dates = d.daily_targets.map((x) => x.date).sort();
    const isDefault =
      f.preset === "all" &&
      f.dateStart === (dates[0] || "") &&
      f.dateEnd === (dates[dates.length - 1] || "") &&
      f.category === "ALL" &&
      f.smt === "ALL";
    $("btn-reset-filters").classList.toggle("hidden", isDefault);
  }

  function renderKpis(a) {
    $("kpi-total-sales").textContent = fmtRp(a.totalSales);
    $("kpi-target-val").textContent = fmtRp(a.periodTarget);
    $("kpi-sales-badge").textContent = state.filters.priceMode === "incl" ? "Incl. PPN" : "Excl. PPN";
    $("kpi-sales-meta").textContent = `${a.activeSalesDays.length} hari aktif`;

    $("kpi-ach-pct").textContent = fmtPct(a.achPct);
    $("kpi-ach-bar").style.width = `${Math.min(100, Math.max(0, a.achPct))}%`;
    $("kpi-projection").textContent = fmtRp(a.projectedEndTotal, true);
    $("kpi-projection-pct").textContent = `Est. ${fmtPct(a.projectedPct)}`;

    const paceBadge = $("kpi-pace-badge");
    if (a.projectedPct >= 100) {
      paceBadge.textContent = "On Track";
      paceBadge.className = "badge badge-emerald";
    } else if (a.projectedPct >= 80) {
      paceBadge.textContent = "Kejar Target";
      paceBadge.className = "badge badge-amber";
    } else {
      paceBadge.textContent = "Behind Pace";
      paceBadge.className = "badge badge-rose";
    }

    $("kpi-gap-val").textContent = a.gap < 0 ? `(${fmtRp(Math.abs(a.gap))})` : `+${fmtRp(a.gap)}`;
    $("kpi-gap-val").style.color = a.gap >= 0 ? "var(--emerald)" : "";
    $("kpi-required-daily").textContent = a.requiredDaily > 0 ? fmtRp(a.requiredDaily, true) : "Target Tercapai";
    $("kpi-remaining-days").textContent = `${a.remainingDays} hari tersisa`;

    $("kpi-avg-daily").textContent = fmtRp(a.avgActiveDaily);
    $("kpi-hit-days-badge").textContent = `${a.hitTargetDays}/${a.activeSalesDays.length} Hit`;
    $("kpi-best-day").textContent = a.bestDay ? fmtRp(a.bestDay.sales, true) : "Rp0";
    $("kpi-best-day-date").textContent = a.bestDay ? fmtDateShort(a.bestDay.date) : "–";

    $("kpi-total-qty").textContent = `${fmtNum(a.totalQty)} Unit`;
    $("kpi-sku-badge").textContent = `${fmtNum(a.skuRanking.length)} SKU`;
    $("kpi-asp").textContent = a.totalQty > 0 ? fmtRp(a.totalArtSales / a.totalQty) : "Rp0";
    $("kpi-tx-count").textContent = `${fmtNum(a.filteredArtikel.length)} baris`;

    $("kpi-smt-total").textContent = fmtRp(a.smtGrandTotal);
    $("kpi-smt-hit-badge").textContent = `${a.smtHitCount}/${a.coreTargetCount} >=100%`;
    $("kpi-smt-nontarget").textContent = fmtRp(a.smtNonTargetTotal, true);
    const activeSmt = a.smtAllList.filter((x) => x.sales > 0).length;
    $("kpi-smt-active-count").textContent = `${activeSmt} kontributor`;
  }

  function chartColors() {
    const isDark = document.documentElement.getAttribute("data-theme") === "dark";
    return {
      text: isDark ? "#94a3b8" : "#64748b",
      grid: isDark ? "rgba(148, 163, 184, 0.12)" : "rgba(15, 23, 42, 0.07)",
    };
  }

  function renderDailyChart(a) {
    if (typeof Chart === "undefined") return;
    const { text, grid } = chartColors();
    const labels = a.dailySeries.map((d) => String(d.day_num));
    const salesData = a.dailySeries.map((d) => d.sales);
    const targetData = a.dailySeries.map((d) => d.daily_target);
    const barColors = a.dailySeries.map((d) => {
      if (d.sales <= 0) return "rgba(148,163,184,0.22)";
      if (d.daily_target > 0 && d.sales >= d.daily_target) return "#10b981";
      return "#4f46e5";
    });

    $("daily-chart-summary").textContent = `${a.hitTargetDays} hari capai target`;

    if (state.charts.daily) state.charts.daily.destroy();
    state.charts.daily = new Chart($("chart-daily-sales"), {
      type: "bar",
      data: {
        labels,
        datasets: [
          {
            label: "Penjualan Harian",
            data: salesData,
            backgroundColor: barColors,
            borderRadius: 5,
            order: 2,
          },
          {
            label: "Daily Target",
            data: targetData,
            type: "line",
            borderColor: "#f59e0b",
            borderDash: [5, 4],
            borderWidth: 2,
            pointRadius: 0,
            tension: 0.15,
            order: 1,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: "index", intersect: false },
        onClick: (_, elements) => {
          if (elements && elements.length > 0) {
            const idx = elements[0].index;
            const dayObj = a.dailySeries[idx];
            if (dayObj) openDateDrawer(dayObj.date, a);
          }
        },
        plugins: {
          legend: { labels: { color: text, boxWidth: 12, font: { size: 11 } } },
          tooltip: {
            callbacks: {
              title: (items) => {
                const d = a.dailySeries[items[0].dataIndex];
                return `${DAY_ID_MAP[d.day_name] || d.day_name}, ${fmtDateShort(d.date)}`;
              },
              label: (ctx) => `${ctx.dataset.label}: ${fmtRp(ctx.parsed.y)}`,
            },
          },
        },
        scales: {
          x: { ticks: { color: text, font: { size: 11 } }, grid: { display: false } },
          y: {
            ticks: { color: text, font: { size: 11 }, callback: (v) => fmtRp(v, true) },
            grid: { color: grid },
          },
        },
      },
    });
  }

  function renderMtdChart(a) {
    if (typeof Chart === "undefined") return;
    const { text, grid } = chartColors();
    const labels = a.dailySeries.map((d) => String(d.day_num));
    const lastActiveIdx = a.dailySeries.reduce((acc, x, i) => (x.sales > 0 ? i : acc), -1);
    const actualCum = a.dailySeries.map((d, i) => (i <= lastActiveIdx ? d.cumSales : null));
    const targetCum = a.dailySeries.map((d) => d.cumTarget);
    const projCum = a.dailySeries.map((d) => d.cumProjection);

    $("mtd-chart-summary").textContent = `Est: ${fmtRp(a.projectedEndTotal, true)}`;

    if (state.charts.mtd) state.charts.mtd.destroy();
    state.charts.mtd = new Chart($("chart-mtd-cumulative"), {
      type: "line",
      data: {
        labels,
        datasets: [
          {
            label: "MTD Aktual",
            data: actualCum,
            borderColor: "#4f46e5",
            backgroundColor: "rgba(79, 70, 229, 0.14)",
            fill: true,
            borderWidth: 2.5,
            pointRadius: 2,
            tension: 0.25,
          },
          {
            label: "MTD Target",
            data: targetCum,
            borderColor: "#10b981",
            borderDash: [5, 4],
            borderWidth: 2,
            pointRadius: 0,
            tension: 0.1,
          },
          {
            label: "Proyeksi Run-Rate",
            data: projCum,
            borderColor: "#f59e0b",
            borderDash: [3, 3],
            borderWidth: 2,
            pointRadius: 0,
            tension: 0.1,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: "index", intersect: false },
        plugins: {
          legend: { labels: { color: text, boxWidth: 12, font: { size: 11 } } },
          tooltip: {
            callbacks: {
              title: (items) => `Tgl ${items[0].label}`,
              label: (ctx) => (ctx.parsed.y !== null ? `${ctx.dataset.label}: ${fmtRp(ctx.parsed.y)}` : null),
            },
          },
        },
        scales: {
          x: { ticks: { color: text, font: { size: 11 } }, grid: { display: false } },
          y: {
            ticks: { color: text, font: { size: 11 }, callback: (v) => fmtRp(v, true) },
            grid: { color: grid },
          },
        },
      },
    });
  }

  function renderDowChart(a) {
    if (typeof Chart === "undefined") return;
    const { text, grid } = chartColors();
    const bestDow = a.dowStats.reduce((b, c) => (c.avg > b.avg ? c : b), a.dowStats[0]);
    $("dow-best-pill").textContent = bestDow && bestDow.avg > 0 ? `Top: ${bestDow.label}` : "–";

    if (state.charts.dow) state.charts.dow.destroy();
    state.charts.dow = new Chart($("chart-dow"), {
      type: "bar",
      data: {
        labels: a.dowStats.map((d) => d.label),
        datasets: [{
          label: "Rata-rata Sales",
          data: a.dowStats.map((d) => d.avg),
          backgroundColor: a.dowStats.map((d) =>
            ["Saturday", "Sunday"].includes(d.dayName) ? "#0ea5e9" : "#6366f1"
          ),
          borderRadius: 6,
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: (ctx) => {
                const row = a.dowStats[ctx.dataIndex];
                return `Avg: ${fmtRp(row.avg)} (${row.count}x hari aktif)`;
              },
            },
          },
        },
        scales: {
          x: { ticks: { color: text, font: { size: 11 } }, grid: { display: false } },
          y: {
            ticks: { color: text, font: { size: 10 }, callback: (v) => fmtRp(v, true) },
            grid: { color: grid },
          },
        },
      },
    });
  }

  function renderCategoryChart(a) {
    const topCats = a.categories.slice(0, 7);
    $("cat-count-pill").textContent = `${a.categories.length} Kategori`;

    const legendEl = $("category-legend");
    legendEl.innerHTML = topCats.map((c, idx) => {
      const color = PALETTE[idx % PALETTE.length];
      const active = state.filters.category === c.category ? "active" : "";
      return `
        <div class="cat-row ${active}" data-cat="${escapeHtml(c.category)}">
          <div class="cat-left">
            <span class="cat-dot" style="background:${color}"></span>
            <span class="cat-name">${escapeHtml(c.category)}</span>
          </div>
          <div class="num">
            <strong>${fmtPct(c.sharePct)}</strong>
            <span class="muted">(${fmtNum(c.qty)})</span>
          </div>
        </div>
      `;
    }).join("");

    legendEl.querySelectorAll(".cat-row").forEach((el) => {
      el.addEventListener("click", () => {
        const cat = el.getAttribute("data-cat");
        state.filters.category = state.filters.category === cat ? "ALL" : cat;
        $("filter-category").value = state.filters.category;
        state.page = 1;
        renderAll();
      });
    });

    if (typeof Chart === "undefined") return;
    if (state.charts.category) state.charts.category.destroy();
    state.charts.category = new Chart($("chart-category"), {
      type: "doughnut",
      data: {
        labels: topCats.map((c) => c.category),
        datasets: [{
          data: topCats.map((c) => c.sales),
          backgroundColor: topCats.map((_, idx) => PALETTE[idx % PALETTE.length]),
          borderWidth: 2,
          borderColor: getComputedStyle(document.body).getPropertyValue("--surface").trim(),
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: "62%",
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: (ctx) => `${ctx.label}: ${fmtRp(ctx.parsed)} (${fmtPct(topCats[ctx.dataIndex].sharePct)})`,
            },
          },
        },
      },
    });
  }

  function renderAuditInsights(a) {
    const nonTarget = a.smtAllList.filter((s) => !s.isCore && s.sales > 0);
    const nonTargetNames = nonTarget.slice(0, 3).map((s) => s.name).join(", ");
    const ppnTotal = a.filteredArtikel.reduce((s, x) => s + (x.price_ppn || x.price), 0);
    const exclTotal = a.filteredArtikel.reduce((s, x) => s + x.price, 0);
    const diffArtSmt = Math.abs(exclTotal - a.smtGrandTotal);

    const top1 = a.skuRanking.slice().sort((x, y) => y.sales - x.sales)[0];
    const items = [
      {
        title: "Rekonsiliasi Artikel vs SMT",
        sub: `Selisih Excl. PPN vs entri SMT: ${fmtRp(diffArtSmt)}`,
        val: diffArtSmt < 5000 ? "Sinkron" : fmtRp(diffArtSmt, true),
        badge: diffArtSmt < 5000 ? "badge-emerald" : "badge-amber",
      },
      {
        title: `Kontributor Non-Target (${nonTarget.length} orang)`,
        sub: nonTargetNames ? `${nonTargetNames}${nonTarget.length > 3 ? ", ..." : ""}` : "Tidak ada",
        val: fmtRp(a.smtNonTargetTotal, true),
        badge: "badge-indigo",
      },
      {
        title: "Total Nilai Termasuk PPN",
        sub: "Kolom Price In. PPN pada tab ARTIKEL",
        val: fmtRp(ppnTotal, true),
        badge: "badge-slate",
      },
      {
        title: "SKU Penjualan Tertinggi",
        sub: top1 ? `${top1.article.slice(0, 34)}...` : "–",
        val: top1 ? fmtRp(top1.sales, true) : "–",
        badge: "badge-emerald",
      },
    ];

    $("audit-insights").innerHTML = items.map((it) => `
      <div class="insight-item">
        <div>
          <strong>${escapeHtml(it.title)}</strong>
          <span class="sub">${escapeHtml(it.sub)}</span>
        </div>
        <span class="badge ${it.badge} num">${escapeHtml(it.val)}</span>
      </div>
    `).join("");
  }

  function renderSmtLeaderboard(a) {
    const list = state.smtScope === "core" ? a.smtCoreList : a.smtAllList;
    const tbody = $("table-smt-leaderboard").querySelector("tbody");

    tbody.innerHTML = list.map((s, idx) => {
      const rank = idx + 1;
      const rankCls = rank <= 3 ? `rank-${rank}` : "";
      const pct = s.achPct ?? 0;
      const barColor = pct >= 100 ? "var(--emerald)" : pct >= 75 ? "var(--primary)" : "var(--amber)";
      const gapHtml = s.gap === null
        ? `<span class="muted">Non-target</span>`
        : `<span class="${s.gap >= 0 ? "pos" : "neg"}">${s.gap >= 0 ? "+" : "("}${fmtRp(Math.abs(s.gap), true)}${s.gap < 0 ? ")" : ""}</span>`;

      return `
        <tr class="clickable" data-smt-name="${escapeHtml(s.name)}">
          <td><span class="rank-pill ${rankCls}">${rank}</span></td>
          <td>
            <strong>${escapeHtml(s.name)}</strong>
            ${!s.isCore ? `<span class="badge badge-slate" style="margin-left:4px">Extra</span>` : ""}
          </td>
          <td class="num">${s.activeDays} hr</td>
          <td class="num">${s.target > 0 ? fmtRp(s.target, true) : "–"}</td>
          <td class="num"><strong>${fmtRp(s.sales)}</strong></td>
          <td>
            ${s.achPct !== null ? `
              <div class="mini-bar-wrap">
                <div class="mini-bar"><div style="width:${Math.min(100, pct)}%;background:${barColor}"></div></div>
                <span class="num" style="width:42px;text-align:right;font-weight:700">${fmtPct(pct)}</span>
              </div>
            ` : `<span class="muted">–</span>`}
          </td>
          <td class="num">${gapHtml}</td>
        </tr>
      `;
    }).join("");

    tbody.querySelectorAll("tr[data-smt-name]").forEach((tr) => {
      tr.addEventListener("click", () => {
        openSmtDrawer(tr.getAttribute("data-smt-name"), a);
      });
    });
  }

  function renderSmtHeatmap(a) {
    const list = state.smtScope === "core" ? a.smtCoreList : a.smtAllList;
    const dates = a.dailySeries.map((d) => d.date);
    const maxCell = Math.max(1, ...list.flatMap((s) => dates.map((dt) => s.daily.get(dt) || 0)));

    const lvFor = (val) => {
      if (!val || val <= 0) return "lv0";
      const ratio = val / maxCell;
      if (ratio < 0.15) return "lv1";
      if (ratio < 0.35) return "lv2";
      if (ratio < 0.65) return "lv3";
      return "lv4";
    };

    const headerCols = a.dailySeries.map((d) => `<th>${d.day_num}</th>`).join("");
    const rowsHtml = list.map((s) => {
      const cells = a.dailySeries.map((d) => {
        const val = s.daily.get(d.date) || 0;
        const lv = lvFor(val);
        return `<td><div class="hm-cell ${lv}" data-smt="${escapeHtml(s.name)}" title="${escapeHtml(s.name)} • ${fmtDateShort(d.date)}: ${fmtRp(val)}"></div></td>`;
      }).join("");
      return `<tr><td class="hm-name" data-smt="${escapeHtml(s.name)}">${escapeHtml(s.name)}</td>${cells}</tr>`;
    }).join("");

    const container = $("smt-heatmap-container");
    container.innerHTML = `
      <table class="heatmap-table">
        <thead><tr><th class="hm-name">SMT \\ Tgl</th>${headerCols}</tr></thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    `;

    container.querySelectorAll("[data-smt]").forEach((el) => {
      el.addEventListener("click", () => openSmtDrawer(el.getAttribute("data-smt"), a));
    });
  }

  function getExplorerDataset(a) {
    const q = state.explorerSearch.trim().toLowerCase();
    const tab = state.explorerTab;

    if (tab === "top-sku") {
      let rows = a.skuRanking.slice();
      if (q) {
        rows = rows.filter((r) =>
          r.sku.toLowerCase().includes(q) ||
          r.article.toLowerCase().includes(q) ||
          r.category.toLowerCase().includes(q)
        );
      }
      if (state.skuSort === "qty") rows.sort((x, y) => y.qty - x.qty);
      else if (state.skuSort === "days") rows.sort((x, y) => y.daysCount - x.daysCount || y.sales - x.sales);
      else rows.sort((x, y) => y.sales - x.sales);
      return rows;
    }

    if (tab === "raw-artikel") {
      let rows = a.filteredArtikel.slice().reverse();
      if (q) {
        rows = rows.filter((r) =>
          r.sku.toLowerCase().includes(q) ||
          r.article.toLowerCase().includes(q) ||
          r.category.toLowerCase().includes(q) ||
          r.date.includes(q) ||
          r.raw_date.toLowerCase().includes(q)
        );
      }
      return rows;
    }

    if (tab === "raw-smt") {
      let rows = a.filteredSmt.slice().reverse();
      if (q) {
        rows = rows.filter((r) =>
          r.name.toLowerCase().includes(q) ||
          r.smt_id.toLowerCase().includes(q) ||
          r.date.includes(q) ||
          r.raw_date.toLowerCase().includes(q)
        );
      }
      return rows;
    }

    let rows = a.dailySeries.slice();
    if (q) {
      rows = rows.filter((r) =>
        r.date.includes(q) ||
        r.day_name.toLowerCase().includes(q) ||
        (DAY_ID_MAP[r.day_name] || "").toLowerCase().includes(q)
      );
    }
    return rows;
  }

  function renderExplorer(a) {
    $("badge-raw-artikel").textContent = fmtNum(a.filteredArtikel.length);
    $("badge-raw-smt").textContent = fmtNum(a.filteredSmt.length);
    $("badge-daily-rekap").textContent = fmtNum(a.dailySeries.length);
    $("sku-sort-select").classList.toggle("hidden", state.explorerTab !== "top-sku");

    const rows = getExplorerDataset(a);
    const totalPages = Math.max(1, Math.ceil(rows.length / state.pageSize));
    if (state.page > totalPages) state.page = totalPages;
    const start = (state.page - 1) * state.pageSize;
    const slice = rows.slice(start, start + state.pageSize);

    const table = $("explorer-table");
    const thead = table.querySelector("thead");
    const tbody = table.querySelector("tbody");

    if (state.explorerTab === "top-sku") {
      thead.innerHTML = `<tr>
        <th>#</th><th>SKU</th><th>Nama Artikel</th><th>Kategori</th>
        <th class="num">Qty</th><th class="num">Hari</th><th class="num">Avg Harga</th>
        <th class="num">Total Penjualan</th><th class="num">% Share</th>
      </tr>`;
      tbody.innerHTML = slice.map((r, i) => `
        <tr>
          <td>${start + i + 1}</td>
          <td class="mono">${escapeHtml(r.sku)}</td>
          <td><strong>${escapeHtml(r.article)}</strong></td>
          <td><span class="badge badge-slate">${escapeHtml(r.category)}</span></td>
          <td class="num"><strong>${fmtNum(r.qty)}</strong></td>
          <td class="num">${r.daysCount}</td>
          <td class="num">${fmtRp(r.avgPrice)}</td>
          <td class="num"><strong>${fmtRp(r.sales)}</strong></td>
          <td class="num">${fmtPct(r.sharePct)}</td>
        </tr>
      `).join("");
    } else if (state.explorerTab === "raw-artikel") {
      thead.innerHTML = `<tr>
        <th>Tanggal</th><th>Hari</th><th>Dept</th><th>Kategori</th>
        <th>SKU</th><th>Artikel</th><th class="num">Qty</th>
        <th class="num">Price (Excl.)</th><th class="num">Price In. PPN</th>
      </tr>`;
      tbody.innerHTML = slice.map((r) => `
        <tr>
          <td>${fmtDateShort(r.date)}</td>
          <td>${DAY_ID_MAP[r.day_name] || r.day_name}</td>
          <td>${escapeHtml(r.dept)}</td>
          <td><span class="badge badge-slate">${escapeHtml(r.category)}</span></td>
          <td class="mono">${escapeHtml(r.sku)}</td>
          <td>${escapeHtml(r.article)}</td>
          <td class="num">${fmtNum(r.qty)}</td>
          <td class="num">${fmtRp(r.price)}</td>
          <td class="num">${fmtRp(r.price_ppn)}</td>
        </tr>
      `).join("");
    } else if (state.explorerTab === "raw-smt") {
      thead.innerHTML = `<tr>
        <th>Tanggal</th><th>Hari</th><th>ID SMT</th><th>Nama SMT</th><th>Code</th><th class="num">Sales (Excl.)</th>
      </tr>`;
      tbody.innerHTML = slice.map((r) => `
        <tr>
          <td>${fmtDateShort(r.date)}</td>
          <td>${DAY_ID_MAP[r.day_name] || r.day_name}</td>
          <td class="mono">${escapeHtml(r.smt_id)}</td>
          <td><strong>${escapeHtml(r.name)}</strong></td>
          <td>${escapeHtml(r.code)}</td>
          <td class="num"><strong>${fmtRp(r.price)}</strong></td>
        </tr>
      `).join("");
    } else {
      thead.innerHTML = `<tr>
        <th>Tgl</th><th>Hari</th><th class="num">Daily Target</th><th class="num">Daily Sales</th>
        <th class="num">Deviasi Harian</th><th class="num">MTD Target</th><th class="num">MTD Sales</th><th class="num">% MTD Ach</th>
      </tr>`;
      tbody.innerHTML = slice.map((r) => {
        const dev = r.sales - r.daily_target;
        const mtdPct = r.cumTarget > 0 ? (r.cumSales / r.cumTarget) * 100 : 0;
        return `
          <tr>
            <td><strong>${r.day_num}</strong> (${fmtDateShort(r.date)})</td>
            <td>${DAY_ID_MAP[r.day_name] || r.day_name}</td>
            <td class="num">${fmtRp(r.daily_target)}</td>
            <td class="num"><strong>${fmtRp(r.sales)}</strong></td>
            <td class="num"><span class="${dev >= 0 ? "pos" : "neg"}">${dev >= 0 ? "+" : "("}${fmtRp(Math.abs(dev))}${dev < 0 ? ")" : ""}</span></td>
            <td class="num">${fmtRp(r.cumTarget)}</td>
            <td class="num">${fmtRp(r.cumSales)}</td>
            <td class="num"><strong>${fmtPct(mtdPct)}</strong></td>
          </tr>
        `;
      }).join("");
    }

    if (!slice.length) {
      tbody.innerHTML = `<tr><td colspan="9" style="text-align:center;padding:24px" class="muted">Tidak ada data yang sesuai filter/pencarian.</td></tr>`;
    }

    $("pagination-info").textContent = `Menampilkan ${rows.length ? start + 1 : 0}–${Math.min(start + slice.length, rows.length)} dari ${fmtNum(rows.length)} baris`;
    $("page-indicator").textContent = `${state.page} / ${totalPages}`;
    $("btn-prev-page").disabled = state.page <= 1;
    $("btn-next-page").disabled = state.page >= totalPages;
  }

  function openSmtDrawer(smtName, a) {
    const smtObj = a.smtAllList.find((x) => x.name === smtName);
    if (!smtObj) return;
    $("drawer-title").textContent = smtObj.name;
    $("drawer-subtitle").textContent = `ID: ${smtObj.smtId || "–"} • ${smtObj.isCore ? "Tim Target Resmi" : "Kontributor Ekstra"}`;

    const entries = state.raw.smt_entries
      .filter((e) => e.name === smtName && a.activeDates.has(e.date))
      .sort((x, y) => y.date.localeCompare(x.date));

    const body = $("drawer-body");
    body.innerHTML = `
      <div class="kpi-grid" style="grid-template-columns:repeat(2,1fr)">
        <div class="kpi-card">
          <span class="kpi-title">Total Realisasi</span>
          <div class="kpi-value">${fmtRp(smtObj.sales)}</div>
          <span class="muted">Target: ${smtObj.target > 0 ? fmtRp(smtObj.target) : "Non-Target"}</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-title">Hari Aktif & Rata-rata</span>
          <div class="kpi-value">${smtObj.activeDays} Hari</div>
          <span class="muted">Avg: ${fmtRp(smtObj.avgActive)}/hari</span>
        </div>
      </div>
      <div class="panel" style="padding:12px">
        <h2 style="font-size:13.5px;margin:0 0 8px">Tren Penjualan Harian</h2>
        <div class="chart-wrap chart-sm"><canvas id="drawer-chart-canvas"></canvas></div>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Tanggal</th><th>Hari</th><th class="num">Penjualan</th></tr></thead>
          <tbody>
            ${entries.map((e) => `
              <tr>
                <td>${fmtDateShort(e.date)}</td>
                <td>${DAY_ID_MAP[e.day_name] || e.day_name}</td>
                <td class="num"><strong>${fmtRp(e.price)}</strong></td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
    `;

    openDrawer();

    if (typeof Chart !== "undefined") {
      if (state.charts.drawer) state.charts.drawer.destroy();
      const { text, grid } = chartColors();
      state.charts.drawer = new Chart($("drawer-chart-canvas"), {
        type: "bar",
        data: {
          labels: a.dailySeries.map((d) => String(d.day_num)),
          datasets: [{
            label: smtObj.name,
            data: a.dailySeries.map((d) => smtObj.daily.get(d.date) || 0),
            backgroundColor: "#4f46e5",
            borderRadius: 4,
          }],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: { legend: { display: false } },
          scales: {
            x: { ticks: { color: text, font: { size: 10 } }, grid: { display: false } },
            y: { ticks: { color: text, font: { size: 10 }, callback: (v) => fmtRp(v, true) }, grid: { color: grid } },
          },
        },
      });
    }
  }

  function openDateDrawer(isoDate, a) {
    const dayObj = a.dailySeries.find((d) => d.date === isoDate);
    if (!dayObj) return;
    $("drawer-title").textContent = `${DAY_ID_MAP[dayObj.day_name] || dayObj.day_name}, ${fmtDateShort(isoDate)}`;
    $("drawer-subtitle").textContent = `Target: ${fmtRp(dayObj.daily_target)} • Realisasi: ${fmtRp(dayObj.sales)}`;

    const dayArticles = state.raw.artikel.filter((x) => x.date === isoDate);
    const daySmt = state.raw.smt_entries.filter((x) => x.date === isoDate).sort((x, y) => y.price - x.price);

    $("drawer-body").innerHTML = `
      <div class="panel" style="padding:12px">
        <h2 style="font-size:13.5px;margin:0 0 8px">Kontribusi SMT (${daySmt.length} orang)</h2>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Nama SMT</th><th class="num">Penjualan</th></tr></thead>
            <tbody>
              ${daySmt.length ? daySmt.map((s) => `
                <tr><td><strong>${escapeHtml(s.name)}</strong></td><td class="num">${fmtRp(s.price)}</td></tr>
              `).join("") : `<tr><td colspan="2" class="muted">Belum ada entri SMT</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>
      <div class="panel" style="padding:12px">
        <h2 style="font-size:13.5px;margin:0 0 8px">Artikel Terjual (${dayArticles.length} item)</h2>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Artikel</th><th class="num">Qty</th><th class="num">Nilai</th></tr></thead>
            <tbody>
              ${dayArticles.length ? dayArticles.map((it) => `
                <tr>
                  <td><strong>${escapeHtml(it.article)}</strong><div class="muted">${escapeHtml(it.sku)} • ${escapeHtml(it.category)}</div></td>
                  <td class="num">${it.qty}</td>
                  <td class="num">${fmtRp(getArticlePrice(it))}</td>
                </tr>
              `).join("") : `<tr><td colspan="3" class="muted">Belum ada transaksi artikel</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>
    `;
    openDrawer();
  }

  function openDrawer() {
    $("drawer-backdrop").classList.remove("hidden");
    $("detail-drawer").classList.remove("hidden");
  }

  function closeDrawer() {
    $("drawer-backdrop").classList.add("hidden");
    $("detail-drawer").classList.add("hidden");
  }

  function exportCurrentTabCsv() {
    if (!state.raw) return;
    const a = computeAnalytics();
    const rows = getExplorerDataset(a);
    let headers = [];
    let body = [];

    if (state.explorerTab === "top-sku") {
      headers = ["SKU", "Article", "Category", "Qty", "Active_Days", "Avg_Price", "Total_Sales", "Share_Pct"];
      body = rows.map((r) => [r.sku, r.article, r.category, r.qty, r.daysCount, Math.round(r.avgPrice), Math.round(r.sales), r.sharePct.toFixed(2)]);
    } else if (state.explorerTab === "raw-artikel") {
      headers = ["Date", "Day", "Code", "Dept", "Category", "SKU", "Article", "Qty", "Price_Excl", "Price_Incl_PPN"];
      body = rows.map((r) => [r.date, r.day_name, r.code, r.dept, r.category, r.sku, r.article, r.qty, r.price, r.price_ppn]);
    } else if (state.explorerTab === "raw-smt") {
      headers = ["Date", "Day", "SMT_ID", "Name", "Code", "Price"];
      body = rows.map((r) => [r.date, r.day_name, r.smt_id, r.name, r.code, r.price]);
    } else {
      headers = ["Day_Num", "Date", "Day", "Daily_Target", "Daily_Sales", "MTD_Target", "MTD_Sales"];
      body = rows.map((r) => [r.day_num, r.date, r.day_name, r.daily_target, r.sales, r.cumTarget, r.cumSales]);
    }

    const csvEscape = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const csvContent = [headers.map(csvEscape).join(","), ...body.map((r) => r.map(csvEscape).join(","))].join("\n");
    const blob = new Blob(["\ufeff" + csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `rom-is-cooking-${state.explorerTab}-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }

  function resetCountdown() {
    state.countdown = state.autoRefreshSec;
    updateCountdownUI();
  }

  function updateCountdownUI() {
    const badge = $("countdown-badge");
    if (!badge) return;
    if (state.autoRefreshSec <= 0) {
      badge.textContent = "Manual";
    } else {
      badge.textContent = `${state.countdown}s`;
    }
  }

  function startAutoTimer() {
    if (state.timerId) clearInterval(state.timerId);
    state.timerId = setInterval(() => {
      if (state.autoRefreshSec <= 0) return;
      state.countdown -= 1;
      if (state.countdown <= 0) {
        fetchDashboard(true);
      } else {
        updateCountdownUI();
      }
    }, 1000);
  }

  function bindEvents() {
    $("btn-sync-now").addEventListener("click", () => fetchDashboard(true));

    $("auto-refresh-select").addEventListener("change", (e) => {
      state.autoRefreshSec = Number(e.target.value);
      resetCountdown();
    });

    $("btn-theme").addEventListener("click", () => {
      const html = document.documentElement;
      const next = html.getAttribute("data-theme") === "dark" ? "light" : "dark";
      html.setAttribute("data-theme", next);
      localStorage.setItem("rom_theme", next);
      renderAll();
    });

    const savedTheme = localStorage.getItem("rom_theme");
    if (savedTheme) document.documentElement.setAttribute("data-theme", savedTheme);

    $("filter-date-start").addEventListener("change", (e) => {
      state.filters.dateStart = e.target.value;
      state.page = 1;
      renderAll();
    });
    $("filter-date-end").addEventListener("change", (e) => {
      state.filters.dateEnd = e.target.value;
      state.page = 1;
      renderAll();
    });

    $("date-presets").querySelectorAll(".chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        $("date-presets").querySelectorAll(".chip").forEach((c) => c.classList.remove("active"));
        btn.classList.add("active");
        state.filters.preset = btn.getAttribute("data-preset");
        state.page = 1;
        renderAll();
      });
    });

    $("filter-category").addEventListener("change", (e) => {
      state.filters.category = e.target.value;
      state.page = 1;
      renderAll();
    });

    $("filter-smt").addEventListener("change", (e) => {
      state.filters.smt = e.target.value;
      state.page = 1;
      renderAll();
    });

    $("price-mode-toggle").querySelectorAll(".seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        $("price-mode-toggle").querySelectorAll(".seg-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        state.filters.priceMode = btn.getAttribute("data-mode");
        renderAll();
      });
    });

    $("btn-reset-filters").addEventListener("click", () => {
      const dates = state.raw.daily_targets.map((x) => x.date).sort();
      state.filters.dateStart = dates[0] || "";
      state.filters.dateEnd = dates[dates.length - 1] || "";
      state.filters.preset = "all";
      state.filters.category = "ALL";
      state.filters.smt = "ALL";
      $("filter-date-start").value = state.filters.dateStart;
      $("filter-date-end").value = state.filters.dateEnd;
      $("filter-category").value = "ALL";
      $("filter-smt").value = "ALL";
      $("date-presets").querySelectorAll(".chip").forEach((c) => {
        c.classList.toggle("active", c.getAttribute("data-preset") === "all");
      });
      state.page = 1;
      renderAll();
    });

    $("smt-scope-toggle").querySelectorAll(".seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        $("smt-scope-toggle").querySelectorAll(".seg-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        state.smtScope = btn.getAttribute("data-scope");
        const a = computeAnalytics();
        renderSmtLeaderboard(a);
        renderSmtHeatmap(a);
      });
    });

    $("explorer-tabs").querySelectorAll(".tab-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        $("explorer-tabs").querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        state.explorerTab = btn.getAttribute("data-tab");
        state.page = 1;
        renderExplorer(computeAnalytics());
      });
    });

    $("explorer-search").addEventListener("input", (e) => {
      state.explorerSearch = e.target.value;
      state.page = 1;
      renderExplorer(computeAnalytics());
    });

    $("sku-sort-select").addEventListener("change", (e) => {
      state.skuSort = e.target.value;
      state.page = 1;
      renderExplorer(computeAnalytics());
    });

    $("btn-prev-page").addEventListener("click", () => {
      if (state.page > 1) {
        state.page -= 1;
        renderExplorer(computeAnalytics());
      }
    });

    $("btn-next-page").addEventListener("click", () => {
      state.page += 1;
      renderExplorer(computeAnalytics());
    });

    $("btn-export-csv").addEventListener("click", exportCurrentTabCsv);
    $("btn-close-drawer").addEventListener("click", closeDrawer);
    $("drawer-backdrop").addEventListener("click", closeDrawer);

    const openModal = () => {
      $("input-spreadsheet-url").value = state.raw?.spreadsheet_url || "";
      $("modal-config").classList.remove("hidden");
    };
    const closeModal = () => $("modal-config").classList.add("hidden");
    $("btn-config-sheet").addEventListener("click", openModal);
    $("btn-close-modal").addEventListener("click", closeModal);
    $("btn-cancel-config").addEventListener("click", closeModal);

    $("form-config-sheet").addEventListener("submit", async (e) => {
      e.preventDefault();
      const val = $("input-spreadsheet-url").value.trim();
      if (!val) return;
      const newId = extractSpreadsheetId(val);
      localStorage.setItem("rom_spreadsheet_id", newId);
      closeModal();
      showToast("Spreadsheet berhasil diperbarui!");
      await fetchDashboard(true);
    });
  }

  document.addEventListener("DOMContentLoaded", () => {
    bindEvents();
    startAutoTimer();
    fetchDashboard(false);
  });
})();
