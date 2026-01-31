const statusEl = document.getElementById("status");

const chatEl = document.getElementById("chat");
const suggestionsEl = document.getElementById("suggestions");
const newChatEl = document.getElementById("newChat");

const composerEl = document.getElementById("composer");
const inputEl = document.getElementById("input");
const sendEl = document.getElementById("send");

const resultTextEl = document.getElementById("resultText");
const resultMetaEl = document.getElementById("resultMeta");
const sqlBoxEl = document.getElementById("sqlBox");
const copySqlEl = document.getElementById("copySql");
const tableBoxEl = document.getElementById("tableBox");
const tableSearchEl = document.getElementById("tableSearch");
const downloadCsvEl = document.getElementById("downloadCsv");
const chartBoxEl = document.getElementById("chartBox");
const chartTypeEl = document.getElementById("chartType");
const downloadChartEl = document.getElementById("downloadChart");

const schemaSearchEl = document.getElementById("schemaSearch");
const schemaRefreshEl = document.getElementById("schemaRefresh");
const schemaTablesEl = document.getElementById("schemaTables");
const schemaDetailEl = document.getElementById("schemaDetail");

const runSqlEl = document.getElementById("runSql");
const sqlInputEl = document.getElementById("sqlInput");
const sqlRunHintEl = document.getElementById("sqlRunHint");
const sqlRunResultEl = document.getElementById("sqlRunResult");
const sqlRunChartEl = document.getElementById("sqlRunChart");
const downloadSqlChartEl = document.getElementById("downloadSqlChart");
const healthLinkEl = document.getElementById("healthLink");

const history = [];

let lastAssistant = null;
let currentData = null;
let filteredRows = null;
const chartInstances = new Map();
const PAGE_SIZE = 50;
let tablePage = 1;
let sqlRunData = null;
let sqlRunPage = 1;

let schemaTables = null;
let schemaActiveTable = null;

let activateSideTab = null;

