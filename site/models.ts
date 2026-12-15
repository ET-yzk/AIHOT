// 这个站用哪些模型。框架自带一个 `default`：环境变量 LLM_BASE_URL / LLM_API_KEY / LLM_MODEL 指定的模型。
// 这里再列出具名的模型（每个用自己的地址和密钥环境变量），以及每一步默认用哪个；没写的步骤用 default。
// 部署时还可以用环境变量（PREFILTER_MODEL、SCORE_MODEL……）或后台的“模型与评测”页逐步改选。

import type { ModelPreset } from "@aihot/contracts/site-config";
export type { ModelPreset } from "@aihot/contracts/site-config";

/** 具名的模型示例（每个要配自己的密钥）。用不上可以删掉。 */
export const PRESETS: Record<string, ModelPreset> = {
  // GLM 5.3 Flash always reasons; the lowest effort keeps short structured tasks fast.
  "glm-5.3-flash": {
    service: "zhipu", model: "glm-5.3-flash", baseUrlEnv: "ZHIPU_BASE_URL", apiKeyEnv: "ZHIPU_API_KEY",
    extra: { thinking: { type: "enabled" }, reasoning_effort: "low" }, jsonMode: true, vision: true,
  },
  // The scorer's parameters for glm-5.3-flash: temperature 1 with high reasoning, up to 180 s per call.
  "glm-5.3-flash-selection": {
    service: "zhipu", model: "glm-5.3-flash", baseUrlEnv: "ZHIPU_BASE_URL", apiKeyEnv: "ZHIPU_API_KEY",
    extra: { thinking: { type: "enabled", clear_thinking: false }, reasoning_effort: "high", top_p: 0.95 }, jsonMode: true, vision: true,
    scoreCall: { temperature: 1, maxTokens: 65_536, timeoutMs: 180_000 },
  },
  // 兜底模型：跟主模型同一个 caret 网关（地址和密钥仍取 LLM_*，不新增环境变量）；
  // service 用 llm 桶，和 qwen4-core 的 deepseek 桶不同，fallbackModelFor 才会选中它。
  // 多模态 + 默认思考；fallbackFor 把每一步的 qwen4-core 主模型都指向它，
  // chatJson 只在主模型 outage 或结果 unknown 时切换。
  "deepseek-flash": {
    service: "llm", model: "deepseek-flash", baseUrlEnv: "LLM_BASE_URL", apiKeyEnv: "LLM_API_KEY",
    reasoningTokens: 4000, jsonMode: true, vision: true,
    fallbackFor: {
      prefilter: "qwen4-core", score: "qwen4-core", understand: "qwen4-core", summarize: "qwen4-core", wording: "qwen4-core",
      structure: "qwen4-core", group: "qwen4-core", groupReview: "qwen4-core", digest: "qwen4-core", report: "qwen4-core",
      translate: "qwen4-core", feedback: "qwen4-core",
    },
  },
  // 保留的具名预设：跟部署同一个 caret 网关（地址和密钥仍取 LLM_*）。当前线上主模型是
  // qwen4-core，这个预设供后台“模型与评测”页按名选用；reasoningTokens 只在换回限额模式时起作用
  // （线上 LLM_UNLIMITED_MAX_TOKENS=true，额度交给提供方）。
  "deepseek-v4-flash-high": {
    service: "deepseek", model: "deepseek-v4-flash-high", baseUrlEnv: "LLM_BASE_URL", apiKeyEnv: "LLM_API_KEY",
    reasoningTokens: 32000, jsonMode: true,
  },
  "qwen3.7-flash": {
    service: "dashscope", model: "qwen3.7-flash", baseUrlEnv: "DASHSCOPE_BASE_URL", apiKeyEnv: "DASHSCOPE_API_KEY",
    extra: { enable_thinking: false }, jsonMode: true,
  },
  "qwen3.8-flash": {
    service: "dashscope", model: "qwen3.8-flash", baseUrlEnv: "DASHSCOPE_BASE_URL", apiKeyEnv: "DASHSCOPE_API_KEY",
    extra: { enable_thinking: false }, jsonMode: true,
  },
  // 主模型：跟部署同一个 caret 网关（地址和密钥仍取 LLM_*，不新增环境变量）；
  // service 复用 deepseek 桶。qwen4-core 支持多模态输入（384K 上下文，默认 high 思考；
  // 要更快或更省可换 qwen4-core-low / qwen4-core-nothink / qwen4-core-xhigh）。
  // 声明 vision 表示它接得住带图的请求；reasoningTokens 只在换回限额模式时起作用
  // （线上 LLM_UNLIMITED_MAX_TOKENS=true，额度交给提供方）。
  "qwen4-core": {
    service: "deepseek", model: "qwen4-core", baseUrlEnv: "LLM_BASE_URL", apiKeyEnv: "LLM_API_KEY",
    reasoningTokens: 4000, jsonMode: true, vision: true,
  },
  "mimo-v2.6-flash": {
    service: "mimo", model: "mimo-v2.6-flash", baseUrlEnv: "XIAOMI_MIMO_BASE_URL", apiKeyEnv: "XIAOMI_MIMO_API_KEY",
    extra: { thinking: { type: "disabled" } }, jsonMode: true,
  },
  "qwen3-vl-flash": {
    service: "dashscope", model: "qwen3-vl-flash", baseUrlEnv: "DASHSCOPE_BASE_URL", apiKeyEnv: "DASHSCOPE_API_KEY",
    extra: { enable_thinking: false }, jsonMode: false, vision: true,
  },
};

/**
 * 每一步默认用 qwen4-core；兜底由 deepseek-flash 的 fallbackFor 提供。
 * 部署时还可以用环境变量（PREFILTER_MODEL、SCORE_MODEL……）或后台“模型与评测”页逐步改选。
 */
export const DEFAULTS: Record<string, string> = {
  prefilter: "qwen4-core",
  score: "qwen4-core",
  understand: "qwen4-core",
  summarize: "qwen4-core",
  wording: "qwen4-core",
  structure: "qwen4-core",
  group: "qwen4-core",
  groupReview: "qwen4-core",
  digest: "qwen4-core",
  report: "qwen4-core",
  translate: "qwen4-core",
  feedback: "qwen4-core",
};
