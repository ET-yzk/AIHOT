// The module's backend: read endpoints and the six-hourly sync (docs/implement/source-table/03 §4).
// Reads come from source_table_rows / source_table_docs / source_table_doc_assets only; the sync is
// the one place that talks to Feishu.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { config } from "@aihot/backend/config";
import type { ServerModule } from "@aihot/backend/modules";
import { sourceTableAdmin } from "./admin.ts";
import { listRows, loadInterpretation, loadMedia, loadRow, type InterpretationKind, type ListQuery, type PageSize } from "./read.ts";
import { REFRESH_QUEUE } from "./refresh.ts";
import { effectiveCronForScheduler } from "./schedule.ts";
import { syncSourceTable } from "./sync.ts";

const CACHE = "public, max-age=60, stale-while-revalidate=300";
const MEDIA_CACHE = "public, max-age=31536000, immutable";

function problem(reply: FastifyReply, status: number, message: string) {
  return reply.code(status).type("application/json").send({ error: message });
}

/** One value or repeated values (`?region=中国&region=美国`). */
function values(input: unknown): string[] {
  if (typeof input === "string") return input === "" ? [] : [input];
  if (Array.isArray(input)) return input.filter((v): v is string => typeof v === "string" && v !== "");
  return [];
}

function one(input: unknown): string | undefined {
  const [first] = values(input);
  return first;
}

function allowed(value: string | undefined, allowed: readonly string[]): string | undefined {
  return value && allowed.includes(value) ? value : undefined;
}

export function queryOf(request: FastifyRequest): ListQuery {
  const q = request.query as Record<string, unknown>;
  const page = Number.parseInt(one(q.page) ?? "1", 10);
  const pageSize = Number.parseInt(one(q.size) ?? one(q.pageSize) ?? "", 10);
  return {
    q: one(q.q)?.slice(0, 120),
    region: values(q.region),
    lifecycle: values(q.lifecycle),
    vehicleClass: values(q.vehicle).filter((value) => value !== "all"),
    businessCategory: values(q.business ?? q.category),
    certType: values(q.cert),
    archived: values(q.archived),
    subscription: values(q.subscription),
    group: allowed(one(q.group), ["incabin", "exterior", "infosec", "functional", "all"]),
    market: values(q.market).filter((value) => value === "cn" || value === "overseas"),
    interpretation: allowed(one(q.interpretation), ["none", "ai", "human"]),
    sort: one(q.sort),
    page: Number.isFinite(page) ? page : 1,
    pageSize: Number.isFinite(pageSize) ? (pageSize as PageSize) : undefined,
  };
}

function registerRoutes(app: FastifyInstance) {
  app.get("/api/site/source-table", async (request, reply) => {
    reply.header("cache-control", CACHE);
    return reply.send(await listRows(queryOf(request)));
  });

  app.get("/api/site/source-table/media/:token", async (request, reply) => {
    const token = (request.params as { token?: string }).token ?? "";
    const asset = await loadMedia(token);
    if (!asset) return problem(reply, 404, "图片不存在");
    reply.header("cache-control", MEDIA_CACHE);
    reply.header("x-content-type-options", "nosniff");
    return reply.type(asset.contentType).send(asset.body);
  });

  app.get("/api/site/source-table/:slug/interpretation/:kind", async (request, reply) => {
    const params = request.params as { slug?: string; kind?: string };
    if (params.kind !== "regulation" && params.kind !== "business") return problem(reply, 404, "没有这类解读");
    const data = await loadInterpretation(params.slug ?? "", params.kind as InterpretationKind);
    if (!data) return problem(reply, 404, "没有这条法规");
    reply.header("cache-control", CACHE);
    return reply.send(data);
  });

  app.get("/api/site/source-table/:slug", async (request, reply) => {
    const slug = (request.params as { slug?: string }).slug ?? "";
    const row = await loadRow(slug);
    if (!row) return problem(reply, 404, "没有这条法规");
    reply.header("cache-control", CACHE);
    return reply.send(row);
  });
}

export default {
  name: "source-table",
  http: registerRoutes,
  queues: [REFRESH_QUEUE],
  sourceTableAdmin,
  schedules: [
    {
      name: "source-table.sync",
      cron: config.sourceTableSyncCron,
      // Effective cron is read every tick from settings['source_table.schedule'] (admin) or the env
      // default; null (paused or deployment-level disabled) stops automatic runs without restarting.
      cronSource: () => effectiveCronForScheduler(),
      run: () => syncSourceTable(),
      missed: "skip",
    },
  ],
} satisfies ServerModule;
