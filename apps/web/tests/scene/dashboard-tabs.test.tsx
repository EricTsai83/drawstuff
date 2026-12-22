// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NuqsTestingAdapter, type UrlUpdateEvent } from "nuqs/adapters/testing";

const workspaceId = "11111111-1111-4111-8111-111111111111";
const { workspaceQuery, categoryQuery, sceneQuery, retryWorkspaces } =
  vi.hoisted(() => ({
    workspaceQuery: vi.fn(),
    categoryQuery: vi.fn(() => ({
      data: [],
      isError: false,
      refetch: vi.fn(),
    })),
    sceneQuery: vi.fn(() => ({
      data: { pages: [{ items: [], nextCursor: null }] },
      isPending: false,
      isError: false,
      hasNextPage: false,
      isFetchingNextPage: false,
      fetchNextPage: vi.fn(),
      refetch: vi.fn(),
    })),
    retryWorkspaces: vi.fn(),
  }));

vi.mock("@/lib/auth/client", () => ({
  authClient: { useSession: () => ({ data: { user: { id: "test" } } }) },
}));
vi.mock("@/hooks/use-app-i18n", async () => {
  const { en } = await import("@/lib/i18n/en");
  const { createAppTranslate } = await import("@/lib/i18n");
  return { useAppI18n: () => ({ langCode: "en", t: createAppTranslate(en) }) };
});
vi.mock("@/trpc/react", () => ({
  api: {
    useUtils: () => ({}),
    workspace: { listWithMeta: { useQuery: workspaceQuery } },
    category: { list: { useQuery: categoryQuery } },
    scene: { getUserScenesInfinite: { useInfiniteQuery: sceneQuery } },
  },
}));
vi.mock("@/components/route-overlay-context", () => ({
  useIsInRouteOverlay: () => false,
}));
const { roomListMounts } = vi.hoisted(() => ({ roomListMounts: vi.fn() }));
vi.mock("@/components/collaboration-room-list", async () => {
  const { useEffect } = await import("react");
  return {
    CollaborationRoomList: ({ active }: { active: boolean }) => {
      useEffect(() => {
        roomListMounts();
      }, []);
      return <div data-testid="room-list" data-active={active} />;
    },
  };
});
vi.mock("@/components/excalidraw/workspace-selector", () => ({
  WorkspaceSelector: () => <div data-testid="workspace-selector" />,
}));
vi.mock("@/components/category-management-dialog", () => ({
  CategoryManagementDialog: () => null,
}));

import { SceneSearchList } from "@/components/scene-search-list";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
const onUrlUpdate = vi.fn<(event: UrlUpdateEvent) => void>();
const render = (searchParams: string) =>
  act(() =>
    root.render(
      <NuqsTestingAdapter searchParams={searchParams} onUrlUpdate={onUrlUpdate}>
        <SceneSearchList />
      </NuqsTestingAdapter>,
    ),
  );
/** Inactive panels stay mounted but hidden. */
const visible = (testId: string) => {
  const element = container.querySelector(`[data-testid="${testId}"]`);
  return !!element && !element.closest("[hidden]");
};
const tab = (name: string) =>
  Array.from(container.querySelectorAll('[role="tab"]')).find(
    (element) => element.textContent === name,
  ) as HTMLElement | undefined;

beforeEach(() => {
  vi.stubGlobal("scrollTo", vi.fn());
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe = vi.fn();
      disconnect = vi.fn();
    },
  );
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  vi.clearAllMocks();
  workspaceQuery.mockReturnValue({
    data: {
      workspaces: [{ id: workspaceId }],
      lastActiveWorkspaceId: workspaceId,
    },
    isPending: false,
    isError: false,
    refetch: retryWorkspaces,
  });
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("dashboard tabs", () => {
  it("opens on personal scenes with their workspace and filters", () => {
    render("");
    expect(tab("My scenes")?.getAttribute("aria-selected")).toBe("true");
    expect(visible("workspace-selector")).toBe(true);
    expect(visible("room-list")).toBe(false);
    expect(
      container
        .querySelector('[data-testid="room-list"]')
        ?.getAttribute("data-active"),
    ).toBe("false");
  });

  it("shows only the room list on the rooms tab", () => {
    render("?view=rooms");
    expect(tab("Collaboration rooms")?.getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(visible("room-list")).toBe(true);
    expect(
      container
        .querySelector('[data-testid="room-list"]')
        ?.getAttribute("data-active"),
    ).toBe("true");
    for (const query of [workspaceQuery, categoryQuery]) {
      expect(query).toHaveBeenCalledWith(
        undefined,
        expect.objectContaining({ enabled: false }),
      );
    }
    expect(sceneQuery).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({ enabled: false }),
    );
    // Workspaces, search and filters belong to scenes only.
    expect(visible("workspace-selector")).toBe(false);
    expect(
      Array.from(container.querySelectorAll("input")).every((input) =>
        input.closest("[hidden]"),
      ),
    ).toBe(true);
  });

  it("keeps the tab in the URL and drops it again for the default", async () => {
    render("");
    await act(async () => tab("Collaboration rooms")?.click());
    await vi.waitFor(() => expect(onUrlUpdate).toHaveBeenCalled());
    expect(onUrlUpdate.mock.lastCall?.[0].searchParams.get("view")).toBe(
      "rooms",
    );
    await act(async () => tab("My scenes")?.click());
    await vi.waitFor(() =>
      expect(onUrlUpdate.mock.lastCall?.[0].searchParams.has("view")).toBe(
        false,
      ),
    );
  });

  it("keeps both panels mounted across switches", async () => {
    // Preserve the selector and room management's retained intents.
    render("");
    const selector = container.querySelector(
      '[data-testid="workspace-selector"]',
    );
    await act(async () => tab("Collaboration rooms")?.click());
    await act(async () => tab("My scenes")?.click());
    await act(async () => tab("Collaboration rooms")?.click());
    expect(container.querySelector('[data-testid="workspace-selector"]')).toBe(
      selector,
    );
    expect(roomListMounts).toHaveBeenCalledOnce();
  });
});

