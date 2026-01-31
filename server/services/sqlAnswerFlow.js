import { getPool } from "./mysql.js";
import { getAllTables, getColumnsForTables, formatSchemaForPrompt } from "./schemaCache.js";
import { llmJson, llmText } from "./llm.js";
import { assertReadOnlySql, ensureLimit, normalizeSql } from "./sqlSafety.js";
import { inferChart } from "./inferChart.js";

function compactHistory(history, maxItems = 6) {
  if (!Array.isArray(history)) return [];
  const filtered = history
    .filter((m) => m && typeof m === "object" && typeof m.role === "string" && typeof m.content === "string")
    .slice(-maxItems);
  return filtered.map((m) => ({ role: m.role, content: m.content }));
}

async function pickRelevantTables({ question, tableNames, tableMeta }) {
  const lines = tableNames.map((t) => {
    const c = tableMeta.get(t)?.comment ?? "";
    return c ? `${t} - ${c}` : t;
  });

  const prompt = [
    {
      role: "system",
      content:
        "你是资深数据分析师。给你一个用户问题和 MySQL 表清单（含少量注释）。请选择最相关的表名（最多 8 个），表名必须完全匹配清单。只输出严格 JSON：{\"relevant_tables\":[\"...\"]}。",
    },
    {
      role: "user",
      content: `用户问题：${question}\n\n表清单：\n${lines.join("\n")}`,
    },
  ];

  const obj = await llmJson({ messages: prompt, temperature: 0.1 });
  const picked = Array.isArray(obj?.relevant_tables) ? obj.relevant_tables.map(String) : [];
  const uniq = [...new Set(picked)].filter((t) => tableNames.includes(t)).slice(0, 8);
  return uniq.length ? uniq : tableNames.slice(0, 5);
}

async function generateSql({ question, schemaText }) {
  const prompt = [
    {
      role: "system",
      content:
        "你是资深 MySQL 数据分析师。你将获得用户问题与相关表结构。请生成 1 条只读 SQL（SELECT 或 WITH...SELECT）。禁止任何写操作/DDL。只允许使用给定的表/字段名（不要臆造）。所有表名/字段名都用反引号包裹。默认加 LIMIT 200（除非用户明确要求全部）。只输出严格 JSON：{\"sql\":\"...\",\"notes\":\"...\"}；若无法通过数据库回答：{\"sql\":null,\"notes\":\"...\"}。",
    },
    { role: "user", content: `用户问题：${question}\n\n相关表结构：\n${schemaText}` },
  ];

  const obj = await llmJson({ messages: prompt, temperature: 0.1 });
  const sql = obj?.sql === null ? null : String(obj?.sql ?? "").trim();
  return { sql, notes: String(obj?.notes ?? "") };
}

async function summarizeResult({ question, sql, columns, rows, truncated }) {
  const sample = rows.slice(0, 20);
  const prompt = [
    {
      role: "system",
      content:
        "你是企业数据分析助理。根据用户问题、执行的 SQL 以及查询结果（表格数据）给出中文总结。\n\n要求：\n- 不要编造不存在的数据。\n- 不要猜测字段缩写/业务含义（若无法确定，仅按字段名与数值/分布描述）。\n- 不要输出 Markdown 表格，不要复述整表/逐行数据（表格会在右侧单独展示）。\n- 建议用 3~8 条要点总结（Markdown 列表）。\n- 结果为空时说明可能原因并给出下一步建议。\n\n只输出严格 JSON：{\"answer_md\":\"...\"}。",
    },
    {
      role: "user",
      content: [
        `用户问题：${question}`,
        `SQL：${sql}`,
        `列：${JSON.stringify(columns)}`,
        `行数：${rows.length}${truncated ? "（已截断展示）" : ""}`,
        `示例前 20 行 JSON：${JSON.stringify(sample)}`,
      ].join("\n"),
    },
  ];

  const obj = await llmJson({ messages: prompt, temperature: 0.2 });
  const md = String(obj?.answer_md ?? "").trim();
  return stripMarkdownTables(md);
}