function normalizeApiBase(base) {
  const s = String(base ?? "").trim().replace(/\/+$/, "");
  if (!s) return "";
  if (!/^https?:\/\//i.test(s)) return "";
  return s;
}

function readApiBaseFromUrl() {
  try {
    const params = new URLSearchParams(location.search);
    return normalizeApiBase(params.get("api"));
  } catch {
    return "";
  }
}

function pickInitialApiBase() {
  const fromUrl = readApiBaseFromUrl();
  if (fromUrl) return fromUrl;

  try {
    const stored = normalizeApiBase(localStorage.getItem("apiBase"));
    if (stored) return stored;
  } catch {
    // ignore
  }

  if (location.protocol === "file:") return "http://localhost:3000";
  return "";
}

let apiBase = pickInitialApiBase();
if (apiBase) {
  try {
    localStorage.setItem("apiBase", apiBase);
  } catch {
    // ignore
  }
}

if (healthLinkEl) {
  const href = apiBase ? `${apiBase}/api/health` : "/api/health";
  healthLinkEl.setAttribute("href", href);
}

function setApiBase(nextBase) {
  apiBase = normalizeApiBase(nextBase);
  if (healthLinkEl) {
    const href = apiBase ? `${apiBase}/api/health` : "/api/health";
    healthLinkEl.setAttribute("href", href);
  }
  try {
    if (apiBase) localStorage.setItem("apiBase", apiBase);
    else localStorage.removeItem("apiBase");
  } catch {
    // ignore
  }
}

function apiUrl(path) {
  const p = String(path ?? "");
  if (!p.startsWith("/")) return p;
  return apiBase ? `${apiBase}${p}` : p;
}

async function apiFetch(path, options) {
  const p = String(path ?? "");
  const tried = new Set();
  const attempts = [];

  const tryAdd = (base) => {
    const b = base === null ? null : normalizeApiBase(base);
    const key = b === null ? "__same_origin__" : b || "__same_origin__";
    if (tried.has(key)) return;
    tried.add(key);
    attempts.push(b);
  };

  // Prefer explicit apiBase if set.
  if (apiBase) tryAdd(apiBase);

  // Same-origin unless file:// (still safe to try but usually fails).
  if (location.protocol !== "file:") tryAdd(null);

  // Local fallbacks: helpful when someone opens `public/index.html` directly or serves it elsewhere.
  const isLocalHost = ["localhost", "127.0.0.1"].includes(location.hostname);
  if (!apiBase && (location.protocol === "file:" || isLocalHost)) {
    tryAdd("http://localhost:3000");
    tryAdd("http://127.0.0.1:3000");
  }

  let lastErr = null;
  for (const base of attempts) {
    const url = base === null ? p : `${base}${p}`;
    try {
      const resp = await fetch(url, options);
      if (!apiBase && base && base !== null) setApiBase(base);
      return resp;
    } catch (err) {
      lastErr = err;
    }
  }

  throw lastErr ?? new Error("Failed to fetch");
}

function escapeHtml(text) {
  return String(text)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function renderMarkdown(md) {
  const raw = String(md ?? "");
  const hasLib = typeof globalThis.marked?.parse === "function" && typeof globalThis.DOMPurify?.sanitize === "function";
  if (!hasLib) return escapeHtml(raw).replaceAll("\n", "<br/>");

  const html = globalThis.marked.parse(raw, { breaks: true, gfm: true });
  return globalThis.DOMPurify.sanitize(html, { USE_PROFILES: { html: true } });
}

function toast(text) {
  const el = document.createElement("div");
  el.style.position = "fixed";
  el.style.left = "50%";
  el.style.bottom = "18px";
  el.style.transform = "translateX(-50%)";
  el.style.padding = "10px 12px";
  el.style.borderRadius = "12px";
  el.style.border = "1px solid rgba(255,255,255,0.14)";
  el.style.background = "rgba(0,0,0,0.62)";
  el.style.backdropFilter = "blur(10px)";
  el.style.color = "rgba(255,255,255,0.92)";
  el.style.fontSize = "12px";
  el.style.zIndex = "9999";
  el.textContent = text;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 1600);
}

function formatNetworkHelp(endpoint) {
  const api = apiBase ? apiBase : "(same-origin)";
  const origin = location.origin === "null" ? location.href : location.origin;
  return [
    `无法连接到后端接口：${endpoint}`,
    `当前页面：${origin}`,
    `当前 API：${api}`,
    "解决方法：",
    "1) 用命令启动后端：npm run dev",
    "2) 用浏览器访问：http://localhost:3000/",
    "3) 若后端在其它地址/端口：在 URL 追加 ?api=http://localhost:XXXX",
  ].join("\n");
}

function scrollChatToBottom() {
  chatEl.scrollTop = chatEl.scrollHeight;
}

function appendChatMessage({ role, text, isMarkdown = false, muted = false }) {
  const wrap = document.createElement("div");
  wrap.className = `msg ${role}`;

  const bubble = document.createElement("div");
  bubble.className = `bubble${muted ? " muted" : ""}`;
  bubble.innerHTML = isMarkdown ? renderMarkdown(text) : escapeHtml(text).replaceAll("\n", "<br/>");

  wrap.appendChild(bubble);
  chatEl.appendChild(wrap);
  scrollChatToBottom();
  return { wrap, bubble };
}

function setBusy(busy) {
  sendEl.disabled = busy;
  inputEl.disabled = busy;
}

function autoResizeTextarea(el) {
  el.style.height = "auto";
  el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
}

function toCsv({ columns, rows }) {
  const esc = (v) => {
    const s = v === null || v === undefined ? "" : String(v);
    if (/[",\n]/.test(s)) return `"${s.replaceAll('"', '""')}"`;
    return s;
  };

  const lines = [];
  lines.push(columns.map(esc).join(","));
  for (const r of rows) lines.push(columns.map((c) => esc(r?.[c])).join(","));
  return lines.join("\n");
}

function setEmpty(el, text) {
  el.classList.add("empty");
  el.textContent = text;
}

function clearEmpty(el) {
  el.classList.remove("empty");
}

function clearChartContainer(containerEl, placeholder) {
  const prev = chartInstances.get(containerEl);
  if (prev) {
    try {
      prev.destroy();
    } catch {
      // ignore
    }
    chartInstances.delete(containerEl);
  }
  containerEl.replaceChildren();
  setEmpty(containerEl, placeholder);
}

function downloadChartPng(containerEl, filename) {
  const chart = chartInstances.get(containerEl);
  const canvas = containerEl?.querySelector?.("canvas");
  if (!chart || !canvas) {
    toast("暂无图表");
    return;
  }

  // eslint-disable-next-line no-undef
  const dataUrl = typeof chart.toBase64Image === "function" ? chart.toBase64Image() : canvas.toDataURL("image/png");
  const a = document.createElement("a");
  a.href = dataUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

function buildTable({ columns, rows }) {
  const table = document.createElement("table");
  table.className = "table";

  const thead = document.createElement("thead");
  const headRow = document.createElement("tr");
  for (const col of columns) {
    const th = document.createElement("th");
    th.textContent = col;
    th.title = col;
    headRow.appendChild(th);
  }
  thead.appendChild(headRow);
  table.appendChild(thead);

  const tbody = document.createElement("tbody");
  for (const row of rows) {
    const tr = document.createElement("tr");
    for (const col of columns) {
      const td = document.createElement("td");
      const val = row?.[col];
      const formatted = formatNumber(val);
      if (formatted !== null) {
        td.classList.add("num");
        td.textContent = formatted;
        td.title = formatted;
      } else {
        const text = val === null || val === undefined ? "" : String(val);
        td.textContent = text;
        if (text) td.title = text;
      }
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);

  return table;
}

function renderTableInto(container, data) {
  container.replaceChildren(buildTable(data));
}

function renderPaginatedTable(container, { columns, rows }, { page, pageSize, onPageChange }) {
  const size = Number.isFinite(pageSize) && pageSize > 0 ? pageSize : PAGE_SIZE;
  const totalRows = Array.isArray(rows) ? rows.length : 0;
  const totalPages = Math.max(1, Math.ceil(totalRows / size));
  const currentPage = Math.min(Math.max(1, page || 1), totalPages);
  const start = (currentPage - 1) * size;
  const slice = Array.isArray(rows) ? rows.slice(start, start + size) : [];

  const pager = document.createElement("div");
  pager.className = "pager";

  const left = document.createElement("div");
  left.className = "pager-controls";

  const prev = document.createElement("button");
  prev.type = "button";
  prev.className = "btn ghost";
  prev.textContent = "上一页";
  prev.disabled = currentPage <= 1;
  prev.addEventListener("click", () => onPageChange(Math.max(1, currentPage - 1)));

  const next = document.createElement("button");
  next.type = "button";
  next.className = "btn ghost";
  next.textContent = "下一页";
  next.disabled = currentPage >= totalPages;
  next.addEventListener("click", () => onPageChange(Math.min(totalPages, currentPage + 1)));

  left.appendChild(prev);
  left.appendChild(next);

  const info = document.createElement("div");
  info.className = "pager-info";
  info.textContent = `第 ${currentPage} / ${totalPages} 页 · 共 ${totalRows} 行`;

  if (totalPages <= 1) {
    pager.style.display = "none";
  } else {
    pager.appendChild(left);
    pager.appendChild(info);
  }

  const table = buildTable({ columns, rows: slice });
  container.replaceChildren(pager, table);
  return { page: currentPage, totalPages, shownRows: slice.length, totalRows };
}

function renderChatResultTable() {
  if (!currentData) return;
  const rows = filteredRows ?? currentData.rows;
  const res = renderPaginatedTable(
    tableBoxEl,
    { columns: currentData.columns, rows },
    {
      page: tablePage,
      pageSize: PAGE_SIZE,
      onPageChange: (p) => {
        tablePage = p;
        renderChatResultTable();
      },
    },
  );
  tablePage = res.page;
}

function renderSqlRunResultTable() {
  if (!sqlRunData) return;
  const res = renderPaginatedTable(
    sqlRunResultEl,
    sqlRunData,
    {
      page: sqlRunPage,
      pageSize: PAGE_SIZE,
      onPageChange: (p) => {
        sqlRunPage = p;
        renderSqlRunResultTable();
      },
    },
  );
  sqlRunPage = res.page;
}

function toNumber(v) {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function formatNumber(v) {
  const n = toNumber(v);
  if (n === null) return null;
  return new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 4 }).format(n);
}

function getCssVar(name, fallback = "") {
  try {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return v || fallback;
  } catch {
    return fallback;
  }
}

function normalizeRgbTriplet(v, fallback = "37, 99, 235") {
  const parts = String(v ?? "")
    .split(",")
    .map((p) => Number(p.trim()))
    .filter((n) => Number.isFinite(n));
  if (parts.length !== 3) return fallback;
  return parts.map((n) => Math.max(0, Math.min(255, Math.round(n)))).join(", ");
}

function rgbaFromRgb(rgb, alpha) {
  const a = Number(alpha);
  const clamped = Number.isFinite(a) ? Math.min(1, Math.max(0, a)) : 1;
  return `rgba(${rgb}, ${clamped})`;
}

function renderChart({ containerEl, chartSpec, data, overrideType = "auto" }) {
  const prev = chartInstances.get(containerEl);
  if (prev) {
    try {
      prev.destroy();
    } catch {
      // ignore
    }
    chartInstances.delete(containerEl);
  }

  containerEl.replaceChildren();
  if (!chartSpec || !data?.rows?.length) {
    setEmpty(containerEl, "暂无图表");
    return;
  }

  const type = overrideType === "auto" ? chartSpec.type : overrideType;
  if (!type || type === "none") {
    setEmpty(containerEl, "不显示图表");
    return;
  }

  clearEmpty(containerEl);
  const canvas = document.createElement("canvas");
  containerEl.appendChild(canvas);

  const rows = data.rows.slice(0, 30);
  const xKey = chartSpec.xKey;
  const yKey = chartSpec.yKey;
  const labels = rows.map((r) => String(r?.[xKey] ?? ""));
  const values = rows.map((r) => toNumber(r?.[yKey]));

  const longLabels = labels.some((l) => l.length >= 10);
  const indexAxis = type === "bar" && longLabels ? "y" : "x";

  const truncate = (s, max = 14) => {
    const str = String(s ?? "");
    return str.length > max ? `${str.slice(0, Math.max(0, max - 1))}…` : str;
  };

  const categoryTick = (tickValue) => {
    const idx = typeof tickValue === "number" ? tickValue : Number(tickValue);
    const label =
      Number.isInteger(idx) && idx >= 0 && idx < labels.length ? labels[idx] : tickValue === null || tickValue === undefined ? "" : String(tickValue);
    return truncate(label, 14);
  };

  const numberTick = (tickValue) => formatNumber(tickValue) ?? tickValue;

  const numericAxis = indexAxis === "y" ? "x" : "y";
  const categoryAxis = indexAxis === "y" ? "y" : "x";

  const accent = getCssVar("--accent", "#2563eb");
  const accentRgb = normalizeRgbTriplet(getCssVar("--accent-rgb", "37, 99, 235"), "37, 99, 235");
  const accent2Rgb = normalizeRgbTriplet(getCssVar("--accent-2-rgb", "14, 165, 233"), "14, 165, 233");
  const chartGrid = getCssVar("--chart-grid", "rgba(15, 23, 42, 0.08)");
  const chartTick = getCssVar("--chart-tick", "rgba(15, 23, 42, 0.62)");
  const chartTitle = getCssVar("--chart-title", "rgba(15, 23, 42, 0.70)");

  const baseDataset = {
    label: yKey,
    data: values,
    borderColor: accent,
    backgroundColor: rgbaFromRgb(accentRgb, 0.32),
    borderWidth: 2,
  };

  const piePalette = [
    rgbaFromRgb(accentRgb, 0.55),
    rgbaFromRgb(accent2Rgb, 0.55),
    "rgba(100, 116, 139, 0.55)",
    "rgba(148, 163, 184, 0.55)",
    "rgba(30, 64, 175, 0.55)",
    "rgba(59, 130, 246, 0.55)",
  ];

  const config =
    type === "pie"
      ? {
          type: "pie",
          data: {
            labels,
            datasets: [
              {
                ...baseDataset,
                backgroundColor: labels.map((_, i) => piePalette[i % piePalette.length]),
                borderColor: "rgba(15, 23, 42, 0.10)",
                borderWidth: 1,
              },
            ],
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
              legend: { display: true, labels: { color: chartTick } },
              tooltip: {
                callbacks: {
                  label: (ctx) => {
                    const v = formatNumber(ctx.parsed) ?? String(ctx.parsed ?? "");
                    return `${ctx.label}: ${v}`;
                  },
                },
              },
            },
          },
        }
      : {
          type,
          data: { labels, datasets: [baseDataset] },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            indexAxis,
            plugins: {
              legend: { display: true, labels: { color: chartTick } },
              tooltip: {
                mode: "index",
                intersect: false,
                callbacks: {
                  label: (ctx) => {
                    const parsed = ctx.parsed?.y ?? ctx.parsed;
                    const v = formatNumber(parsed) ?? String(parsed ?? "");
                    return `${ctx.dataset.label}: ${v}`;
                  },
                },
              },
              title: chartSpec.title ? { display: true, text: chartSpec.title, color: chartTitle } : undefined,
            },
            scales: {
              [categoryAxis]: {
                ticks: { maxRotation: 0, color: chartTick, callback: categoryTick },
                grid: { color: chartGrid },
              },
              [numericAxis]: {
                ticks: { color: chartTick, callback: numberTick },
                grid: { color: chartGrid },
              },
            },
          },
        };

  // eslint-disable-next-line no-undef
  chartInstances.set(containerEl, new Chart(canvas.getContext("2d"), config));
}

function renderResultPanel(assistant) {
  lastAssistant = assistant;

  // Text
  if (assistant?.text) {
    clearEmpty(resultTextEl);
    resultTextEl.innerHTML = renderMarkdown(assistant.text);
  } else {
    setEmpty(resultTextEl, "暂无内容");
  }

  // Meta
  resultMetaEl.replaceChildren();
  const tables = assistant?.meta?.relevantTables;
  if (Array.isArray(tables) && tables.length) {
    for (const t of tables.slice(0, 6)) {
      const pill = document.createElement("span");
      pill.className = "pill";
      pill.textContent = t;
      resultMetaEl.appendChild(pill);
    }
    if (tables.length > 6) {
      const pill = document.createElement("span");
      pill.className = "pill";
      pill.textContent = `+${tables.length - 6}`;
      resultMetaEl.appendChild(pill);
    }
  }

  // SQL
  const sql = assistant?.sql ?? "";
  if (sql) {
    clearEmpty(sqlBoxEl);
    sqlBoxEl.textContent = sql;
    copySqlEl.disabled = false;
  } else {
    setEmpty(sqlBoxEl, "暂无 SQL");
    copySqlEl.disabled = true;
  }

  // Data / table
  currentData = assistant?.data?.columns && assistant?.data?.rows ? assistant.data : null;
  filteredRows = null;
  tablePage = 1;
  tableSearchEl.value = "";
  if (currentData) {
    clearEmpty(tableBoxEl);
    renderChatResultTable();
    downloadCsvEl.disabled = false;
  } else {
    setEmpty(tableBoxEl, "暂无表格");
    downloadCsvEl.disabled = true;
  }

  // Chart
  if (assistant?.chart && currentData) {
    renderChart({
      containerEl: chartBoxEl,
      chartSpec: assistant.chart,
      data: currentData,
      overrideType: chartTypeEl.value,
    });
    downloadChartEl.disabled = !chartInstances.has(chartBoxEl);
  } else {
    chartBoxEl.replaceChildren();
    setEmpty(chartBoxEl, "暂无图表");
    downloadChartEl.disabled = true;
  }
}

async function sendMessage(text) {
  if (typeof activateSideTab === "function") activateSideTab("result");

  appendChatMessage({ role: "user", text });
  history.push({ role: "user", content: text });

  const loading = appendChatMessage({ role: "assistant", text: "正在查询中…", muted: true });
  setBusy(true);

  try {
    const resp = await apiFetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: text, history }),
    });
    const payload = await resp.json();
    if (!payload.ok) throw new Error(payload.error ?? "请求失败");

    const assistant = payload.assistant ?? {};
    const assistantText = String(assistant.text ?? "");
    history.push({ role: "assistant", content: assistantText });

    loading.bubble.classList.remove("muted");
    loading.bubble.innerHTML = renderMarkdown(assistantText || "(无回复)");

    renderResultPanel(assistant);
  } catch (err) {
    loading.bubble.classList.remove("muted");
    const raw = String(err?.message ?? err);
    const isNetwork = /failed to fetch|networkerror|load failed/i.test(raw);
    const msg = isNetwork ? formatNetworkHelp("/api/chat") : `出错：${raw}`;
    loading.bubble.innerHTML = escapeHtml(msg).replaceAll("\n", "<br/>");
  } finally {
    setBusy(false);
    inputEl.focus();
  }
}

