import { getPool } from "./mysql.js";

let cachedTableNames = null;
let cachedTableMeta = null;
const cachedColumnsByTable = new Map();

export async function getDatabaseName() {
  const database = process.env.MYSQL_DATABASE ?? "project-luotai";
  if (!String(database).trim()) throw new Error("MYSQL_DATABASE 未设置");
  // 触发一次连接，便于尽早报错（例如账号/权限问题）
  const pool = getPool();
  await pool.query("SELECT 1");
  return database;
}

export async function getAllTables() {
  if (cachedTableNames && cachedTableMeta) {
    return { tableNames: cachedTableNames, tableMeta: cachedTableMeta };
  }

  const pool = getPool();
  const database = await getDatabaseName();
  const [rows] = await pool.query(
    `
      SELECT
        TABLE_NAME AS tableName,
        TABLE_COMMENT AS tableComment
      FROM INFORMATION_SCHEMA.TABLES
      WHERE TABLE_SCHEMA = ?
      ORDER BY TABLE_NAME
    `,
    [database],
  );

  const tableNames = rows.map((r) => r.tableName);
  const tableMeta = new Map(rows.map((r) => [r.tableName, { comment: r.tableComment ?? "" }]));

  cachedTableNames = tableNames;
  cachedTableMeta = tableMeta;
  return { tableNames, tableMeta };
}

export async function getColumnsForTables(tableNames) {
  const missing = tableNames.filter((t) => !cachedColumnsByTable.has(t));
  if (missing.length === 0) return new Map([...cachedColumnsByTable.entries()].filter(([k]) => tableNames.includes(k)));

  const pool = getPool();
  const database = await getDatabaseName();
  const [rows] = await pool.query(
    `
      SELECT
        TABLE_NAME AS tableName,
        COLUMN_NAME AS columnName,
        COLUMN_TYPE AS columnType,
        IS_NULLABLE AS isNullable,
        COLUMN_KEY AS columnKey,
        EXTRA AS extra,
        COLUMN_COMMENT AS columnComment
      FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_SCHEMA = ?
        AND TABLE_NAME IN (?)
      ORDER BY TABLE_NAME, ORDINAL_POSITION
    `,
    [database, missing],
  );

  const byTable = new Map();
  for (const row of rows) {
    const list = byTable.get(row.tableName) ?? [];
    list.push({
      name: row.columnName,
      type: row.columnType,
      nullable: row.isNullable === "YES",
      key: row.columnKey ?? "",
      extra: row.extra ?? "",
      comment: row.columnComment ?? "",
    });
    byTable.set(row.tableName, list);
  }

  for (const t of missing) {
    cachedColumnsByTable.set(t, byTable.get(t) ?? []);
  }

  return new Map([...cachedColumnsByTable.entries()].filter(([k]) => tableNames.includes(k)));
}

export function formatSchemaForPrompt({ tables, tableMeta, columnsByTable, maxColumnsPerTable = 40 }) {
  const lines = [];
  for (const tableName of tables) {
    const meta = tableMeta?.get(tableName);
    const comment = meta?.comment ? `  # ${meta.comment}` : "";
    lines.push(`TABLE \`${tableName}\`${comment}`);

    const cols = columnsByTable?.get(tableName) ?? [];
    const shown = cols.slice(0, maxColumnsPerTable);
    for (const c of shown) {
      const parts = [
        `- \`${c.name}\` ${c.type}`,
        c.nullable ? "NULL" : "NOT NULL",
        c.key ? c.key : null,
        c.extra ? c.extra : null,
        c.comment ? `# ${c.comment}` : null,
      ].filter(Boolean);
      lines.push(`  ${parts.join(" ")}`);
    }
    if (cols.length > shown.length) {
      lines.push(`  ... (${cols.length - shown.length} more columns)`);
    }
    lines.push("");
  }

  return lines.join("\n").trim();
}
