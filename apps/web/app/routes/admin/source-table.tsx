import { SITE } from "@aihot/site";
import type { Route } from "./+types/source-table";
import type { AdminSourceTableResponse } from "@aihot/contracts/admin";
import { adminGet } from "../../lib/admin.server";
import { SourceTableAdminView } from "../../features/admin/source-table/page";

export async function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  return adminGet<AdminSourceTableResponse>(request, `/api/admin/source-table${url.search}`);
}

export const meta: Route.MetaFunction = () => [{ title: `法规信源 · ${SITE.name} 后台` }];

export default function SourceTableAdminRoute({ loaderData }: Route.ComponentProps) {
  return <SourceTableAdminView data={loaderData} />;
}