function clearConversation() {
  history.length = 0;
  chatEl.replaceChildren();
  lastAssistant = null;
  currentData = null;
  filteredRows = null;
  tablePage = 1;
  sqlRunData = null;
  sqlRunPage = 1;
  tableSearchEl.value = "";

  setEmpty(resultTextEl, "暂无内容");
  resultMetaEl.replaceChildren();
  setEmpty(sqlBoxEl, "暂无 SQL");
  setEmpty(tableBoxEl, "暂无表格");
  clearChartContainer(chartBoxEl, "暂无图表");
  downloadCsvEl.disabled = true;
  copySqlEl.disabled = true;
  downloadChartEl.disabled = true;

  sqlRunHintEl.textContent = "";
  setEmpty(sqlRunResultEl, "暂无结果");
  clearChartContainer(sqlRunChartEl, "暂无图表");
  downloadSqlChartEl.disabled = true;

  appendChatMessage({
    role: "assistant",
    text: "你好！我可以根据 MySQL 数据库回答问题，并在右侧展示图表/表格/SQL。\n\n你可以直接说：\n- 按业务员统计应收/已收/差额\n- 前 10 大供应商应付\n- 本月出库数量趋势\n\n也可以先去右侧 Schema 搜索表结构。",
    isMarkdown: true,
  });
}

