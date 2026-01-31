const FORBIDDEN = [
  "insert",
  "update",
  "delete",
  "drop",
  "alter",
  "truncate",
  "create",
  "replace",
  "grant",
  "revoke",
  "commit",
  "rollback",
  "set",
  "use",
];

export function normalizeSql(sql) {
  let s = String(sql ?? "").trim();
  if (!s) return "";
  if (s.startsWith("```")) {
    s = s.replace(/^```[a-zA-Z]*\n?/, "").replace(/```$/, "").trim();
  }
  s = s.replace(/;+\s*$/, "").trim();
  return s;
}

export function assertReadOnlySql(sql) {
  const s = normalizeSql(sql);
  if (!s) throw new Error("SQL 为空");

  const firstWord = s.slice(0, 20).trimStart().toLowerCase();
  if (!(firstWord.startsWith("select") || firstWord.startsWith("with"))) {
    throw new Error("仅允许 SELECT / WITH 只读查询");
  }

  // 单条语句（允许末尾一个分号已被剥离）
  if (s.includes(";")) throw new Error("检测到多条 SQL 语句（不允许）");

  const lower = s.toLowerCase();
  for (const kw of FORBIDDEN) {
    if (new RegExp(`\\b${kw}\\b`, "i").test(lower)) {
      throw new Error(`SQL 包含禁止关键字：${kw}`);
    }
  }

  return s;
}

export function ensureLimit(sql, limit = 200) {
  const s = normalizeSql(sql);
  if (!s) return s;
  if (/\blimit\b/i.test(s)) return s;
  return `${s}\nLIMIT ${Number(limit)}`;
}

