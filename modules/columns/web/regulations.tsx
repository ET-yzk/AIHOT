import { useLoaderData, useNavigation, useSearchParams } from "react-router";
import type { PoolResponse } from "@aihot/contracts/site";
import { cachedPage, loadOr404, pageHeaders } from "../../../apps/web/app/lib/api.server";
import { pageReuse } from "../../../apps/web/app/lib/page-reuse";
import { listPath, pageMeta } from "../../../apps/web/app/lib/seo";
import { DayList, Pagination } from "../../../apps/web/app/features/feed/DayList";
import { EmptyState } from "../../../apps/web/app/components/ui/Page";
import { Link } from "react-router";
import { IconArrowLeft } from "../../../apps/web/app/components/icons";
import type { Screen } from "../../../apps/web/app/components/shell/screens";

export const handle: Screen = { tab: "featured", name: "法规追踪" };
export { pageHeaders as headers };
export const { clientLoader, shouldRevalidate } = pageReuse<typeof loader>();

export async function loader({ request }: { request: Request }) {
  const url = new URL(request.url);
  const page = Math.min(Math.max(Number.parseInt(url.searchParams.get("page") ?? "1", 10) || 1, 1), 50);
  const data = await loadOr404<PoolResponse>(
    listPath("/api/site/pool", { category: "regulation", page: page > 1 ? page : null }),
    { signal: request.signal },
  );
  return cachedPage(60, { data });
}

export function meta() {
  return pageMeta({
    locale: "zh",
    title: "法规追踪",
    description: "国内外车载法规动态：征求意见稿、正式发布、修订与废止，第一时间追踪",
    path: "/regulations",
  });
}

export default function RegulationsPage() {
  const { data } = useLoaderData<{ data: PoolResponse }>();
  const [searchParams] = useSearchParams();
  const navigation = useNavigation();
  const busy = navigation.state === "loading";

  function pageHref(p: number) {
    const sp = new URLSearchParams(searchParams);
    if (p <= 1) sp.delete("page");
    else sp.set("page", String(p));
    const s = sp.toString();
    return s ? `/regulations?${s}` : "/regulations";
  }

  return (
    <div className="pb-6">
      <div className="mb-6">
        <h1 className="text-ui-heading-lg font-semibold leading-[1.3] text-ink">法规追踪</h1>
        <p className="mt-1 text-ui-body-sm text-ink-4">国内外车载法规动态：征求意见稿、正式发布、修订与废止，第一时间追踪</p>
      </div>

      <div className={`transition-opacity duration-200 ${busy ? "opacity-50" : ""}`}>
        {data.items.length === 0 ? (
          <div className="mt-2 lg:card">
            <EmptyState title="该分类下暂无内容">
              <Link to="/" className="inline-flex items-center gap-1.5 text-ui-label font-medium text-accent hover:underline">
                <IconArrowLeft size={14} />
                返回首页查看更多内容
              </Link>
            </EmptyState>
          </div>
        ) : (
          <DayList items={data.items} todayCount={data.todayCount} />
        )}
      </div>

      <Pagination page={data.page} pageCount={data.pageCount} href={pageHref} />
    </div>
  );
}
