// 飞书 tenant_access_token：信源表同步与解读文档快照同步共用同一个应用身份。
import { credential } from "@aihot/backend/config";

export const FEISHU_API = "https://open.feishu.cn/open-apis";

let tokenCache: { token: string; expires: number } | null = null;

export async function tenantToken(options: { fetch?: typeof fetch } = {}): Promise<string> {
  if (tokenCache && tokenCache.expires > Date.now() + 60_000) return tokenCache.token;
  const appId = credential("integrations", "FEISHU_APP_ID") ?? credential("integrations", "FEISHU_LOGIN_APP_ID");
  const appSecret = credential("integrations", "FEISHU_APP_SECRET") ?? credential("integrations", "FEISHU_LOGIN_APP_SECRET");
  if (!appId || !appSecret) throw new Error("FEISHU_APP_ID / FEISHU_APP_SECRET 未配置");
  const doFetch = options.fetch ?? fetch;
  const res = await doFetch(`${FEISHU_API}/auth/v3/tenant_access_token/internal`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
    signal: AbortSignal.timeout(15_000),
  });
  const json = (await res.json()) as { code: number; msg?: string; tenant_access_token?: string; expire?: number };
  if (json.code !== 0 || !json.tenant_access_token) throw new Error(`飞书取 token 失败：${json.msg ?? json.code}`);
  tokenCache = { token: json.tenant_access_token, expires: Date.now() + (json.expire ?? 3600) * 1000 };
  return tokenCache.token;
}
