// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const { fetchScene, saveScene, acknowledge, generation, editDialog } =
  vi.hoisted(() => ({
    fetchScene: vi.fn(),
    saveScene: vi.fn(),
    acknowledge: vi.fn(),
    generation: vi.fn(() => 1),
    editDialog: vi.fn(
      (_props: {
        onConfirm: (payload: {
          name: string;
          description: string;
          categories: string[];
        }) => Promise<void>;
      }) => null,
    ),
  }));

const { toastError, toastWarning, publish, copy, deleteMutate, routerBack } =
  vi.hoisted(() => ({
    toastError: vi.fn(),
    toastWarning: vi.fn(),
    publish: vi.fn(),
    copy: vi.fn(),
    deleteMutate: vi.fn(),
    routerBack: vi.fn(),
  }));

vi.mock("sonner", () => ({
  toast: {
    error: toastError,
    info: vi.fn(),
    success: vi.fn(),
    warning: toastWarning,
    loading: () => "publishing",
  },
}));

vi.mock("@/lib/clipboard", () => ({ copyTextToSystemClipboard: copy }));
vi.mock("@/lib/import-data-from-db", () => ({
  loadOwnedSceneForRender: async () => ({ revision: 1 }),
}));
vi.mock("@/lib/render-published-artifacts", () => ({
  renderPublishedArtifacts: async () => ({}),
}));
vi.mock("@/hooks/use-published-artifacts", () => ({
  usePublishedArtifactUpload: () => async () => ({}),
}));

vi.mock("next/image", () => ({
  // eslint-disable-next-line @next/next/no-img-element
  default: ({ alt }: { alt: string }) => <img alt={alt} />,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ back: routerBack }),
}));

vi.mock("@/hooks/use-app-i18n", async () => {
  // 這兩個 module 沒有被 mock，直接 import 就是真實字典與 translate factory
  const { en } = await import("@/lib/i18n/en");
  const { createAppTranslate } = await import("@/lib/i18n");
  return {
    useAppI18n: () => ({ langCode: "en", t: createAppTranslate(en) }),
  };
});

vi.mock("@/hooks/scene-session-context", () => ({
  useSceneSession: () => ({
    currentSceneId: undefined,
    clearCurrentScene: vi.fn(),
    acknowledgeSceneMetadata: acknowledge,
    getCanvasGeneration: generation,
    getCurrentSceneIdentity: () => ({}),
  }),
}));

vi.mock("@/components/scene-edit-dialog", () => ({
  SceneEditDialog: editDialog,
}));

vi.mock("@/components/scene-card-menu", () => ({
  SceneCardMenu: ({
    onAction,
  }: {
    onAction: (action: string, e: unknown) => void;
  }) => (
    <>
      <button
        type="button"
        data-testid="menu-edit"
        onClick={(e) => onAction("edit", e)}
      >
        edit
      </button>
      <button
        type="button"
        data-testid="menu-publish"
        onClick={(e) => onAction("publish", e)}
      >
        publish
      </button>
      <button
        type="button"
        data-testid="menu-delete"
        onClick={(e) => onAction("delete", e)}
      >
        menu-delete
      </button>
    </>
  ),
}));

vi.mock("@/components/overflow-tooltip", () => ({
  OverflowTooltip: ({ children }: { children: ReactNode }) => children,
}));

vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: ReactNode }) => children,
  TooltipTrigger: () => null,
  TooltipContent: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
}));

vi.mock("@/components/ui/alert-dialog", () => ({
  // 接上 onOpenChange，讓測試能驗證「失敗後 dialog 仍可實際關閉」的路徑
  AlertDialog: ({
    open,
    onOpenChange,
    children,
  }: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    children: ReactNode;
  }) =>
    open ? (
      <div data-testid="delete-dialog">
        {children}
        <button
          type="button"
          data-testid="dialog-close"
          onClick={() => onOpenChange(false)}
        >
          close
        </button>
      </div>
    ) : null,
  AlertDialogContent: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  AlertDialogHeader: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  AlertDialogFooter: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  AlertDialogTitle: ({ children }: { children: ReactNode }) => (
    <h2>{children}</h2>
  ),
  AlertDialogDescription: ({ children }: { children: ReactNode }) => (
    <p>{children}</p>
  ),
  AlertDialogCancel: ({
    disabled,
    children,
  }: {
    disabled?: boolean;
    children: ReactNode;
  }) => (
    <button type="button" data-testid="delete-cancel" disabled={disabled}>
      {children}
    </button>
  ),
  AlertDialogAction: ({
    onClick,
    disabled,
    children,
  }: {
    onClick?: () => void;
    disabled?: boolean;
    children: ReactNode;
  }) => (
    <button
      type="button"
      data-testid="delete-confirm"
      onClick={onClick}
      disabled={disabled}
    >
      {children}
    </button>
  ),
}));

