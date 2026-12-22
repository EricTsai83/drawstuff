import { Suspense } from "react";
import { AuthRequired } from "@/components/auth-required";
import { SceneSearchList } from "@/components/scene-search-list";
import { DashboardListFallback } from "@/components/skeleton/dashboard-list-fallback";
import { getServerSession } from "@/lib/auth/server";
import { HydrateClient, api } from "@/trpc/server";

// 與 SceneSearchList 的 URL 篩選參數一致；帶任何一個時 client 的 query input
// 會偏離預設，prefetch 對不上 key 只會白跑
const FILTER_PARAM_KEYS = [
  "workspaceId",
  "search",
  "publish",
  "archive",
  "category",
] as const;

export default async function DashboardContent({
  showHeading = true,
  searchParams,
}: {
  showHeading?: boolean;
  searchParams?: Record<string, string | string[] | undefined>;
}) {
  const session = await getServerSession();

  if (!session) return <AuthRequired />;

  const view = searchParams?.view;
  const rooms = (Array.isArray(view) ? view[0] : view) === "rooms";
  // client 端以 useInfiniteQuery + workspaceId 查詢，prefetch 必須用相同的
  // input 走 infinite 模式，query key 才對得上（否則 hydration 不命中，白跑一次查詢）
  const hasActiveFilters = FILTER_PARAM_KEYS.some((key) =>
    Boolean(searchParams?.[key]),
  );
  // Reuse the lookup as initial query data. On failure the client can retry.
  const initialWorkspaces =
    rooms || hasActiveFilters
      ? undefined
      : await api.workspace.listWithMeta().catch(() => undefined);
  if (!rooms && hasActiveFilters) {
    void api.workspace.listWithMeta.prefetch();
  }
  const workspaceId =
    initialWorkspaces?.lastActiveWorkspaceId ??
    initialWorkspaces?.defaultWorkspaceId;
  if (workspaceId) {
    void api.scene.getUserScenesInfinite.prefetchInfinite({
      limit: 10,
      workspaceId,
      archived: false,
    });
  }

  return (
    <Suspense fallback={<DashboardListFallback showHeading={showHeading} />}>
      <HydrateClient>
        <SceneSearchList
          key={session.user.id}
          showHeading={showHeading}
          initialWorkspaces={initialWorkspaces}
        />
      </HydrateClient>
    </Suspense>
  );
}
