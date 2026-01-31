import OpenAI from "openai";

import { extractFirstJsonObject } from "./textJson.js";

let client = null;

export function getOpenAIClient() {
  if (client) return client;

  const baseURL = process.env.OPENAI_API_BASE ?? "https://api.openai.com/v1";
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error("缺少 OPENAI_API_KEY（请在 .env 中配置）");

  client = new OpenAI({ baseURL, apiKey });
  return client;
}

export function getChatModel() {
  return process.env.CHAT_MODEL ?? "gpt-4o-mini";
}

export async function llmText({ messages, temperature = 0.2 }) {
  const c = getOpenAIClient();
  const model = getChatModel();

  const resp = await c.chat.completions.create({
    model,
    messages,
    temperature,
  });

  const text = resp.choices?.[0]?.message?.content ?? "";
  return String(text);
}

export async function llmJson({ messages, temperature = 0.1 }) {
  const text = await llmText({ messages, temperature });
  return extractFirstJsonObject(text);
}

