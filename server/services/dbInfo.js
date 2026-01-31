import { getPool } from "./mysql.js";

export async function getDbInfo() {
  const pool = getPool();
  const [rows] = await pool.query("SELECT VERSION() AS version");
  const version = rows?.[0]?.version ?? null;

  const [rows2] = await pool.query("SELECT DATABASE() AS db");
  const database = rows2?.[0]?.db ?? null;
  return { version, database };
}