vi.mock("@/trpc/react", () => {
  const idleMutation = { isPending: false, mutateAsync: vi.fn() };
  return {
    api: {
      useUtils: () => ({
        scene: {
          getUserScenesInfinite: { invalidate: vi.fn() },
          getScene: { invalidate: vi.fn(), fetch: fetchScene },
        },
        workspace: { listWithMeta: { invalidate: vi.fn() } },
        category: { list: { invalidate: vi.fn() } },
      }),
      scene: {
        saveScene: { useMutation: () => ({ mutateAsync: saveScene }) },
        moveToWorkspace: { useMutation: () => idleMutation },
        publish: {
          useMutation: () => ({ isPending: false, mutateAsync: publish }),
        },
        unpublish: { useMutation: () => idleMutation },
        archive: { useMutation: () => idleMutation },
        unarchive: { useMutation: () => idleMutation },
        deleteScene: {
          useMutation: (options: { onError?: (error: unknown) => void }) => ({
            isPending: false,
            mutate: (input: unknown) => {
              deleteMutate(input);
              // 模擬 server 刪除失敗：同步觸發 onError，isPending 維持 false
              options.onError?.(new Error("delete failed"));
            },
          }),
        },
      },
      category: {
        assignToScene: { useMutation: () => idleMutation },
        unassignFromScene: { useMutation: () => idleMutation },
      },
    },
  };
});

import { SceneCard } from "@/components/scene-card";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const item = {
  id: "scene-1",
  name: "My scene",
  description: "",
  createdAt: new Date("2026-01-01T00:00:00Z"),
  updatedAt: new Date("2026-01-01T00:00:00Z"),
  revision: 1,
  workspaceId: undefined,
  workspaceName: undefined,
  thumbnail: undefined,
  isArchived: false,
  isPublished: false,
  publishedSlug: undefined,
  publishedAt: undefined,
  categories: [],
};

let container: HTMLDivElement | undefined;
let root: Root | undefined;

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  container?.remove();
  container = undefined;
  root = undefined;
  vi.useRealTimers();
  vi.clearAllMocks();
});

