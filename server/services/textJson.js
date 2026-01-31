export function extractFirstJsonObject(text) {
  const src = String(text ?? "");
  const start = src.indexOf("{");
  if (start < 0) throw new Error("LLM 输出不包含 JSON 对象");

  let depth = 0;
  let inString = false;
  let stringQuote = null;
  let escaped = false;

  for (let i = start; i < src.length; i++) {
    const ch = src[i];

    if (inString) {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === "\\") {
        escaped = true;
        continue;
      }
      if (ch === stringQuote) {
        inString = false;
        stringQuote = null;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      inString = true;
      stringQuote = ch;
      continue;
    }

    if (ch === "{") depth += 1;
    if (ch === "}") depth -= 1;

    if (depth === 0) {
      const jsonText = src.slice(start, i + 1);
      try {
        return JSON.parse(jsonText);
      } catch (error) {
        throw new Error(`JSON 解析失败：${error?.message ?? String(error)}\n原文：${jsonText}`);
      }
    }
  }

  throw new Error("JSON 对象未闭合");
}

