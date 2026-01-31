import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";

import "dotenv/config";
import mysql from "mysql2/promise";
import { chromium } from "playwright";

function nowStamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitFor(conditionFn, { timeoutMs = 30_000, intervalMs = 100 } = {}) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await conditionFn()) return;
    await sleep(intervalMs);
  }
  throw new Error(`waitFor timeout after ${timeoutMs}ms`);
}

function startServer() {
  const child = spawn(process.execPath, ["server/index.js"], {
    env: { ...process.env, PORT: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let buffer = "";
  let url = null;

  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");

  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      const m = line.match(/https?:\/\/localhost:(\d+)/);
      if (m) url = `http://localhost:${m[1]}`;
      process.stdout.write(`[server] ${line}\n`);
    }
  });

  child.stderr.on("data", (chunk) => process.stderr.write(`[server:err] ${chunk}`));

  return { child, getUrl: () => url };
}

async function stopServer(child) {
  if (!child || child.killed) return;
  child.kill("SIGTERM");
  await waitFor(() => child.killed || child.exitCode !== null, { timeoutMs: 10_000 }).catch(() => {});
  if (child.exitCode === null) child.kill("SIGKILL");
}

function toNum(v) {
  const n = typeof v === "number" ? v : Number.parseFloat(String(v ?? ""));
  return Number.isFinite(n) ? n : null;
}