describe("dashboard data loading", () => {
  it("keeps a workspace deep link through initial loading, failure and retry", async () => {
    vi.useFakeTimers();
    const params = `?workspaceId=${workspaceId}&search=design`;
    workspaceQuery.mockReturnValue({ isPending: true, isLoading: false });
    render(params);
    expect(container.textContent).not.toContain("No scenes found");
    expect(container.textContent).not.toContain("Loaded 0 results");
    expect(sceneQuery).toHaveBeenLastCalledWith(
      expect.objectContaining({ search: "design" }),
      expect.objectContaining({ enabled: false }),
    );
    workspaceQuery.mockReturnValue({ isError: true, refetch: retryWorkspaces });
    render(params);
    expect(container.textContent).not.toContain("No scenes found");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Failed to load scenes",
    );
    act(() =>
      container
        .querySelector<HTMLButtonElement>('[role="alert"] button')
        ?.click(),
    );
    expect(retryWorkspaces).toHaveBeenCalledOnce();
    workspaceQuery.mockReturnValue({
      data: { workspaces: [{ id: workspaceId }] },
    });
    render(params);
    await act(() => vi.advanceTimersByTimeAsync(300));
    expect(onUrlUpdate).not.toHaveBeenCalled();
    expect(sceneQuery).toHaveBeenLastCalledWith(
      expect.objectContaining({ workspaceId, search: "design" }),
      expect.objectContaining({ enabled: true }),
    );
  });

  it("debounces typed searches and never queries unfinished IME text", async () => {
    vi.useFakeTimers();
    render("?search=design");
    expect(sceneQuery).toHaveBeenLastCalledWith(
      expect.objectContaining({ search: "design" }),
      expect.objectContaining({ enabled: true }),
    );
    const input =
      container.querySelector<HTMLInputElement>('input[type="text"]')!;
    const type = (text: string) =>
      act(() => {
        Reflect.set(HTMLInputElement.prototype, "value", text, input);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    act(
      () =>
        void input.dispatchEvent(
          new CompositionEvent("compositionstart", { bubbles: true }),
        ),
    );
    type("ㄊ");
    await act(() => vi.advanceTimersByTimeAsync(300));
    expect(onUrlUpdate).not.toHaveBeenCalled();
    type("圖");
    act(
      () =>
        void input.dispatchEvent(
          new CompositionEvent("compositionend", { bubbles: true }),
        ),
    );
    type("圖1");
    type("圖12");
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(onUrlUpdate.mock.lastCall?.[0].searchParams.get("search")).toBe(
      "圖12",
    );
    expect(sceneQuery).toHaveBeenLastCalledWith(
      expect.objectContaining({ search: "design" }),
      expect.objectContaining({ enabled: true }),
    );
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(sceneQuery).toHaveBeenLastCalledWith(
      expect.objectContaining({ search: "圖12" }),
      expect.objectContaining({ enabled: true }),
    );
  });
});

describe("dashboard scenes empty state", () => {
  it("welcomes a new account with a way to the editor", () => {
    render("");
    expect(container.textContent).toContain("No scenes yet");
    expect(container.textContent).not.toContain("No scenes found");
    expect(container.textContent).not.toContain("Recently modified by you");
    const link = Array.from(container.querySelectorAll("a")).find(
      (element) => element.textContent === "Open the editor",
    );
    expect(link?.getAttribute("href")).toBe("/");
  });

  it("says a search matched nothing, without the onboarding action", () => {
    render("?search=zzz");
    expect(container.textContent).toContain("No scenes found");
    expect(container.textContent).not.toContain("Open the editor");
  });
});