async function refreshStatus() {
  try {
    const resp = await apiFetch("/api/health");
    const payload = await resp.json();
    if (!payload.ok) throw new Error(payload.error ?? "health failed");
    const db = payload.db?.database ? `DB: ${payload.db.database}` : "DB: (unknown)";
    const model = payload.llm?.model ? `Model: ${payload.llm.model}` : "Model: (unknown)";
    statusEl.replaceChildren();
    for (const t of [db, model]) {
      const pill = document.createElement("span");
      pill.className = "pill";
      pill.textContent = t;
      statusEl.appendChild(pill);
    }
  } catch {
    statusEl.replaceChildren();
    const pill = document.createElement("span");
    pill.className = "pill";
    pill.textContent = "连接状态：异常";
    statusEl.appendChild(pill);
  }
}

function initTabs() {
  const tabs = Array.from(document.querySelectorAll(".tab[data-tab]"));
  const pages = new Map([
    ["result", document.getElementById("tab-result")],
    ["schema", document.getElementById("tab-schema")],
    ["sql", document.getElementById("tab-sql")],
  ]);

  activateSideTab = (name) => {
    for (const t of tabs) t.classList.toggle("active", t.dataset.tab === name);
    for (const [k, el] of pages.entries()) el.classList.toggle("active", k === name);
    if (name === "schema") void ensureSchemaLoaded();
  };

  for (const t of tabs) t.addEventListener("click", () => activateSideTab(t.dataset.tab));
}