function click(el: Element | null) {
  if (!el) throw new Error("element not found");
  act(() => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

describe("SceneCard delete failure", () => {
  it("keeps the confirmation dialog usable and shows a toast when delete fails", () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    act(() => {
      root?.render(
        <SceneCard item={item} workspaces={[]} categories={undefined} />,
      );
    });

    // 開啟刪除確認對話框（lazy render：開啟前不存在）
    expect(document.querySelector('[data-testid="delete-dialog"]')).toBeNull();
    click(document.querySelector('[data-testid="menu-delete"]'));
    expect(
      document.querySelector('[data-testid="delete-dialog"]'),
    ).not.toBeNull();

    // 確認刪除 → mutation 失敗
    click(document.querySelector('[data-testid="delete-confirm"]'));

    expect(deleteMutate).toHaveBeenCalledWith({ id: "scene-1" });
    expect(toastError).toHaveBeenCalledWith(
      "Failed to delete scene. Try again.",
    );

    // 對話框仍在且未被鎖死：Cancel 與 Action 都必須是可點擊狀態
    expect(
      document.querySelector('[data-testid="delete-dialog"]'),
    ).not.toBeNull();
    const cancel = document.querySelector<HTMLButtonElement>(
      '[data-testid="delete-cancel"]',
    );
    const confirm = document.querySelector<HTMLButtonElement>(
      '[data-testid="delete-confirm"]',
    );
    expect(cancel?.disabled).toBe(false);
    expect(confirm?.disabled).toBe(false);

    // 失敗後 dialog 必須能實際關閉（onOpenChange 路徑）
    click(document.querySelector('[data-testid="dialog-close"]'));
    expect(document.querySelector('[data-testid="delete-dialog"]')).toBeNull();
  });
});

describe("SceneCard opening", () => {
  const renderCard = () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root?.render(
        <SceneCard item={item} workspaces={[]} categories={undefined} />,
      );
    });
    return container.querySelector<HTMLElement>('[role="link"]')!;
  };

  const openEdit = () => {
    vi.useFakeTimers();
    renderCard();
    click(document.querySelector('[data-testid="menu-edit"]'));
    act(() => {
      vi.advanceTimersByTime(1);
    });
    return (name: string) =>
      act(async () => {
        const dialog = editDialog.mock.lastCall?.[0];
        if (!dialog) throw new Error("missing edit dialog");
        await dialog.onConfirm({ name, description: "Edited", categories: [] });
      });
  };

  it("passes a changed name with the pinned revision acknowledgement", async () => {
    fetchScene.mockResolvedValueOnce({ revision: 1, sceneData: "drawing" });
    saveScene.mockResolvedValueOnce({ revision: 2 });
    await openEdit()("New name");
    expect(saveScene).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedRevision: 1,
        data: "drawing",
        name: "New name",
      }),
    );
    expect(acknowledge).toHaveBeenCalledWith(
      expect.objectContaining({
        id: item.id,
        revision: 2,
        rename: { from: item.name, to: "New name" },
      }),
    );
  });

  it("leaves the editor name alone for a description-only change", async () => {
    fetchScene.mockResolvedValueOnce({ revision: 1, sceneData: "drawing" });
    saveScene.mockResolvedValueOnce({ revision: 2 });
    await openEdit()(item.name);
    expect(acknowledge).toHaveBeenCalledWith(
      expect.objectContaining({
        revision: 2,
        rename: undefined,
      }),
    );
  });

  it("does not acknowledge a rename on a replacement canvas", async () => {
    fetchScene.mockResolvedValueOnce({ revision: 1, sceneData: "drawing" });
    saveScene.mockResolvedValueOnce({ revision: 2 });
    generation.mockReturnValueOnce(1).mockReturnValueOnce(2);
    await openEdit()("New name");
    expect(saveScene).toHaveBeenCalledOnce();
    expect(acknowledge).not.toHaveBeenCalled();
  });

  it("rejects remote edits even when the list refreshes while the form is open", async () => {
    const submit = openEdit();
    act(() =>
      root?.render(
        <SceneCard
          item={{ ...item, revision: 2, name: "Remote" }}
          workspaces={[]}
          categories={undefined}
        />,
      ),
    );
    fetchScene.mockResolvedValueOnce({ revision: 2, sceneData: "remote" });
    await submit("Local");
    expect(saveScene).not.toHaveBeenCalled();
    expect(acknowledge).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledWith(
      "The scene was updated elsewhere. Refresh and try again.",
    );
  });

  it("shows the live public link when publishing succeeds but copying fails", async () => {
    publish.mockResolvedValueOnce({ slug: "live", alreadyPublished: false });
    copy.mockRejectedValueOnce(new Error("Clipboard denied"));
    renderCard();
    await act(async () => {
      click(document.querySelector('[data-testid="menu-publish"]'));
    });
    expect(publish).toHaveBeenCalledOnce();
    expect(toastWarning.mock.lastCall).toMatchObject([
      "This scene is public. Copy the link below manually.",
      {
        id: "publishing",
        description: {
          props: { children: window.location.origin + "/p/live" },
        },
      },
    ]);
    expect(toastError).not.toHaveBeenCalled();
  });

  it("opens the scene on a single click and on Enter", () => {
    const card = renderCard();
    expect(card.getAttribute("aria-label")).toBe("Open My scene in the editor");
    click(card.querySelector("img"));
    expect(routerBack).toHaveBeenCalledTimes(1);
    act(() => {
      card.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    });
    expect(routerBack).toHaveBeenCalledTimes(2);
  });

  it("leaves clicks on the card's own controls to them", () => {
    renderCard();
    click(document.querySelector('[data-testid="menu-delete"]'));
    expect(routerBack).not.toHaveBeenCalled();
  });
});
