// A topic directory kept for the website must not become a second stale layer beneath discovery's
// own cache. Its last qualifying report can be withdrawn while the directory is still warm.
import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { sql, closeDb } from "@aihot/backend/db";
import { topicPageCounts } from "@aihot/backend/publication/topics";
import { loadLlmsAvailability } from "@aihot/backend/publication/llms";
import { buildApp } from "../apps/api/src/app.ts";

const app = await buildApp();
after(async () => { await app.close(); await closeDb(); });

test("llms and sitemap build from current topic scope rather than a cached directory", async () => {
  const source = `discovery-topics-${tag()}`;
  // One clock read for every fixture: the page's window is judged against this, not two different now()s.
  const at = new Date(Date.now() - 120_000);
  await sql`INSERT INTO sources (id,name,kind,tier,participation_mode) VALUES (${source},'Discovery topics','rss','T1','editorial')`;
  for (let i = 0; i < 20; i++) {
    const id = `${source}-${i}`;
    await sql`INSERT INTO articles (id,source_id,identity_key,url,title,timeline_at,discovered_at)
      VALUES (${id},${source},${id},${`https://example.org/${id}`},'Geely',${at},${at})`;
    await sql`INSERT INTO publications (article_id,source_id,title,summary,url,timeline_at,discovered_at,sort_at,selected,eligible,visible_after,tags,channel,category)
      VALUES (${id},${source},'吉利发布新车型','Summary',${`https://example.org/${id}`},${at},${at},${at},true,true,${at} - interval '1 minute',ARRAY['entity:geely'],'news','vehicle')`;
  }
  assert.equal((await topicPageCounts()).find((topic) => topic.slug === "geely")!.indexable, true);
  await sql`UPDATE publications SET visibility = 'withdrawn' WHERE source_id = ${source}`;
  assert.ok(!(await loadLlmsAvailability()).topics.some((topic) => topic.slug === "geely"));
  const sitemap = await app.inject("/sitemaps/topics.xml");
  assert.equal(sitemap.statusCode, 200);
  assert.ok(!sitemap.body.includes("/topics/geely</loc>"));
});