function stripMarkdownTables(md) {
  const text = String(md ?? "").trim();
  if (!text) return "";

  const lines = text.split(/\r?\n/);
  const out = [];
  let insertedHint = false;

  const isSeparator = (line) =>
    /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(String(line ?? ""));
  const isHeader = (line) => {
    const s = String(line ?? "");
    return s.includes("|") && s.replace(/\|/g, "").trim().length > 0;
  };
  const isTableRow = (line) => {
    const s = String(line ?? "").trim();
    if (!s) return false;
    // Conservative: markdown table rows usually contain at least one | and are not list items.
    return s.includes("|") && !/^\s*[-*+]\s+/.test(s);
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const next = lines[i + 1];

    if (isHeader(line) && isSeparator(next)) {
      // Skip header + separator + subsequent table rows
      i += 2;
      while (i < lines.length && isTableRow(lines[i])) i++;
      i -= 1;
      if (!insertedHint) {
        out.push("（表格数据已在右侧“表格”区域展示）");
        insertedHint = true;
      }
      continue;
    }

    out.push(line);
  }

  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

async function repairSql({ question, schemaText, previousSql, errorMessage }) {
  const prompt = [
    {
      role: "system",
      content:
        "你是 MySQL 专家。给你用户问题、表结构、上一次生成的 SQL 和报错信息。请修复 SQL 让其可执行且只读（SELECT/WITH）。不要使用未提供的表/字段名。所有标识符用反引号。只输出严格 JSON：{\"sql\":\"...\"}；若无法修复：{\"sql\":null}。",
    },
    {
      role: "user",
      content: [
        `用户问题：${question}`,
        `上一次 SQL：${previousSql}`,
        `报错：${errorMessage}`,
        `相关表结构：\n${schemaText}`,
      ].join("\n"),
    },
  ];

  const obj = await llmJson({ messages: prompt, temperature: 0.1 });
  const sql = obj?.sql === null ? null : String(obj?.sql ?? "").trim();
  return sql;
}

export async function runSqlAnswerFlow({ question, history }) {
  const pool = getPool();
  const { tableNames, tableMeta } = await getAllTables();

  const relevantTables = await pickRelevantTables({ question, tableNames, tableMeta });
  const meta = { relevantTables };
  const columnsByTable = await getColumnsForTables(relevantTables);
  const schemaText = formatSchemaForPrompt({ tables: relevantTables, tableMeta, columnsByTable });

  const { sql: rawSql, notes } = await generateSql({ question, schemaText });
  if (!rawSql) {
    const generic = await llmText({
      messages: [
        {
          role: "system",
          content: "你是一个中文助手。用户问题无法从数据库回答时，用中文进行普通对话回答，简洁直接。",
        },
        ...compactHistory(history),
        { role: "user", content: question },
      ],
      temperature: 0.4,
    });

    return {
      answerText: generic || notes || "这个问题不太适合用数据库回答。",
      sql: null,
      rows: null,
      columns: null,
      chart: { type: "none" },
      meta: { ...meta, notes },
    };
  }

  const safeSql = ensureLimit(assertReadOnlySql(rawSql), 200);

  let rows = [];
  let columns = [];
  try {
    const [resultRows, fields] = await pool.query(safeSql);
    rows = Array.isArray(resultRows) ? resultRows : [];
    columns = Array.isArray(fields) ? fields.map((f) => f.name) : rows[0] ? Object.keys(rows[0]) : [];
  } catch (error) {
    const errText = String(error?.message ?? error);

    // 自动修复一次（尽量提高可用性）
    try {
      const fixed = await repairSql({
        question,
        schemaText,
        previousSql: normalizeSql(rawSql),
        errorMessage: errText.slice(0, 500),
      });
      if (fixed) {
        const safeFixed = ensureLimit(assertReadOnlySql(fixed), 200);
        const [resultRows, fields] = await pool.query(safeFixed);
        rows = Array.isArray(resultRows) ? resultRows : [];
        columns = Array.isArray(fields) ? fields.map((f) => f.name) : rows[0] ? Object.keys(rows[0]) : [];
        // 继续走后续总结/图表逻辑
        return finalize({ question, sql: safeFixed, rows, columns, meta: { ...meta, notes } });
      }
    } catch {
      // ignore and fall back
    }

    const fallback = `SQL 执行失败：${errText}\n\n生成的 SQL：\n${normalizeSql(rawSql)}`;
    return {
      answerText: fallback,
      sql: normalizeSql(rawSql),
      rows: null,
      columns: null,
      chart: { type: "none" },
      meta: { ...meta, notes },
    };
  }

  return finalize({ question, sql: safeSql, rows, columns, meta: { ...meta, notes } });
}

async function finalize({ question, sql, rows, columns, meta }) {
  const truncated = rows.length > 200;
  const shownRows = rows.slice(0, 200);

  let answerText = "";
  try {
    answerText = await summarizeResult({
      question,
      sql,
      columns,
      rows: shownRows,
      truncated,
    });
  } catch {
    answerText = `已执行查询并返回 ${shownRows.length} 行结果。`;
  }

  const chart = inferChart({ columns, rows: shownRows });

  return { answerText, sql, rows: shownRows, columns, chart, meta };
}