function renderSuggestions() {
  const items = [
    "按业务员统计应收/已收/差额",
    "前 10 大供应商应付（按金额排序）",
    "按月份统计出库数量趋势（近 12 个月）",
    "查询库存预警（库存数量最低的 20 个物料）",
    "客户欠款 Top 20",
  ];

  suggestionsEl.replaceChildren();
  for (const text of items) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "chip";
    btn.textContent = text;
    btn.addEventListener("click", () => void sendMessage(text));
    suggestionsEl.appendChild(btn);
  }
}

function filterTableRows(q) {
  if (!currentData) return;
  const query = String(q ?? "").trim().toLowerCase();
  if (!query) {
    filteredRows = null;
    tablePage = 1;
    renderChatResultTable();
    return;
  }

  const rows = currentData.rows.filter((r) =>
    currentData.columns.some((c) => String(r?.[c] ?? "").toLowerCase().includes(query)),
  );
  filteredRows = rows;
  tablePage = 1;
  renderChatResultTable();
}

async function copyToClipboard(text) {
  const t = String(text ?? "");
  if (!t) return;
  try {
    await navigator.clipboard.writeText(t);
    toast("已复制到剪贴板");
  } catch {
    toast("复制失败（浏览器未授权）");
  }
}

async function ensureSchemaLoaded(force = false) {
  if (schemaTables && !force) return;
  schemaTablesEl.replaceChildren();
  schemaTablesEl.classList.add("empty");
  schemaTablesEl.textContent = "加载中…";
  schemaDetailEl.classList.add("empty");
  schemaDetailEl.textContent = "选择一张表查看字段";

  try {
    const resp = await apiFetch("/api/schema/tables");
    const payload = await resp.json();
    if (!payload.ok) throw new Error(payload.error ?? "schema load failed");
    schemaTables = payload.tables ?? [];
    schemaActiveTable = null;
    renderSchemaTables();
  } catch (err) {
    schemaTablesEl.classList.add("empty");
    const raw = String(err?.message ?? err);
    const isNetwork = /failed to fetch|networkerror|load failed/i.test(raw);
    schemaTablesEl.textContent = isNetwork ? formatNetworkHelp("/api/schema/tables") : `加载失败：${raw}`;
  }
}