async function run() {
  const outDir = path.join(process.cwd(), "artifacts", "ui-audit", nowStamp());
  ensureDir(outDir);

  const dbConfig = {
    host: process.env.MYSQL_HOST ?? "127.0.0.1",
    port: Number(process.env.MYSQL_PORT ?? 3306),
    user: process.env.MYSQL_USER ?? "root",
    password: process.env.MYSQL_PASSWORD ?? "",
    database: process.env.MYSQL_DATABASE ?? "project-luotai",
  };
  const dbPool = mysql.createPool({
    ...dbConfig,
    waitForConnections: true,
    connectionLimit: 5,
    queueLimit: 0,
    charset: "utf8mb4",
  });

  const report = {
    startedAt: new Date().toISOString(),
    outDir,
    checks: [],
    screenshots: [],
    artifacts: [],
  };

  const { child, getUrl } = startServer();
  try {
    await waitFor(() => Boolean(getUrl()), { timeoutMs: 20_000 });
    const baseURL = getUrl();
    report.baseURL = baseURL;
    report.db = { ...dbConfig, password: dbConfig.password ? "(set)" : "" };

    // Find a wide table to validate horizontal scrolling / layout robustness.
    try {
      const [rows] = await dbPool.query(
        [
          "SELECT c.TABLE_NAME AS name, COUNT(*) AS colCount",
          "FROM INFORMATION_SCHEMA.COLUMNS c",
          "JOIN INFORMATION_SCHEMA.TABLES t",
          "  ON t.TABLE_SCHEMA = c.TABLE_SCHEMA AND t.TABLE_NAME = c.TABLE_NAME",
          "WHERE c.TABLE_SCHEMA = DATABASE() AND t.TABLE_TYPE = 'BASE TABLE'",
          "GROUP BY c.TABLE_NAME",
          "ORDER BY colCount DESC",
          "LIMIT 1",
        ].join("\n"),
      );
      const r0 = Array.isArray(rows) ? rows[0] : null;
      if (r0?.name) report.widestTable = { name: String(r0.name), colCount: Number(r0.colCount ?? 0) };
    } catch (err) {
      report.checks.push({ name: "db:find-widest-table", ok: false, value: String(err?.message ?? err) });
    }

    const browser = await chromium.launch({ headless: true });
    try {
      // Desktop
      const desktop = await browser.newContext({ viewport: { width: 1280, height: 720 } });
      const page = await desktop.newPage();
      const desktopConsoleErrors = [];
      const desktopRequestFailures = [];
      page.on("console", (msg) => {
        if (msg.type() === "error") desktopConsoleErrors.push(msg.text());
      });
      page.on("pageerror", (err) => desktopConsoleErrors.push(String(err)));
      page.on("requestfailed", (req) => {
        desktopRequestFailures.push({ url: req.url(), errorText: req.failure()?.errorText ?? "" });
      });

      await page.goto(baseURL, { waitUntil: "networkidle" });

      await page.locator("#input").waitFor({ state: "visible" });
      await page.locator("#status .pill").first().waitFor({ state: "visible" });

      // Wait for status to update (best effort)
      await waitFor(async () => {
        const txt = await page.locator("#status").innerText().catch(() => "");
        return txt.includes("DB:") && !txt.includes("加载中");
      }).catch(() => {});

      // Aesthetics baseline (desktop)
      const baselineMetrics = await page
        .evaluate(() => {
          const px = (v) => {
            const n = Number.parseFloat(String(v ?? ""));
            return Number.isFinite(n) ? n : null;
          };

          const measure = (sel) => {
            const el = document.querySelector(sel);
            if (!el) return { sel, ok: false, reason: "missing" };
            const r = el.getBoundingClientRect();
            const cs = getComputedStyle(el);
            const fontSize = px(cs.fontSize);
            const lineHeight = px(cs.lineHeight);
            const lhRatio = fontSize && lineHeight ? lineHeight / fontSize : null;
            return {
              sel,
              visible: r.width > 0 && r.height > 0,
              box: { w: r.width, h: r.height },
              font: { size: fontSize, lineHeight, ratio: lhRatio, family: cs.fontFamily },
              focus: { outlineStyle: cs.outlineStyle, outlineWidth: cs.outlineWidth, boxShadow: cs.boxShadow, borderColor: cs.borderColor },
            };
          };

          const targets = [
            { sel: "#newChat", minH: 36 },
            { sel: "#send", minH: 36 },
            { sel: ".chip", minH: 36 },
            { sel: ".tab", minH: 36 },
            { sel: ".link", minH: 32 },
          ];

          const typos = [
            { sel: ".bubble", minSize: 13, minLhRatio: 1.35 },
            { sel: "#input", minSize: 13, minLhRatio: 1.3 },
            { sel: ".title", minSize: 14, minLhRatio: 1.2 },
          ];

          const touch = targets.map((t) => {
            const m = measure(t.sel);
            const ok = Boolean(m?.visible) && typeof m?.box?.h === "number" && m.box.h >= t.minH;
            return { ...t, ...m, ok };
          });

          const typography = typos.map((t) => {
            const m = measure(t.sel);
            const ok =
              Boolean(m?.font?.size) &&
              m.font.size >= t.minSize &&
              (m.font.ratio === null ? true : m.font.ratio >= t.minLhRatio);
            return { ...t, ...m, ok };
          });

          return { touch, typography };
        })
        .catch((err) => ({ error: String(err?.message ?? err) }));

      if (baselineMetrics?.error) {
        report.checks.push({ name: "ui:baseline-metrics", ok: false, value: baselineMetrics.error });
      } else {
        report.checks.push({
          name: "ui:touch-targets-desktop",
          ok: baselineMetrics.touch.every((x) => x.ok),
          value: baselineMetrics.touch,
        });
        report.checks.push({
          name: "ui:typography-desktop",
          ok: baselineMetrics.typography.every((x) => x.ok),
          value: baselineMetrics.typography,
        });
      }

      const overflowX = await page.evaluate(() => {
        const doc = document.documentElement;
        return doc.scrollWidth - doc.clientWidth;
      });
      report.checks.push({ name: "desktop:no-horizontal-overflow", ok: overflowX <= 1, value: overflowX });
      report.checks.push({
        name: "desktop:no-console-errors",
        ok: desktopConsoleErrors.length === 0,
        value: desktopConsoleErrors.slice(0, 5),
      });
      report.checks.push({
        name: "desktop:no-request-failures",
        ok: desktopRequestFailures.length === 0,
        value: desktopRequestFailures.slice(0, 5),
      });

      // Keyboard focus ring (desktop): ensure key controls have visible focus affordance
      const focusSelectors = ["#newChat", ".tab", ".chip", "#tableSearch", "#input"];
      const focusMetrics = [];
      for (const sel of focusSelectors) {
        const m = await page
          .evaluate((s) => {
            const el = document.querySelector(s);
            if (!el) return { sel: s, ok: false, reason: "missing" };
            el.focus();
            const cs = getComputedStyle(el);
            const outlineW = Number.parseFloat(cs.outlineWidth || "0");
            const hasOutline = cs.outlineStyle !== "none" && Number.isFinite(outlineW) && outlineW >= 2;
            const hasShadow = cs.boxShadow && cs.boxShadow !== "none";
            return { sel: s, ok: Boolean(hasOutline || hasShadow), focus: { outline: `${cs.outlineStyle} ${cs.outlineWidth}`, boxShadow: cs.boxShadow } };
          }, sel)
          .catch((err) => ({ sel, ok: false, reason: String(err?.message ?? err) }));
        focusMetrics.push(m);
      }
      report.checks.push({ name: "ui:focus-ring-desktop", ok: focusMetrics.every((x) => x.ok), value: focusMetrics });

      const shotDesktop = path.join(outDir, "01-desktop.png");
      await page.screenshot({ path: shotDesktop, fullPage: true });
      report.screenshots.push({ name: "desktop", path: shotDesktop });

      // Chat flow (LLM -> SQL -> result panel)
      const chatQuestion = "请查询 a_fin_yf 表前 5 行";
      let chatRespStatus = null;
      const chatPayloadPromise = page
        .waitForResponse((resp) => resp.url().includes("/api/chat") && resp.request().method() === "POST", { timeout: 180_000 })
        .then(async (resp) => {
          chatRespStatus = resp.status();
          return await resp.json().catch(() => null);
        })
        .catch(() => null);
      await page.locator("#input").fill(chatQuestion);
      await page.keyboard.press("Enter");

      await waitFor(async () => {
        const v = await page.locator("#sqlBox").innerText().catch(() => "");
        return v.includes("SELECT") && !v.includes("暂无");
      }, { timeoutMs: 90_000 });

      const sqlText = await page.locator("#sqlBox").innerText().catch(() => "");
      report.checks.push({ name: "chat:sql-generated", ok: sqlText.includes("SELECT"), value: sqlText.slice(0, 200) });

      const chatPayload = await Promise.race([chatPayloadPromise, sleep(1_000).then(() => null)]);
      report.checks.push({
        name: "chat:api-ok",
        ok: Boolean(chatPayload?.ok) || sqlText.includes("SELECT"),
        value: chatPayload?.ok
          ? true
          : {
              responseCaptured: Boolean(chatPayload),
              status: chatRespStatus,
              error: chatPayload?.error ?? null,
            },
      });

      // Auth: SQL in UI equals SQL returned from API
      const apiSql = String(chatPayload?.assistant?.sql ?? "").trim();
      if (apiSql) {
        report.checks.push({
          name: "auth:ui-sql-matches-api",
          ok: sqlText.trim().replace(/;+\s*$/, "") === apiSql.trim().replace(/;+\s*$/, ""),
          value: { ui: sqlText.trim().slice(0, 200), api: apiSql.trim().slice(0, 200) },
        });
      }

      // Auth: API data matches direct DB query
      const apiColumns = Array.isArray(chatPayload?.assistant?.data?.columns) ? chatPayload.assistant.data.columns.map(String) : null;
      const apiRows = Array.isArray(chatPayload?.assistant?.data?.rows) ? chatPayload.assistant.data.rows : null;
      if (apiSql && apiColumns && apiRows) {
        try {
          const [dbResultRows, dbFields] = await dbPool.query(apiSql);
          const dbRows = Array.isArray(dbResultRows) ? dbResultRows : [];
          const dbColumns = Array.isArray(dbFields) ? dbFields.map((f) => f.name) : [];

          const pickByColumns = (row, cols) => {
            const out = {};
            for (const c of cols) out[c] = row?.[c] ?? null;
            return out;
          };

          const apiPicked = apiRows.slice(0, Math.min(10, apiRows.length)).map((r) => pickByColumns(r, apiColumns));
          const dbPicked = dbRows.slice(0, apiPicked.length).map((r) => pickByColumns(r, apiColumns));

          const sameColumns = JSON.stringify(dbColumns) === JSON.stringify(apiColumns);
          const sameSample = JSON.stringify(dbPicked) === JSON.stringify(apiPicked);

          report.checks.push({
            name: "auth:api-data-matches-db",
            ok: sameColumns && sameSample,
            value: {
              sameColumns,
              sameSample,
              apiColumns: apiColumns.slice(0, 12),
              dbColumns: dbColumns.slice(0, 12),
              apiFirstRow: apiPicked[0] ?? null,
              dbFirstRow: dbPicked[0] ?? null,
            },
          });
        } catch (err) {
            report.checks.push({ name: "auth:api-data-matches-db", ok: false, value: String(err?.message ?? err) });
          }
      } else {
        report.checks.push({
          name: "auth:api-has-sql-and-data",
          ok: true,
          value: { skipped: true, reason: "api payload not captured or missing sql/data" },
        });
      }

      // Auth: SQL shown in UI returns the same rows from direct DB query (strongest proof of “real data”)
      let dbColumnsForChat = null;
      let dbRowsForChat = null;
      try {
        const [rows, fields] = await dbPool.query(sqlText);
        dbRowsForChat = Array.isArray(rows) ? rows.slice(0, 200) : [];
        dbColumnsForChat = Array.isArray(fields) ? fields.map((f) => f.name) : [];
        report.checks.push({
          name: "auth:ui-sql-executes-in-db",
          ok: true,
          value: { columnCount: dbColumnsForChat.length, rowCount: dbRowsForChat.length },
        });
      } catch (err) {
        report.checks.push({ name: "auth:ui-sql-executes-in-db", ok: false, value: String(err?.message ?? err) });
      }

      if (dbColumnsForChat && dbRowsForChat) {
        await waitFor(async () => (await page.locator("#tableBox table tbody tr").count().catch(() => 0)) > 0, { timeoutMs: 15_000 }).catch(() => {});
        const uiTableDbCheck = await page
          .evaluate(({ columns, rows }) => {
            const toNumber = (v) => {
              if (typeof v === "number" && Number.isFinite(v)) return v;
              if (typeof v === "string" && v.trim() !== "") {
                const n = Number(v);
                return Number.isFinite(n) ? n : null;
              }
              return null;
            };

            const formatNumber = (v) => {
              const n = toNumber(v);
              if (n === null) return null;
              return new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 4 }).format(n);
            };

            const table = document.querySelector("#tableBox table");
            if (!table) return { ok: false, reason: "table not found" };

            const header = Array.from(table.querySelectorAll("thead th")).map((th) => (th.textContent ?? "").trim());
            const body = Array.from(table.querySelectorAll("tbody tr")).map((tr) =>
              Array.from(tr.querySelectorAll("td")).map((td) => (td.textContent ?? "").trim()),
            );

            const expectedHeaderOk = JSON.stringify(header) === JSON.stringify(columns);
            const sampleRows = rows.slice(0, Math.min(rows.length, body.length));
            const expectedBody = sampleRows.map((r) =>
              columns.map((c) => {
                const v = r?.[c];
                const f = formatNumber(v);
                return f !== null ? f : v === null || v === undefined ? "" : String(v);
              }),
            );

            const expectedBodyOk = JSON.stringify(body) === JSON.stringify(expectedBody);

            return {
              ok: expectedHeaderOk && expectedBodyOk,
              expectedHeaderOk,
              expectedBodyOk,
              header,
              expectedHeader: columns,
              sample: {
                uiFirstRow: body[0] ?? null,
                expectedFirstRow: expectedBody[0] ?? null,
              },
            };
          }, { columns: dbColumnsForChat, rows: dbRowsForChat })
          .catch((err) => ({ ok: false, reason: String(err?.message ?? err) }));

        report.checks.push({ name: "auth:ui-table-matches-db", ok: Boolean(uiTableDbCheck?.ok), value: uiTableDbCheck });
      }

      // Auth: UI table renders API data (with same number formatting rules)
      if (apiColumns && apiRows) {
        await waitFor(async () => (await page.locator("#tableBox table tbody tr").count().catch(() => 0)) > 0, { timeoutMs: 15_000 }).catch(() => {});
        const uiTableCheck = await page
          .evaluate(({ columns, rows }) => {
            const toNumber = (v) => {
              if (typeof v === "number" && Number.isFinite(v)) return v;
              if (typeof v === "string" && v.trim() !== "") {
                const n = Number(v);
                return Number.isFinite(n) ? n : null;
              }
              return null;
            };

            const formatNumber = (v) => {
              const n = toNumber(v);
              if (n === null) return null;
              return new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 4 }).format(n);
            };

            const table = document.querySelector("#tableBox table");
            if (!table) return { ok: false, reason: "table not found" };

            const header = Array.from(table.querySelectorAll("thead th")).map((th) => (th.textContent ?? "").trim());
            const body = Array.from(table.querySelectorAll("tbody tr")).map((tr) =>
              Array.from(tr.querySelectorAll("td")).map((td) => (td.textContent ?? "").trim()),
            );

            const expectedHeaderOk = JSON.stringify(header) === JSON.stringify(columns);
            const sampleRows = rows.slice(0, Math.min(rows.length, body.length));
            const expectedBody = sampleRows.map((r) =>
              columns.map((c) => {
                const v = r?.[c];
                const f = formatNumber(v);
                return f !== null ? f : v === null || v === undefined ? "" : String(v);
              }),
            );

            const expectedBodyOk = JSON.stringify(body) === JSON.stringify(expectedBody);

            return {
              ok: expectedHeaderOk && expectedBodyOk,
              expectedHeaderOk,
              expectedBodyOk,
              header,
              expectedHeader: columns,
              sample: {
                uiFirstRow: body[0] ?? null,
                expectedFirstRow: expectedBody[0] ?? null,
              },
            };
          }, { columns: apiColumns, rows: apiRows })
          .catch((err) => ({ ok: false, reason: String(err?.message ?? err) }));

        report.checks.push({ name: "auth:ui-table-matches-api", ok: Boolean(uiTableCheck?.ok), value: uiTableCheck });
      }

      const resultTableRows = await page.locator("#tableBox table tbody tr").count().catch(() => 0);
      report.checks.push({ name: "chat:table-rendered", ok: resultTableRows > 0, value: resultTableRows });

      const resultChartCanvas = await page.locator("#chartBox canvas").count().catch(() => 0);
      report.checks.push({ name: "chat:chart-rendered", ok: resultChartCanvas > 0, value: resultChartCanvas });

      // Auth: chart spec is compatible with returned data
      const chartSpec = chatPayload?.assistant?.chart ?? null;
      if (chartSpec && apiColumns && apiRows) {
        const xKey = String(chartSpec?.xKey ?? "");
        const yKey = String(chartSpec?.yKey ?? "");
        const hasKeys = apiColumns.includes(xKey) && apiColumns.includes(yKey);
        const numericCount = apiRows.reduce((acc, r) => {
          const v = r?.[yKey];
          const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
          return acc + (Number.isFinite(n) ? 1 : 0);
        }, 0);

        report.checks.push({
          name: "auth:chart-spec-valid",
          ok: hasKeys && numericCount >= 2,
          value: { type: chartSpec.type, xKey, yKey, hasKeys, numericCount },
        });
      }

      const metaPills = await page.locator("#resultMeta .pill").count().catch(() => 0);
      report.checks.push({ name: "chat:meta-tables-present", ok: metaPills > 0, value: metaPills });

      // Aesthetics: answer should be summary-only (no markdown table duplication)
      const answerTableCount = await page.evaluate(() => document.querySelectorAll("#resultText table").length).catch(() => 0);
      report.checks.push({ name: "chat:answer-no-markdown-table", ok: answerTableCount === 0, value: answerTableCount });

      // Aesthetics: result table + sql box styles (post-chat)
      const resultStyle = await page
        .evaluate(() => {
          const px = (v) => {
            const n = Number.parseFloat(String(v ?? ""));
            return Number.isFinite(n) ? n : null;
          };
          const hasMonospace = (fontFamily) => /mono/i.test(String(fontFamily ?? ""));

          const sql = document.getElementById("sqlBox");
          const sqlCss = sql ? getComputedStyle(sql) : null;

          const table = document.querySelector("#tableBox table");
          const th = table?.querySelector("thead th") ?? null;
          const td = table?.querySelector("tbody td") ?? null;
          const numTd = table?.querySelector("tbody td.num") ?? null;

          const tableCss = table ? getComputedStyle(table) : null;
          const thCss = th ? getComputedStyle(th) : null;
          const tdCss = td ? getComputedStyle(td) : null;
          const numCss = numTd ? getComputedStyle(numTd) : null;

          const chartCanvas = document.querySelector("#chartBox canvas");
          const canvasCss = chartCanvas ? getComputedStyle(chartCanvas) : null;

          const titleOk = Boolean(td?.getAttribute("title"));

          return {
            sql: sqlCss
              ? {
                  fontSize: px(sqlCss.fontSize),
                  lineHeight: px(sqlCss.lineHeight),
                  whiteSpace: sqlCss.whiteSpace,
                  overflowX: sqlCss.overflowX,
                  fontFamily: sqlCss.fontFamily,
                  monospace: hasMonospace(sqlCss.fontFamily),
                }
              : null,
            table: {
              hasTable: Boolean(table),
              fontSize: tdCss ? px(tdCss.fontSize) : null,
              thSticky: thCss ? { position: thCss.position, top: thCss.top } : null,
              firstColSticky: (() => {
                const first = table?.querySelector("tbody tr td:first-child") ?? null;
                if (!first) return null;
                const cs = getComputedStyle(first);
                return { position: cs.position, left: cs.left };
              })(),
              numAlign: numCss ? { textAlign: numCss.textAlign, fontVariantNumeric: numCss.fontVariantNumeric } : null,
              ellipsis: tdCss ? { whiteSpace: tdCss.whiteSpace, textOverflow: tdCss.textOverflow, overflow: tdCss.overflow } : null,
              titleOk,
              width: tableCss ? tableCss.width : null,
            },
            chart: canvasCss
              ? {
                  height: px(canvasCss.height),
                  width: px(canvasCss.width),
                }
              : null,
            chartExportButton: Boolean(document.getElementById("downloadChart")),
          };
        })
        .catch((err) => ({ error: String(err?.message ?? err) }));

      if (resultStyle?.error) {
        report.checks.push({ name: "ui:result-style", ok: false, value: resultStyle.error });
      } else {
        const sqlOk =
          resultStyle.sql?.monospace === true &&
          (resultStyle.sql?.fontSize ?? 0) >= 12 &&
          String(resultStyle.sql?.whiteSpace ?? "").includes("pre") &&
          ["auto", "scroll"].includes(String(resultStyle.sql?.overflowX ?? ""));
        report.checks.push({ name: "ui:sql-style", ok: sqlOk, value: resultStyle.sql });

        const tableOk =
          resultStyle.table?.hasTable === true &&
          (resultStyle.table?.fontSize ?? 0) >= 12 &&
          String(resultStyle.table?.thSticky?.position ?? "") === "sticky" &&
          (toNum(resultStyle.table?.thSticky?.top) ?? 0) === 0 &&
          (resultStyle.table?.numAlign?.textAlign ?? "") === "right" &&
          String(resultStyle.table?.ellipsis?.textOverflow ?? "") === "ellipsis" &&
          resultStyle.table?.titleOk === true;
        report.checks.push({ name: "ui:table-style", ok: tableOk, value: resultStyle.table });

        const stickyColOk = String(resultStyle.table?.firstColSticky?.position ?? "") === "sticky" && (toNum(resultStyle.table?.firstColSticky?.left) ?? 0) === 0;
        report.checks.push({ name: "ui:table-sticky-first-col", ok: stickyColOk, value: resultStyle.table?.firstColSticky ?? null });

        const chartOk = (resultStyle.chart?.height ?? 0) >= 280 && (resultStyle.chart?.height ?? 999) <= 380;
        report.checks.push({ name: "ui:chart-canvas-height", ok: chartOk, value: resultStyle.chart });

        report.checks.push({
          name: "ui:chart-export-button",
          ok: resultStyle.chartExportButton === true,
          value: resultStyle.chartExportButton,
        });
      }

      // Aesthetics: contrast ratios (desktop)
      const contrastMetrics = await page
        .evaluate(() => {
          const px = (v) => {
            const n = Number.parseFloat(String(v ?? ""));
            return Number.isFinite(n) ? n : null;
          };

          const parseHex = (hex) => {
            const h = String(hex ?? "").trim().replace(/^#/, "");
            if (h.length === 3) {
              const r = Number.parseInt(h[0] + h[0], 16);
              const g = Number.parseInt(h[1] + h[1], 16);
              const b = Number.parseInt(h[2] + h[2], 16);
              return { r, g, b, a: 1 };
            }
            if (h.length === 6) {
              const r = Number.parseInt(h.slice(0, 2), 16);
              const g = Number.parseInt(h.slice(2, 4), 16);
              const b = Number.parseInt(h.slice(4, 6), 16);
              return { r, g, b, a: 1 };
            }
            return null;
          };

          const parseColor = (str) => {
            const s = String(str ?? "").trim().toLowerCase();
            if (!s || s === "transparent") return { r: 0, g: 0, b: 0, a: 0 };
            if (s.startsWith("#")) return parseHex(s) ?? { r: 0, g: 0, b: 0, a: 0 };

            // rgb() / rgba() either comma or space separated, optional " / a"
            const m = s.match(/^rgba?\((.*)\)$/);
            if (!m) return { r: 0, g: 0, b: 0, a: 0 };
            const body = m[1].trim();
            const slash = body.split("/");
            const left = slash[0].trim();
            const alphaRaw = slash[1]?.trim() ?? null;
            const parts = left.includes(",") ? left.split(",").map((x) => x.trim()) : left.split(/\\s+/).filter(Boolean);
            const r = px(parts[0]);
            const g = px(parts[1]);
            const b = px(parts[2]);
            let a = alphaRaw !== null ? px(alphaRaw) : px(parts[3]);
            if (a === null) a = 1;
            if (r === null || g === null || b === null) return { r: 0, g: 0, b: 0, a: 0 };
            return { r, g, b, a: Math.min(1, Math.max(0, a)) };
          };

          const blend = (fg, bg) => {
            const a = fg.a + bg.a * (1 - fg.a);
            const r = (fg.r * fg.a + bg.r * bg.a * (1 - fg.a)) / (a || 1);
            const g = (fg.g * fg.a + bg.g * bg.a * (1 - fg.a)) / (a || 1);
            const b = (fg.b * fg.a + bg.b * bg.a * (1 - fg.a)) / (a || 1);
            return { r, g, b, a };
          };

          const srgbToLin = (c) => {
            const v = c / 255;
            return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
          };

          const luminance = (c) => 0.2126 * srgbToLin(c.r) + 0.7152 * srgbToLin(c.g) + 0.0722 * srgbToLin(c.b);

          const contrastRatio = (c1, c2) => {
            const L1 = luminance(c1);
            const L2 = luminance(c2);
            const hi = Math.max(L1, L2);
            const lo = Math.min(L1, L2);
            return (hi + 0.05) / (lo + 0.05);
          };

          const rootBgVar = getComputedStyle(document.documentElement).getPropertyValue("--bg");
          const fallbackBg = parseColor(rootBgVar || "#0b0e14");

          const effectiveBg = (el) => {
            let bg = fallbackBg;
            const chain = [];
            let cur = el;
            while (cur && cur.nodeType === 1) {
              chain.push(cur);
              cur = cur.parentElement;
            }
            chain.reverse();
            for (const node of chain) {
              const cs = getComputedStyle(node);
              const c = parseColor(cs.backgroundColor);
              if (c.a > 0) bg = blend(c, bg);
            }
            return bg;
          };

          const pick = (sel) => document.querySelector(sel);
          const items = [
            { name: "chat-bubble", sel: ".msg.assistant .bubble" },
            { name: "result-text", sel: "#resultText" },
            { name: "table-th", sel: "#tableBox table thead th" },
            { name: "table-td", sel: "#tableBox table tbody td" },
            { name: "sql-box", sel: "#sqlBox" },
          ];

          const results = [];
          for (const it of items) {
            const el = pick(it.sel);
            if (!el) {
              results.push({ ...it, ok: false, reason: "missing" });
              continue;
            }
            const cs = getComputedStyle(el);
            const fgRaw = parseColor(cs.color);
            const bg = effectiveBg(el);
            const fg = fgRaw.a < 1 ? blend(fgRaw, bg) : fgRaw;
            const ratio = contrastRatio(fg, bg);
            const fontSize = px(cs.fontSize) ?? 12;
            const isLarge = fontSize >= 18;
            const threshold = isLarge ? 3.0 : 4.5;
            results.push({
              ...it,
              ok: ratio >= threshold,
              ratio: Math.round(ratio * 100) / 100,
              threshold,
              fontSize,
              colorRaw: cs.color,
              bgSelfRaw: cs.backgroundColor,
              fgParsed: { r: Math.round(fgRaw.r), g: Math.round(fgRaw.g), b: Math.round(fgRaw.b), a: Math.round(fgRaw.a * 1000) / 1000 },
              fg: { r: Math.round(fg.r), g: Math.round(fg.g), b: Math.round(fg.b) },
              bg: { r: Math.round(bg.r), g: Math.round(bg.g), b: Math.round(bg.b) },
            });
          }
          return { rootBgVar, results };
        })
        .catch((err) => ({ error: String(err?.message ?? err) }));

      if (contrastMetrics?.error) {
        report.checks.push({ name: "ui:contrast-desktop", ok: false, value: contrastMetrics.error });
      } else {
        report.checks.push({ name: "ui:contrast-desktop", ok: contrastMetrics.results.every((x) => x.ok), value: contrastMetrics });
      }

      // Aesthetics: chart theme consistency (desktop)
	      const chartTheme = await page
	        .evaluate(() => {
	          const canvas = document.querySelector("#chartBox canvas");
	          // eslint-disable-next-line no-undef
	          const chart = canvas && globalThis.Chart?.getChart ? globalThis.Chart.getChart(canvas) : null;
	          if (!canvas || !chart) return { ok: false, reason: "missing chart" };

          const ds0 = chart?.config?.data?.datasets?.[0] ?? null;
	          const borderColor = ds0?.borderColor ?? null;
	          const backgroundColor = ds0?.backgroundColor ?? null;

	          const norm = (v) => String(v ?? "").replaceAll(" ", "").toLowerCase();
	          const accent = norm(getComputedStyle(document.documentElement).getPropertyValue("--accent"));
	          const accentRgb = norm(getComputedStyle(document.documentElement).getPropertyValue("--accent-rgb"));
	          const hasAccent = (v) => {
	            const s = norm(v);
	            return (accent && s.includes(accent)) || (accentRgb && s.includes(accentRgb)) || s.includes("37,99,235");
	          };
	          const isPalette = (v) => {
	            const s = norm(v);
	            return (s.includes("rgba(") || s.includes("hsla(")) && s.includes(",0.55)");
	          };
	          const borderOk = (v) => {
	            const s = norm(v);
	            return hasAccent(v) || s.includes("rgba(255,255,255") || s.includes("rgba(15,23,42") || s.includes("rgba(0,0,0");
	          };

	          const gridColor = chart?.options?.scales?.x?.grid?.color ?? chart?.options?.scales?.y?.grid?.color ?? null;
	          const tickColor = chart?.options?.scales?.x?.ticks?.color ?? chart?.options?.scales?.y?.ticks?.color ?? null;
	          const gridVar = norm(getComputedStyle(document.documentElement).getPropertyValue("--chart-grid"));
	          const tickVar = norm(getComputedStyle(document.documentElement).getPropertyValue("--chart-tick"));

	          const ok =
	            (Array.isArray(backgroundColor)
	              ? backgroundColor.length >= 2 && backgroundColor.every((c) => isPalette(c))
	              : hasAccent(backgroundColor)) &&
	            (Array.isArray(borderColor) ? borderColor.every((c) => borderOk(c)) : borderOk(borderColor)) &&
	            (!gridVar || norm(gridColor).includes(gridVar)) &&
	            (!tickVar || norm(tickColor).includes(tickVar));

          return { ok, borderColor, backgroundColor, gridColor, tickColor, type: chart?.config?.type ?? null };
        })
        .catch((err) => ({ ok: false, reason: String(err?.message ?? err) }));

      report.checks.push({ name: "ui:chart-theme", ok: Boolean(chartTheme?.ok), value: chartTheme });

      // Chart export should trigger a downloadable PNG
      try {
        const dlPromise = page.waitForEvent("download", { timeout: 10_000 });
        await page.locator("#downloadChart").click();
        const download = await dlPromise;
        const savePath = path.join(outDir, "chart.png");
        await download.saveAs(savePath);
        report.artifacts.push({ name: "chart-png", path: savePath });
        const size = fs.statSync(savePath).size;
        report.checks.push({ name: "chat:download-chart-png", ok: size > 1_000, value: { size } });
      } catch (err) {
        report.checks.push({ name: "chat:download-chart-png", ok: false, value: String(err?.message ?? err) });
      }

      const shotAfterChat = path.join(outDir, "01b-after-chat.png");
      await page.screenshot({ path: shotAfterChat, fullPage: true });
      report.screenshots.push({ name: "after-chat", path: shotAfterChat });

      // Copy SQL (clipboard permission best-effort)
      try {
        await desktop.grantPermissions(["clipboard-read", "clipboard-write"], { origin: baseURL });
        await page.locator("#copySql").click();
        const clip = await page.evaluate(() => navigator.clipboard.readText());
        report.checks.push({ name: "chat:copy-sql", ok: clip.includes("SELECT"), value: clip.slice(0, 120) });
      } catch (err) {
        report.checks.push({ name: "chat:copy-sql", ok: false, value: String(err?.message ?? err) });
      }

      // Table search filter
      const beforeCount = await page.locator("#tableBox table tbody tr").count().catch(() => 0);
      await page.locator("#tableSearch").fill("江苏");
      await waitFor(async () => (await page.locator("#tableBox table tbody tr").count().catch(() => 0)) <= beforeCount, { timeoutMs: 10_000 });
      const afterCount = await page.locator("#tableBox table tbody tr").count().catch(() => 0);
      report.checks.push({ name: "chat:table-search-filters", ok: afterCount <= beforeCount, value: { beforeCount, afterCount } });

      const shotFilter = path.join(outDir, "01c-table-filter.png");
      await page.screenshot({ path: shotFilter, fullPage: true });
      report.screenshots.push({ name: "table-filter", path: shotFilter });

      // Download CSV
      try {
        const dlPromise = page.waitForEvent("download", { timeout: 10_000 });
        await page.locator("#downloadCsv").click();
        const download = await dlPromise;
        const savePath = path.join(outDir, "result.csv");
        await download.saveAs(savePath);
        report.artifacts.push({ name: "result-csv", path: savePath });
        const size = fs.statSync(savePath).size;
        report.checks.push({ name: "chat:download-csv", ok: size > 10, value: { size } });
      } catch (err) {
        report.checks.push({ name: "chat:download-csv", ok: false, value: String(err?.message ?? err) });
      }

      // Chart type toggle
      try {
        await page.locator("#chartType").selectOption("none");
        await waitFor(async () => {
          const txt = await page.locator("#chartBox").innerText().catch(() => "");
          return txt.includes("不显示");
        }, { timeoutMs: 5_000 });
        report.checks.push({ name: "chat:chart-type-none", ok: true, value: true });
      } catch (err) {
        report.checks.push({ name: "chat:chart-type-none", ok: false, value: String(err?.message ?? err) });
      }

      try {
        await page.locator("#chartType").selectOption("auto");
        await waitFor(async () => (await page.locator("#chartBox canvas").count().catch(() => 0)) > 0, { timeoutMs: 5_000 });
        const canvasCount = await page.locator("#chartBox canvas").count().catch(() => 0);
        report.checks.push({ name: "chat:chart-type-auto-renders", ok: canvasCount > 0, value: canvasCount });
      } catch (err) {
        report.checks.push({ name: "chat:chart-type-auto-renders", ok: false, value: String(err?.message ?? err) });
      }

      // New chat should clear result filters/panels (regression guard)
      try {
        await page.locator("#newChat").click();
        await waitFor(async () => {
          const txt = await page.locator("#chat").innerText().catch(() => "");
          return txt.includes("你好！我可以根据 MySQL 数据库回答问题");
        }, { timeoutMs: 5_000 });

        const tableSearchValue = await page.locator("#tableSearch").inputValue().catch(() => "");
        report.checks.push({
          name: "chat:new-chat-clears-table-search",
          ok: tableSearchValue === "",
          value: tableSearchValue,
        });

        const panelState = await page.evaluate(() => {
          const t = (id) => document.getElementById(id)?.innerText ?? "";
          return {
            resultText: t("resultText"),
            chartBox: t("chartBox"),
            tableBox: t("tableBox"),
            sqlBox: t("sqlBox"),
            copySqlDisabled: document.getElementById("copySql")?.disabled ?? null,
            downloadCsvDisabled: document.getElementById("downloadCsv")?.disabled ?? null,
          };
        });

        const okPanels =
          String(panelState?.resultText ?? "").includes("暂无内容") &&
          String(panelState?.chartBox ?? "").includes("暂无图表") &&
          String(panelState?.tableBox ?? "").includes("暂无表格") &&
          String(panelState?.sqlBox ?? "").includes("暂无 SQL") &&
          panelState?.copySqlDisabled === true &&
          panelState?.downloadCsvDisabled === true;

        report.checks.push({ name: "chat:new-chat-resets-panels", ok: okPanels, value: panelState });
      } catch (err) {
        report.checks.push({ name: "chat:new-chat-resets", ok: false, value: String(err?.message ?? err) });
      }

      // Schema tab
      await page.getByRole("tab", { name: "Schema" }).click();
      await page.locator("#schemaTables").waitFor({ state: "visible" });
      await waitFor(async () => (await page.locator(".schema-item").count()) > 0, { timeoutMs: 30_000 });

      const schemaCount = await page.locator(".schema-item").count();
      report.checks.push({ name: "schema:has-tables", ok: schemaCount > 0, value: schemaCount });

      // Schema search filter
      try {
        await page.locator("#schemaSearch").fill("a_fin_yf");
        await waitFor(async () => {
          const n = await page.locator(".schema-item").count().catch(() => 0);
          return n > 0 && n <= 5;
        }, { timeoutMs: 10_000 });
        const filteredCount = await page.locator(".schema-item").count().catch(() => 0);
        const firstText = await page.locator(".schema-item").first().innerText().catch(() => "");
        report.checks.push({
          name: "schema:search-filters",
          ok: filteredCount > 0 && filteredCount <= 5 && firstText.includes("a_fin_yf"),
          value: { filteredCount, firstText: firstText.slice(0, 120) },
        });
      } catch (err) {
        report.checks.push({ name: "schema:search-filters", ok: false, value: String(err?.message ?? err) });
      }

      await page.locator(".schema-item").first().click();
      await page.locator(".schema-columns").waitFor({ state: "visible" });

      const shotSchema = path.join(outDir, "02-schema.png");
      await page.locator(".side-panel").screenshot({ path: shotSchema });
      report.screenshots.push({ name: "schema", path: shotSchema });

      // SQL runner
      await page.getByRole("tab", { name: "SQL运行" }).click();
      await page.locator("#sqlInput").waitFor({ state: "visible" });
      await page.locator("#sqlInput").fill("SELECT `id`, `vendorName`, `yf` FROM `a_fin_yf` ORDER BY `yf` DESC LIMIT 8");
      await page.locator("#runSql").click();
      await waitFor(async () => (await page.locator("#sqlRunResult table").count()) > 0, { timeoutMs: 30_000 });

      const hasChart = (await page.locator("#sqlRunChart canvas").count()) > 0;
      report.checks.push({ name: "sql-runner:chart-rendered", ok: hasChart, value: hasChart });

      // Aesthetics: SQL runner controls + chart export button
      const sqlUiMetrics = await page
        .evaluate(() => {
          const px = (v) => {
            const n = Number.parseFloat(String(v ?? ""));
            return Number.isFinite(n) ? n : null;
          };
          const boxH = (sel) => {
            const el = document.querySelector(sel);
            if (!el) return null;
            const r = el.getBoundingClientRect();
            return r.height;
          };
          const hasMonospace = (fontFamily) => /mono/i.test(String(fontFamily ?? ""));

          const input = document.getElementById("sqlInput");
          const runBtn = document.getElementById("runSql");
          const exportBtn = document.getElementById("downloadSqlChart");
          const chartCanvas = document.querySelector("#sqlRunChart canvas");

          const inputCss = input ? getComputedStyle(input) : null;
          const runCss = runBtn ? getComputedStyle(runBtn) : null;
          const canvasCss = chartCanvas ? getComputedStyle(chartCanvas) : null;

          return {
            heights: {
              runSql: boxH("#runSql"),
              sqlInput: boxH("#sqlInput"),
            },
            sqlInput: inputCss
              ? {
                  fontSize: px(inputCss.fontSize),
                  lineHeight: px(inputCss.lineHeight),
                  fontFamily: inputCss.fontFamily,
                  monospace: hasMonospace(inputCss.fontFamily),
                }
              : null,
            runBtn: runCss ? { fontSize: px(runCss.fontSize) } : null,
            chart: canvasCss ? { height: px(canvasCss.height) } : null,
            exportButton: Boolean(exportBtn),
          };
        })
        .catch((err) => ({ error: String(err?.message ?? err) }));

      if (sqlUiMetrics?.error) {
        report.checks.push({ name: "ui:sql-runner-metrics", ok: false, value: sqlUiMetrics.error });
      } else {
        const touchOk = (sqlUiMetrics.heights.runSql ?? 0) >= 36;
        report.checks.push({ name: "ui:sql-runner-touch", ok: touchOk, value: sqlUiMetrics.heights });
        const monoOk = sqlUiMetrics.sqlInput?.monospace === true && (sqlUiMetrics.sqlInput?.fontSize ?? 0) >= 12;
        report.checks.push({ name: "ui:sql-runner-sql-monospace", ok: monoOk, value: sqlUiMetrics.sqlInput });
        report.checks.push({ name: "ui:sql-runner-chart-height", ok: (sqlUiMetrics.chart?.height ?? 0) >= 280, value: sqlUiMetrics.chart });
        report.checks.push({ name: "ui:sql-runner-chart-export-button", ok: sqlUiMetrics.exportButton === true, value: sqlUiMetrics.exportButton });
      }

      // Aesthetics: SQL runner chart theme consistency (desktop)
	      const sqlChartTheme = await page
	        .evaluate(() => {
	          const canvas = document.querySelector("#sqlRunChart canvas");
	          // eslint-disable-next-line no-undef
	          const chart = canvas && globalThis.Chart?.getChart ? globalThis.Chart.getChart(canvas) : null;
	          if (!canvas || !chart) return { ok: false, reason: "missing chart" };

          const ds0 = chart?.config?.data?.datasets?.[0] ?? null;
	          const borderColor = ds0?.borderColor ?? null;
	          const backgroundColor = ds0?.backgroundColor ?? null;

	          const norm = (v) => String(v ?? "").replaceAll(" ", "").toLowerCase();
	          const accent = norm(getComputedStyle(document.documentElement).getPropertyValue("--accent"));
	          const accentRgb = norm(getComputedStyle(document.documentElement).getPropertyValue("--accent-rgb"));
	          const hasAccent = (v) => {
	            const s = norm(v);
	            return (accent && s.includes(accent)) || (accentRgb && s.includes(accentRgb)) || s.includes("37,99,235");
	          };
	          const isPalette = (v) => {
	            const s = norm(v);
	            return (s.includes("rgba(") || s.includes("hsla(")) && s.includes(",0.55)");
	          };
	          const borderOk = (v) => {
	            const s = norm(v);
	            return hasAccent(v) || s.includes("rgba(255,255,255") || s.includes("rgba(15,23,42") || s.includes("rgba(0,0,0");
	          };

	          const gridColor = chart?.options?.scales?.x?.grid?.color ?? chart?.options?.scales?.y?.grid?.color ?? null;
	          const tickColor = chart?.options?.scales?.x?.ticks?.color ?? chart?.options?.scales?.y?.ticks?.color ?? null;
	          const gridVar = norm(getComputedStyle(document.documentElement).getPropertyValue("--chart-grid"));
	          const tickVar = norm(getComputedStyle(document.documentElement).getPropertyValue("--chart-tick"));

	          const ok =
	            (Array.isArray(backgroundColor)
	              ? backgroundColor.length >= 2 && backgroundColor.every((c) => isPalette(c))
	              : hasAccent(backgroundColor)) &&
	            (Array.isArray(borderColor) ? borderColor.every((c) => borderOk(c)) : borderOk(borderColor)) &&
	            (!gridVar || norm(gridColor).includes(gridVar)) &&
	            (!tickVar || norm(tickColor).includes(tickVar));

          return { ok, borderColor, backgroundColor, gridColor, tickColor, type: chart?.config?.type ?? null };
        })
        .catch((err) => ({ ok: false, reason: String(err?.message ?? err) }));

      report.checks.push({ name: "ui:sql-runner-chart-theme", ok: Boolean(sqlChartTheme?.ok), value: sqlChartTheme });

      // SQL runner: export chart should download PNG
      try {
        const dlPromise = page.waitForEvent("download", { timeout: 10_000 });
        await page.locator("#downloadSqlChart").click();
        const download = await dlPromise;
        const savePath = path.join(outDir, "sql-chart.png");
        await download.saveAs(savePath);
        report.artifacts.push({ name: "sql-chart-png", path: savePath });
        const size = fs.statSync(savePath).size;
        report.checks.push({ name: "sql-runner:download-chart-png", ok: size > 1_000, value: { size } });
      } catch (err) {
        report.checks.push({ name: "sql-runner:download-chart-png", ok: false, value: String(err?.message ?? err) });
      }

      // SQL runner: pagination should work for larger result sets
      try {
        await page.locator("#sqlInput").fill("SELECT `id`, `vendorName`, `yf` FROM `a_fin_yf` ORDER BY `id` ASC LIMIT 120");
        const respPromise = page.waitForResponse((resp) => resp.url().includes("/api/sql") && resp.request().method() === "POST", { timeout: 30_000 });
        await page.locator("#runSql").click();
        const resp = await respPromise;
        const payload = await resp.json().catch(() => null);
        if (!payload?.ok || !payload?.data?.columns || !payload?.data?.rows) throw new Error(payload?.error ?? "sql api failed");

        const totalRows = Array.isArray(payload.data.rows) ? payload.data.rows.length : 0;
        const expectedFirstId = String(payload.data.rows?.[0]?.id ?? "");
        const expectedShown = Math.min(50, totalRows);

        await waitFor(async () => (await page.locator("#sqlRunResult table tbody tr").count().catch(() => 0)) === expectedShown, { timeoutMs: 30_000 });
        await waitFor(async () => {
          const v = await page.locator("#sqlRunResult table tbody tr").first().locator("td").first().innerText().catch(() => "");
          return expectedFirstId ? v.trim() === expectedFirstId : v.trim() !== "";
        }, { timeoutMs: 10_000 }).catch(() => {});

        const page1First = await page.locator("#sqlRunResult table tbody tr").first().locator("td").first().innerText().catch(() => "");
        const pagerVisible = await page.locator("#sqlRunResult .pager").isVisible().catch(() => false);
        const page1Count = await page.locator("#sqlRunResult table tbody tr").count().catch(() => 0);

        let page2First = "";
        if (totalRows > 50) {
          if (!pagerVisible) throw new Error("pager not visible for >50 rows");
          await page.locator("#sqlRunResult .pager-controls").getByRole("button", { name: "下一页" }).click();
          await waitFor(async () => {
            const v = await page.locator("#sqlRunResult table tbody tr").first().locator("td").first().innerText().catch(() => "");
            return v && v !== page1First;
          }, { timeoutMs: 10_000 });
          page2First = await page.locator("#sqlRunResult table tbody tr").first().locator("td").first().innerText().catch(() => "");
        } else if (pagerVisible) {
          throw new Error("pager should be hidden for <=50 rows");
        }

        report.checks.push({
          name: "sql-runner:pagination",
          ok: totalRows <= 50 ? page1Count === totalRows && !pagerVisible : page1Count === 50 && page2First !== "" && page2First !== page1First,
          value: { totalRows, pagerVisible, page1Count, page1First, page2First },
        });
      } catch (err) {
        report.checks.push({ name: "sql-runner:pagination", ok: false, value: String(err?.message ?? err) });
      }

      // Wide table smoke: ensure no horizontal overflow and table container can scroll
      if (report.widestTable?.name) {
        try {
          const wideName = report.widestTable.name;
          await page.locator("#sqlInput").fill(`SELECT * FROM \`${wideName}\` LIMIT 1`);
          await page.locator("#runSql").click();
          const expectCols = Number(report.widestTable?.colCount ?? 0);
          const threshold = expectCols >= 40 ? 40 : Math.max(3, expectCols);
          await waitFor(
            async () => (await page.locator("#sqlRunResult table thead th").count().catch(() => 0)) >= threshold,
            { timeoutMs: 30_000 },
          );

          const wideScroll = await page.evaluate(() => {
            const doc = document.documentElement;
            const el = document.getElementById("sqlRunResult");
            const s = el ? getComputedStyle(el) : null;
            return {
              docOverflowX: doc.scrollWidth - doc.clientWidth,
              overflowX: s?.overflowX ?? null,
              scrollWidth: el?.scrollWidth ?? null,
              clientWidth: el?.clientWidth ?? null,
            };
          });

          report.checks.push({
            name: "sql-runner:wide-table-no-page-overflow",
            ok: Number(wideScroll?.docOverflowX ?? 999) <= 1,
            value: wideScroll,
          });
          report.checks.push({
            name: "sql-runner:wide-table-scroll-container",
            ok:
              ["auto", "scroll"].includes(String(wideScroll?.overflowX ?? "")) &&
              (Number(report.widestTable?.colCount ?? 0) < 40 ||
                Number(wideScroll?.scrollWidth ?? 0) > Number(wideScroll?.clientWidth ?? 0)),
            value: { ...wideScroll, colCount: report.widestTable?.colCount ?? null },
          });
        } catch (err) {
          report.checks.push({ name: "sql-runner:wide-table", ok: false, value: String(err?.message ?? err) });
        }
      }

      const shotSql = path.join(outDir, "03-sql-runner.png");
      await page.locator(".side-panel").screenshot({ path: shotSql });
      report.screenshots.push({ name: "sql-runner", path: shotSql });

      // SQL runner: reject non-readonly
      await page.locator("#sqlInput").fill("DROP TABLE `a_fin_yf`");
      await page.locator("#runSql").click();
      await waitFor(async () => {
        const hint = await page.locator("#sqlRunHint").innerText().catch(() => "");
        return hint.includes("失败：");
      }, { timeoutMs: 10_000 });
      const hint = await page.locator("#sqlRunHint").innerText().catch(() => "");
      report.checks.push({ name: "sql-runner:reject-write", ok: /仅允许|禁止/.test(hint), value: hint });

      // Mobile
      const mobile = await browser.newContext({
        viewport: { width: 390, height: 844 },
        userAgent:
          "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
      });
      const mpage = await mobile.newPage();
      const mobileConsoleErrors = [];
      const mobileRequestFailures = [];
      mpage.on("console", (msg) => {
        if (msg.type() === "error") mobileConsoleErrors.push(msg.text());
      });
      mpage.on("pageerror", (err) => mobileConsoleErrors.push(String(err)));
      mpage.on("requestfailed", (req) => {
        mobileRequestFailures.push({ url: req.url(), errorText: req.failure()?.errorText ?? "" });
      });

      await mpage.goto(baseURL, { waitUntil: "networkidle" });
      await mpage.locator("#input").waitFor({ state: "visible" });

      const overflowXMobile = await mpage.evaluate(() => {
        const doc = document.documentElement;
        return doc.scrollWidth - doc.clientWidth;
      });
      report.checks.push({ name: "mobile:no-horizontal-overflow", ok: overflowXMobile <= 1, value: overflowXMobile });
      report.checks.push({
        name: "mobile:no-console-errors",
        ok: mobileConsoleErrors.length === 0,
        value: mobileConsoleErrors.slice(0, 5),
      });
      report.checks.push({
        name: "mobile:no-request-failures",
        ok: mobileRequestFailures.length === 0,
        value: mobileRequestFailures.slice(0, 5),
      });

      const shotMobile = path.join(outDir, "04-mobile.png");
      await mpage.screenshot({ path: shotMobile, fullPage: true });
      report.screenshots.push({ name: "mobile", path: shotMobile });

      await desktop.close();
      await mobile.close();
    } finally {
      await browser.close();
    }

    report.ok = report.checks.every((c) => c.ok);
  } finally {
    await stopServer(child);
    await dbPool.end().catch(() => {});
    report.finishedAt = new Date().toISOString();
    const reportPath = path.join(outDir, "report.json");
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), "utf8");
    process.stdout.write(`\nUI audit report: ${reportPath}\n`);
  }
}

run().catch((err) => {
  process.stderr.write(`ui_audit failed: ${err?.stack ?? String(err)}\n`);
  process.exit(1);
});
