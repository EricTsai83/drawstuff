import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { listWithMeta, prefetchInfinite, sceneList } = vi.hoisted(() => ({
  listWithMeta: Object.assign(vi.fn(), { prefetch: vi.fn() }),
  prefetchInfinite: vi.fn(),
  sceneList: vi.fn(() => null),
}));

vi.mock("@/lib/auth/server", () => ({
  getServerSession: async () => ({ user: { id: "test" } }),
}));
vi.mock("@/components/auth-required", () => ({ AuthRequired: () => null }));
vi.mock("@/components/scene-search-list", () => ({
  SceneSearchList: sceneList,
}));
vi.mock("@/components/skeleton/dashboard-list-fallback", () => ({
  DashboardListFallback: () => null,
}));
vi.mock("@/trpc/server", () => ({
  HydrateClient: ({ children }: { children: React.ReactNode }) => children,
  api: {
    workspace: { listWithMeta },
    scene: { getUserScenesInfinite: { prefetchInfinite } },
  },
}));

import DashboardContent from "@/components/modal-pages/dashboard-content";

describe("dashboard server prefetch", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("uses one workspace lookup for hydration and the first page of scenes", async () => {
    const workspaces = { lastActiveWorkspaceId: "workspace" };
    listWithMeta.mockResolvedValueOnce(workspaces);
    renderToStaticMarkup(await DashboardContent({}));
    expect(listWithMeta).toHaveBeenCalledOnce();
    expect(listWithMeta.prefetch).not.toHaveBeenCalled();
    expect(sceneList).toHaveBeenCalledWith(
      expect.objectContaining({ initialWorkspaces: workspaces }),
      undefined,
    );
    expect(prefetchInfinite).toHaveBeenCalledWith({
      limit: 10,
      workspaceId: "workspace",
      archived: false,
    });
  });

  it("skips scene and workspace queries for direct room links", async () => {
    await DashboardContent({ searchParams: { view: "rooms" } });
    expect(listWithMeta).not.toHaveBeenCalled();
    expect(listWithMeta.prefetch).not.toHaveBeenCalled();
    expect(prefetchInfinite).not.toHaveBeenCalled();
  });

  it("prefetches only workspaces for a filtered scene list", async () => {
    await DashboardContent({ searchParams: { search: "design" } });
    expect(listWithMeta).not.toHaveBeenCalled();
    expect(listWithMeta.prefetch).toHaveBeenCalledOnce();
    expect(prefetchInfinite).not.toHaveBeenCalled();
  });

  it("leaves a failed initial lookup to the client for retry", async () => {
    listWithMeta.mockRejectedValueOnce(new Error("offline"));
    renderToStaticMarkup(await DashboardContent({}));
    expect(sceneList).toHaveBeenCalledOnce();
    expect(prefetchInfinite).not.toHaveBeenCalled();
  });
});