function renderSchemaTables() {
  const q = String(schemaSearchEl.value ?? "").trim().toLowerCase();
  const list = (schemaTables ?? []).filter((t) => {
    const name = String(t?.name ?? "");
    const comment = String(t?.comment ?? "");
    if (!q) return true;
    return name.toLowerCase().includes(q) || comment.toLowerCase().includes(q);
  });

  schemaTablesEl.classList.remove("empty");
  schemaTablesEl.replaceChildren();
  if (list.length === 0) {
    schemaTablesEl.classList.add("empty");
    schemaTablesEl.textContent = "没有匹配的表";
    return;
  }

  for (const t of list) {
    const item = document.createElement("div");
    item.className = `schema-item${schemaActiveTable === t.name ? " active" : ""}`;
    item.addEventListener("click", () => void selectSchemaTable(t.name));

    const name = document.createElement("div");
    name.className = "name";
    name.textContent = t.name;

    const comment = document.createElement("div");
    comment.className = "comment";
    comment.textContent = t.comment || "（无注释）";

    item.appendChild(name);
    item.appendChild(comment);
    schemaTablesEl.appendChild(item);
  }
}

async function selectSchemaTable(name) {
  const tableName = String(name ?? "").trim();
  if (!tableName) return;
  schemaActiveTable = tableName;
  renderSchemaTables();

  schemaDetailEl.replaceChildren();
  schemaDetailEl.classList.add("empty");
  schemaDetailEl.textContent = "加载字段中…";

  try {
    const resp = await apiFetch(`/api/schema/table/${encodeURIComponent(tableName)}`);
    const payload = await resp.json();
    if (!payload.ok) throw new Error(payload.error ?? "load table failed");

    schemaDetailEl.classList.remove("empty");
    schemaDetailEl.replaceChildren();

    const head = document.createElement("div");
    head.className = "schema-table-head";

    const title = document.createElement("div");
    title.className = "name";
    title.textContent = payload.table?.name ?? tableName;

    const actions = document.createElement("div");
    actions.className = "toolbar";

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "btn";
    copyBtn.textContent = "复制表名";
    copyBtn.addEventListener("click", () => void copyToClipboard(`\`${tableName}\``));

    actions.appendChild(copyBtn);
    head.appendChild(title);
    head.appendChild(actions);

    schemaDetailEl.appendChild(head);

    if (payload.table?.comment) {
      const c = document.createElement("div");
      c.style.color = "var(--muted)";
      c.style.fontSize = "12px";
      c.style.margin = "0 0 10px";
      c.textContent = payload.table.comment;
      schemaDetailEl.appendChild(c);
    }

    const colsWrap = document.createElement("div");
    colsWrap.className = "schema-columns";

    for (const col of payload.columns ?? []) {
      const row = document.createElement("div");
      row.className = "col";

      const left = document.createElement("div");
      left.className = "left";

      const colName = document.createElement("div");
      colName.className = "col-name";
      colName.textContent = col.name;

      const meta = document.createElement("div");
      meta.className = "col-meta";
      const parts = [col.type, col.nullable ? "NULL" : "NOT NULL", col.key || null, col.extra || null].filter(Boolean);
      meta.textContent = `${parts.join(" · ")}${col.comment ? `  # ${col.comment}` : ""}`;

      left.appendChild(colName);
      left.appendChild(meta);

      const right = document.createElement("div");
      right.className = "right";

      const copyColBtn = document.createElement("button");
      copyColBtn.type = "button";
      copyColBtn.className = "btn ghost";
      copyColBtn.textContent = "复制字段";
      copyColBtn.addEventListener("click", () => void copyToClipboard(`\`${col.name}\``));

      right.appendChild(copyColBtn);
      row.appendChild(left);
      row.appendChild(right);

      colsWrap.appendChild(row);
    }

    schemaDetailEl.appendChild(colsWrap);
  } catch (err) {
    schemaDetailEl.classList.add("empty");
    schemaDetailEl.textContent = `加载失败：${err?.message ?? String(err)}`;
  }
}

