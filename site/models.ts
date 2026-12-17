// 这个站用哪些模型。框架自带一个 `default`：环境变量 LLM_BASE_URL / LLM_API_KEY / LLM_MODEL 指定的模型。
// 这个文件管模型身份（service、model、网关和密钥的环境变量名、调用参数）和每一步的主备；
// .env 只放网关地址、密钥和部署开关，后台“模型与评测”页仍可按步骤改选（覆盖这里的默认）。
// 没在 ROUTES 里写的步骤用 default；每步只写一处：DEFAULTS 和每个预设的 fallbackFor 都由它生成。

import type { ModelPreset } from "@aihot/contracts/site-config";
export type { ModelPreset } from "@aihot/contracts/site-config";

/** 具名的模型。用不上可以删掉；删了被 ROUTES 引用的名字会在文件末尾的自检里报错。 */
const PRESET_DEFS: Record<string, ModelPreset> = {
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
  // 备用模型：跟主模型同一个 caret 网关（地址和密钥仍取 LLM_*，不新增环境变量）；
  // service 用 llm 桶，和 qwen4-core 的 deepseek 桶不同，框架才会把它当备用（熔断按 service 记，
  // 同一个桶在主模型被暂停时也会一起暂停）。fallbackFor 由下面的 ROUTES 生成。
  "deepseek-flash": {
    service: "llm", model: "deepseek-flash", baseUrlEnv: "LLM_BASE_URL", apiKeyEnv: "LLM_API_KEY",
    reasoningTokens: 4000, jsonMode: true, vision: true,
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

export interface ModelRoute {
  model: string;
  /** 具名预设；只在当前主模型就是这里的 model 时接替（框架按 fallbackFor 与 service 桶判断）。 */
  fallback?: string;
}

/**
 * 每一步的主模型和备用，唯一要改的地方。主模型可以是上面的预设名或 default，备用必须是具名预设。
 * 生成的 DEFAULTS 供框架选每步默认模型；生成的 fallbackFor 让框架在主模型 outage/unknown 时切备用。
 */
export const ROUTES: Record<string, ModelRoute> = {
  prefilter: { model: "qwen4-core", fallback: "deepseek-flash" },
  score: { model: "qwen4-core", fallback: "deepseek-flash" },
  understand: { model: "qwen4-core", fallback: "deepseek-flash" },
  summarize: { model: "qwen4-core", fallback: "deepseek-flash" },
  wording: { model: "qwen4-core", fallback: "deepseek-flash" },
  structure: { model: "qwen4-core", fallback: "deepseek-flash" },
  group: { model: "qwen4-core", fallback: "deepseek-flash" },
  groupReview: { model: "qwen4-core", fallback: "deepseek-flash" },
  digest: { model: "qwen4-core", fallback: "deepseek-flash" },
  report: { model: "qwen4-core", fallback: "deepseek-flash" },
  translate: { model: "qwen4-core", fallback: "deepseek-flash" },
  feedback: { model: "qwen4-core", fallback: "deepseek-flash" },
};

// 写错的配置在 import 时就失败（API、worker、测试和脚本都会先经过这里），不用等到某次调用。
// 用 hasOwn：toString、__proto__ 这类原型键不能被当成已注册的预设。
const hasPreset = (name: string) => Object.hasOwn(PRESET_DEFS, name);
for (const [step, route] of Object.entries(ROUTES)) {
  if (route.model !== "default" && !hasPreset(route.model)) {
    throw new Error(`site/models.ts: ROUTES.${step}.model names unknown preset "${route.model}"`);
  }
  if (route.fallback === "default") {
    throw new Error(`site/models.ts: ROUTES.${step}.fallback cannot be "default": a fallback must name a preset`);
  }
  if (route.fallback && !hasPreset(route.fallback)) {
    throw new Error(`site/models.ts: ROUTES.${step}.fallback names unknown preset "${route.fallback}"`);
  }
  if (route.fallback === route.model) {
    throw new Error(`site/models.ts: ROUTES.${step} fallback must differ from model`);
  }
  const primary = route.model === "default" ? undefined : PRESET_DEFS[route.model];
  const backup = route.fallback ? PRESET_DEFS[route.fallback] : undefined;
  if (primary && backup && primary.service === backup.service) {
    throw new Error(`site/models.ts: ROUTES.${step} fallback ${route.fallback} shares service "${backup.service}" with ${route.model}; the circuit breaker is per service, so a fallback needs its own bucket`);
  }
}
for (const [key, preset] of Object.entries(PRESET_DEFS)) {
  if (!preset.model) throw new Error(`site/models.ts: preset ${key} has an empty model`);
  for (const env of [preset.baseUrlEnv, preset.apiKeyEnv]) {
    if (!/^[A-Z][A-Z0-9_]*$/.test(env)) throw new Error(`site/models.ts: preset ${key} names an invalid environment variable "${env}"`);
  }
}

/** 具名模型（含由 ROUTES 生成的 fallbackFor）。 */
export const PRESETS: Record<string, ModelPreset> = Object.fromEntries(
  Object.entries(PRESET_DEFS).map(([key, preset]): [string, ModelPreset] => {
    const steps = Object.entries(ROUTES).filter(([, route]) => route.fallback === key);
    return steps.length
      ? [key, { ...preset, fallbackFor: Object.fromEntries(steps.map(([step, route]) => [step, route.model])) }]
      : [key, preset];
  }),
);

/**
 * 每一步默认用的模型，由 ROUTES 生成。
 * 部署时还可以用环境变量（PREFILTER_MODEL、SCORE_MODEL……）或后台“模型与评测”页逐步改选。
 */
export const DEFAULTS: Record<string, string> = Object.fromEntries(
  Object.entries(ROUTES).map(([step, route]) => [step, route.model]),
);
