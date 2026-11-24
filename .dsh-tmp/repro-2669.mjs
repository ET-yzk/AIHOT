import { readFileSync } from "node:fs";
const { system, user } = JSON.parse(readFileSync(new URL("./prompt-2669.json", import.meta.url), "utf8"));
const base = (process.env.LLM_BASE_URL ?? "").replace(/\/$/, "");
const maxTokens = Number(process.env.MAX_TOKENS ?? 33200);
const body = {
  model: process.env.MODEL ?? "deepseek-v4-flash-high",
  messages: [
    { role: "system", content: system },
    { role: "user", content: user },
  ],
  temperature: 0.2,
  response_format: { type: "json_object" },
  ...(process.env.NO_MAX_TOKENS ? {} : { max_tokens: maxTokens }),
  ...(process.env.THINKING === "disabled" ? { thinking: { type: "disabled" } } : {}),
};
console.log("POST", base + "/chat/completions", "model", body.model, "max_tokens", body.max_tokens ?? "(omitted)");
const started = Date.now();
const res = await fetch(base + "/chat/completions", {
  method: "POST",
  headers: { "content-type": "application/json", authorization: `Bearer ${process.env.LLM_API_KEY}` },
  body: JSON.stringify(body),
  signal: AbortSignal.timeout(600000),
});
const text = await res.text();
console.log("status", res.status, "latency_ms", Date.now() - started);
try {
  const j = JSON.parse(text);
  const choice = j.choices?.[0];
  console.log("finish_reason", choice?.finish_reason);
  console.log("usage", JSON.stringify(j.usage));
  console.log("content", (choice?.message?.content ?? "").slice(0, 2000));
} catch {
  console.log(text.slice(0, 2000));
}