async function runCustomSql() {
  const sql = String(sqlInputEl.value ?? "").trim();
  if (!sql) {
    sqlRunHintEl.textContent = "请输入 SQL";
    return;
  }

  sqlRunHintEl.textContent = "执行中…";
  runSqlEl.disabled = true;

  try {
    const resp = await apiFetch("/api/sql", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sql }),
    });
    const payload = await resp.json();
    if (!payload.ok) throw new Error(payload.error ?? "执行失败");

    sqlRunHintEl.textContent = "执行成功";

    if (payload.data?.columns && payload.data?.rows) {
      sqlRunResultEl.classList.remove("empty");
      sqlRunData = payload.data;
      sqlRunPage = 1;
      renderSqlRunResultTable();
    } else {
      setEmpty(sqlRunResultEl, "无结果");
      sqlRunData = null;
    }

    renderChart({
      containerEl: sqlRunChartEl,
      chartSpec: payload.chart,
      data: payload.data,
      overrideType: "auto",
    });
    downloadSqlChartEl.disabled = !chartInstances.has(sqlRunChartEl);
  } catch (err) {
    const raw = String(err?.message ?? err);
    const isNetwork = /failed to fetch|networkerror|load failed/i.test(raw);
    sqlRunHintEl.textContent = isNetwork ? formatNetworkHelp("/api/sql") : `失败：${raw}`;
    setEmpty(sqlRunResultEl, "暂无结果");
    clearChartContainer(sqlRunChartEl, "暂无图表");
    downloadSqlChartEl.disabled = true;
    sqlRunData = null;
  } finally {
    runSqlEl.disabled = false;
  }
}

