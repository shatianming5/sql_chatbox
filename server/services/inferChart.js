function isFiniteNumber(n) {
  return typeof n === "number" && Number.isFinite(n);
}

function toNumber(v) {
  if (isFiniteNumber(v)) return v;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function looksLikeDateString(v) {
  if (typeof v !== "string") return false;
  return /^\d{4}-\d{2}-\d{2}/.test(v) || /^\d{4}\/\d{2}\/\d{2}/.test(v);
}

function isLikelyIdColumn(name) {
  const n = String(name ?? "").toLowerCase();
  return n === "id" || n.endsWith("_id") || n.endsWith("id");
}

export function inferChart({ columns, rows }) {
  if (!Array.isArray(columns) || columns.length < 2) return { type: "none" };
  if (!Array.isArray(rows) || rows.length === 0) return { type: "none" };

  const numeric = [];
  for (const col of columns) {
    let ok = 0;
    let seen = 0;
    for (const r of rows.slice(0, 50)) {
      const n = toNumber(r?.[col]);
      if (n === null) continue;
      ok += 1;
      seen += 1;
      if (seen >= 10) break;
    }
    if (ok >= 3) numeric.push(col);
  }

  if (numeric.length === 0) return { type: "none" };

  const xKey = columns.find((c) => !numeric.includes(c)) ?? columns[0];
  const measures = numeric.filter((c) => !isLikelyIdColumn(c));
  const preferred = measures.length ? measures : numeric;
  const yKey = preferred[0] === xKey ? preferred[1] : preferred[0];
  if (!yKey) return { type: "none" };

  const type = looksLikeDateString(rows?.[0]?.[xKey]) ? "line" : "bar";
  return {
    type,
    xKey,
    yKey,
    title: `${xKey} vs ${yKey}`,
  };
}
