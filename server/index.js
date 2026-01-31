import "dotenv/config";

import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { chatWithDb } from "./service/chatWithDb.js";
import { getDbInfo } from "./services/dbInfo.js";
import { getChatModel } from "./services/llm.js";
import { getAllTables, getColumnsForTables, getDatabaseName } from "./services/schemaCache.js";
import { getPool } from "./services/mysql.js";
import { assertReadOnlySql, ensureLimit, normalizeSql } from "./services/sqlSafety.js";
import { inferChart } from "./services/inferChart.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();

app.use(express.json({ limit: "1mb" }));

// Allow the frontend to be hosted on a different origin (e.g. file:// or another dev server).
// We keep it scoped to /api to avoid changing static asset caching semantics.
app.use("/api", (req, res, next) => {
  const origin = req.headers.origin;
  if (origin) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  }
  if (req.method === "OPTIONS") return res.status(204).end();
  return next();
});

app.use(express.static(path.join(__dirname, "..", "public")));

app.get("/api/health", async (req, res) => {
  try {
    const info = await getDbInfo();
    res.json({
      ok: true,
      db: info,
      llm: {
        model: getChatModel(),
        baseURL: process.env.OPENAI_API_BASE ?? "https://api.openai.com/v1",
      },
    });
  } catch (error) {
    res.status(500).json({ ok: false, error: String(error?.message ?? error) });
  }
});

app.get("/api/schema/tables", async (req, res) => {
  try {
    const database = await getDatabaseName();
    const { tableNames, tableMeta } = await getAllTables();
    const tables = tableNames.map((name) => ({
      name,
      comment: tableMeta.get(name)?.comment ?? "",
    }));
    res.json({ ok: true, database, tables });
  } catch (error) {
    res.status(500).json({ ok: false, error: String(error?.message ?? error) });
  }
});

app.get("/api/schema/table/:name", async (req, res) => {
  try {
    const name = String(req.params?.name ?? "").trim();
    if (!name) return res.status(400).json({ ok: false, error: "缺少表名" });

    const { tableNames, tableMeta } = await getAllTables();
    if (!tableNames.includes(name)) return res.status(404).json({ ok: false, error: "表不存在" });

    const columnsByTable = await getColumnsForTables([name]);
    const columns = columnsByTable.get(name) ?? [];
    const comment = tableMeta.get(name)?.comment ?? "";

    res.json({ ok: true, table: { name, comment }, columns });
  } catch (error) {
    res.status(500).json({ ok: false, error: String(error?.message ?? error) });
  }
});

app.post("/api/sql", async (req, res) => {
  try {
    const sql = String(req.body?.sql ?? "").trim();
    if (!sql) return res.status(400).json({ ok: false, error: "sql 不能为空" });

    const safeSql = ensureLimit(assertReadOnlySql(sql), 200);
    const pool = getPool();

    const [resultRows, fields] = await pool.query(safeSql);
    const rows = Array.isArray(resultRows) ? resultRows.slice(0, 200) : [];
    const columns = Array.isArray(fields) ? fields.map((f) => f.name) : rows[0] ? Object.keys(rows[0]) : [];
    const chart = inferChart({ columns, rows });

    res.json({
      ok: true,
      sql: safeSql,
      data: { columns, rows },
      chart,
    });
  } catch (error) {
    // 这里不使用 4xx，避免浏览器控制台出现 “Failed to load resource …” 的噪音；
    // 前端统一通过 `{ ok: false }` 做用户可读错误提示。
    res.json({ ok: false, error: String(error?.message ?? error), sql: normalizeSql(req.body?.sql) });
  }
});

app.post("/api/chat", async (req, res) => {
  try {
    const message = String(req.body?.message ?? "").trim();
    const history = Array.isArray(req.body?.history) ? req.body.history : [];
    if (!message) return res.status(400).json({ ok: false, error: "message 不能为空" });

    const result = await chatWithDb({ message, history });
    res.json({ ok: true, ...result });
  } catch (error) {
    res.status(500).json({ ok: false, error: String(error?.message ?? error) });
  }
});

app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "..", "public", "index.html"));
});

const port = Number(process.env.PORT ?? 3000);
const server = app.listen(port, () => {
  const address = server.address();
  const actualPort = typeof address === "object" && address ? address.port : port;
  // eslint-disable-next-line no-console
  console.log(`SQL Chatbox running: http://localhost:${actualPort}`);
});