// Events
composerEl.addEventListener("submit", (e) => {
  e.preventDefault();
  const text = inputEl.value.trim();
  if (!text) return;
  inputEl.value = "";
  autoResizeTextarea(inputEl);
  void sendMessage(text);
});

inputEl.addEventListener("input", () => autoResizeTextarea(inputEl));
inputEl.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    composerEl.requestSubmit();
  }
});

newChatEl.addEventListener("click", () => clearConversation());

copySqlEl.addEventListener("click", () => void copyToClipboard(sqlBoxEl.textContent));

downloadCsvEl.addEventListener("click", () => {
  if (!currentData) return;
  const rows = filteredRows ?? currentData.rows;
  const csv = toCsv({ columns: currentData.columns, rows });
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "result.csv";
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
});

downloadChartEl.addEventListener("click", () => downloadChartPng(chartBoxEl, "chart.png"));
downloadSqlChartEl.addEventListener("click", () => downloadChartPng(sqlRunChartEl, "sql-chart.png"));

tableSearchEl.addEventListener("input", () => filterTableRows(tableSearchEl.value));

chartTypeEl.addEventListener("change", () => {
  if (!lastAssistant || !currentData) return;
  renderChart({
    containerEl: chartBoxEl,
    chartSpec: lastAssistant.chart,
    data: currentData,
    overrideType: chartTypeEl.value,
  });
  downloadChartEl.disabled = !chartInstances.has(chartBoxEl);
});

schemaSearchEl.addEventListener("input", () => renderSchemaTables());
schemaRefreshEl.addEventListener("click", () => void ensureSchemaLoaded(true));

runSqlEl.addEventListener("click", () => void runCustomSql());

// Init
initTabs();
renderSuggestions();
clearConversation();
if (location.protocol === "file:") {
  toast("提示：检测到 file:// 打开，已尝试连接 http://localhost:3000（推荐用 npm run dev 打开）");
} else if (readApiBaseFromUrl()) {
  toast(`已使用 API：${apiBase}`);
}
void refreshStatus();
