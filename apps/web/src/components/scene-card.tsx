"use client";

import { formatDistanceToNow } from "date-fns";
import { zhTW } from "date-fns/locale";
import { Clock, Info } from "lucide-react";
import Image from "next/image";
import { memo, useState, useCallback } from "react";
import { toast } from "sonner";
import {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  SceneCardMenu,
  type SceneCardMenuAction,
} from "@/components/scene-card-menu";
import { api } from "@/trpc/react";
import type { RouterOutputs } from "@/trpc/react";
import { useRouter } from "next/navigation";
import { dispatchLoadSceneRequest } from "@/lib/events";
import { SceneEditDialog } from "@/components/scene-edit-dialog";
import { useAppI18n } from "@/hooks/use-app-i18n";
import { useSceneSession } from "@/hooks/scene-session-context";
import { OverflowTooltip } from "@/components/overflow-tooltip";
import {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
} from "@/components/ui/tooltip";
import { copyTextToSystemClipboard } from "@/lib/clipboard";
import { getPublishedSceneUrl } from "@/lib/published-scene";
import { installExcalidrawAssetPath } from "@/config/excalidraw-asset-path";
import {
  usePublishedArtifactUpload,
  type PublishedArtifactsInput,
} from "@/hooks/use-published-artifacts";

type SceneListItem =
  RouterOutputs["scene"]["getUserScenesInfinite"]["items"][number];

export type SceneCardWorkspaceOption = { id: string; name: string };
export type SceneCardCategoryOption = { id: string; name: string };

type SceneCardProps = {
  item: SceneListItem;
  // 查詢提升到列表層以 props 傳入，避免每張卡片各掛一份 query stack
  workspaces: SceneCardWorkspaceOption[];
  categories: SceneCardCategoryOption[] | undefined;
};

export const SceneCard = memo(function SceneCard({
  item,
  workspaces,
  categories,
}: SceneCardProps) {
  const { t, langCode } = useAppI18n();
  const {
    currentSceneId,
    clearCurrentScene,
    acknowledgeSceneMetadata,
    getCanvasGeneration,
    getCurrentSceneIdentity,
  } = useSceneSession();
  const timeAgo = formatDistanceToNow(item.updatedAt, {
    addSuffix: true,
    locale: langCode === "zh-TW" ? zhTW : undefined,
  });
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [edit, setEdit] = useState<{
    scene: SceneListItem;
    canvasGeneration: number;
  } | null>(null);
  const router = useRouter();

  const utils = api.useUtils();
  const saveSceneMutation = api.scene.saveScene.useMutation();
  const moveToWorkspaceMutation = api.scene.moveToWorkspace.useMutation();
  const assignCategoryMutation = api.category.assignToScene.useMutation();
  const unassignCategoryMutation = api.category.unassignFromScene.useMutation();
  const publishSceneMutation = api.scene.publish.useMutation();
  const uploadPublishedArtifacts = usePublishedArtifactUpload();
  const unpublishSceneMutation = api.scene.unpublish.useMutation();
  const archiveSceneMutation = api.scene.archive.useMutation();
  const unarchiveSceneMutation = api.scene.unarchive.useMutation();

  const invalidateSceneQueries = useCallback(
    (sceneId?: string) =>
      Promise.allSettled([
        utils.scene.getUserScenesInfinite.invalidate(),
        ...(sceneId ? [utils.scene.getScene.invalidate({ id: sceneId })] : []),
        utils.workspace.listWithMeta.invalidate(),
        // 編輯對話框可能新建分類、刪除場景會改變 sceneCount
        utils.category.list.invalidate(),
      ]),
    [utils],
  );

  const deleteSceneMutation = api.scene.deleteScene.useMutation({
    onSuccess: async () => {
      setShowDeleteDialog(false);
      if (getCurrentSceneIdentity().id === item.id) {
        clearCurrentScene();
      }
      toast.success(t("toast.scene.deleted", { name: item.name }));
      await invalidateSceneQueries();
    },
    onError: (error) => {
      console.error("Failed to delete scene:", error);
      toast.error(t("toast.scene.deleteFailed"));
    },
  });
  const isDeleting = deleteSceneMutation.isPending;

  const loadScene = useCallback(() => {
    if (item.id === currentSceneId) {
      toast.info(t("dashboard.sceneAlreadyOpen"));
      return;
    }
    dispatchLoadSceneRequest({
      sceneId: item.id,
      workspaceId: item.workspaceId,
    });
    router.back();
  }, [item.id, item.workspaceId, currentSceneId, t, router]);

  const handleDeleteClick = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    setShowDeleteDialog(true);
  }, []);

  const handleConfirmDelete = useCallback(() => {
    // 成功/失敗皆由 mutation callbacks 處理；失敗時 isPending 復位，dialog 可再操作
    deleteSceneMutation.mutate({ id: item.id });
  }, [deleteSceneMutation, item.id]);

  const handleImportScene = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      loadScene();
    },
    [loadScene],
  );

  const handleArchiveChange = useCallback(
    async (e: React.MouseEvent, archived: boolean) => {
      e.stopPropagation();
      try {
        const mutation = archived
          ? archiveSceneMutation
          : unarchiveSceneMutation;
        const result = await mutation.mutateAsync({
          id: item.id,
          expectedRevision: item.revision,
        });
        acknowledgeSceneMetadata(result);
        await invalidateSceneQueries(item.id);
        toast.success(
          t(
            archived
              ? item.id === currentSceneId
                ? "archive.toast.currentArchived"
                : "archive.toast.archived"
              : "archive.toast.unarchived",
          ),
        );
      } catch (error) {
        console.error("Failed to update archive status:", error);
        toast.error(t("archive.toast.failed"));
      }
    },
    [
      archiveSceneMutation,
      unarchiveSceneMutation,
      item.id,
      item.revision,
      currentSceneId,
      acknowledgeSceneMetadata,
      invalidateSceneQueries,
      t,
    ],
  );

  const handleEditScene = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      // Pin the version the user saw, even if the list refreshes mid-edit.
      const snapshot = { scene: item, canvasGeneration: getCanvasGeneration() };
      // 延遲一個 tick，避免與 DropdownMenu 的點擊事件衝突導致 Dialog 立即關閉
      setTimeout(() => setEdit(snapshot), 0);
    },
    [item, getCanvasGeneration],
  );

  const handleConfirmEdit = async (payload: {
    name: string;
    description: string;
    categories: string[];
    workspaceId?: string;
  }) => {
    if (!edit) return;
    const { scene, canvasGeneration } = edit;
    try {
      const full = await utils.scene.getScene.fetch(
        { id: scene.id },
        { staleTime: 0 },
      );
      // Never rebase stale form fields onto newer drawing data, or vice versa.
      if (full?.revision !== scene.revision) {
        toast.error(t("toast.scene.remoteConflict"));
        await invalidateSceneQueries(scene.id);
        return;
      }
      if (!full.sceneData) {
        toast.error(t("toast.scene.saveFailed"));
        return;
      }
      const saveResult = await saveSceneMutation.mutateAsync({
        id: scene.id,
        name: payload.name,
        description: payload.description,
        workspaceId: payload.workspaceId,
        data: full.sceneData,
        categories: payload.categories,
        expectedRevision: scene.revision,
      });
      if (getCanvasGeneration() === canvasGeneration) {
        acknowledgeSceneMetadata({
          id: scene.id,
          revision: saveResult.revision,
          workspaceId: payload.workspaceId,
          rename:
            payload.name === scene.name
              ? undefined
              : { from: scene.name, to: payload.name },
        });
      }
      await invalidateSceneQueries(scene.id);
    } catch (err) {
      console.error(err);
      const trpcCode = (err as { data?: { code?: string } })?.data?.code;
      if (trpcCode === "CONFLICT") {
        toast.error(t("toast.scene.remoteConflict"));
        await invalidateSceneQueries(scene.id);
      } else {
        toast.error(t("toast.scene.saveFailed"));
      }
    }
  };

  const copyPublicLink = useCallback(
    async (slug: string, newlyPublished = false, toastId?: string | number) => {
      const url = getPublishedSceneUrl(slug);
      try {
        await copyTextToSystemClipboard(url);
        toast.success(
          t(
            newlyPublished ? "publish.toast.published" : "publish.toast.copied",
          ),
          { id: toastId },
        );
      } catch {
        toast.warning(t("publish.toast.copyFailed"), {
          id: toastId,
          description: <span className="break-all select-all">{url}</span>,
          duration: 12000,
        });
      }
    },
    [t],
  );

  // 發布是 client 兩步：公開頁只讀渲染成品，所以先把儲存中的場景載進來、以引擎
  // 渲染淺／深兩份 SVG 並上傳，再帶著成品 key 呼叫 publish。伺服器拒絕沒有成品的
  // 發布；上傳了卻沒 publish 成功的物件由 reservation 到期後回收。
  const handlePublishScene = useCallback(
    async (e: React.MouseEvent) => {
      e.stopPropagation();

      // Both loaders import the browser-only drawing engine. Keep that
      // dependency out of dashboard SSR and off the initial list render.
      if (typeof window === "undefined") return;
      installExcalidrawAssetPath();
      const toastId = toast.loading(t("publish.toast.preparing"));
      let artifacts: PublishedArtifactsInput;
      try {
        const [{ loadOwnedSceneForRender }, { renderPublishedArtifacts }] =
          await Promise.all([
            import("@/lib/import-data-from-db"),
            import("@/lib/render-published-artifacts"),
          ]);
        const snapshot = await loadOwnedSceneForRender(item.id);
        const rendered = await renderPublishedArtifacts(snapshot);
        artifacts = await uploadPublishedArtifacts({
          sceneId: item.id,
          rendered,
          revision: snapshot.revision,
        });
      } catch (error) {
        console.error("Failed to render published artifacts:", error);
        toast.error(t("publish.toast.renderFailed"), { id: toastId });
        return;
      }

      try {
        const result = await publishSceneMutation.mutateAsync({
          id: item.id,
          artifacts,
        });
        await invalidateSceneQueries(item.id);
        await copyPublicLink(result.slug, !result.alreadyPublished, toastId);
      } catch (error) {
        console.error("Failed to publish scene:", error);
        toast.error(t("publish.toast.failed"), { id: toastId });
      }
    },
    [
      item.id,
      publishSceneMutation,
      copyPublicLink,
      uploadPublishedArtifacts,
      t,
      invalidateSceneQueries,
    ],
  );

  const handleCopyPublicLink = useCallback(
    async (e: React.MouseEvent) => {
      e.stopPropagation();
      if (!item.publishedSlug) {
        toast.error(t("publish.toast.failed"));
        return;
      }

      await copyPublicLink(item.publishedSlug);
    },
    [item.publishedSlug, copyPublicLink, t],
  );

  const handleOpenPublicLink = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      if (!item.publishedSlug) return;
      // window.open, unlike <a target="_blank">, keeps window.opener by default.
      window.open(
        getPublishedSceneUrl(item.publishedSlug),
        "_blank",
        "noopener,noreferrer",
      );
    },
    [item.publishedSlug],
  );

  const handleUnpublishScene = useCallback(
    async (e: React.MouseEvent) => {
      e.stopPropagation();

      try {
        await unpublishSceneMutation.mutateAsync({ id: item.id });
        await invalidateSceneQueries(item.id);
        toast.success(t("publish.toast.unpublished"));
      } catch (error) {
        console.error("Failed to unpublish scene:", error);
        toast.error(t("publish.toast.failed"));
      }
    },
    [item.id, t, unpublishSceneMutation, invalidateSceneQueries],
  );

  const handleMoveToWorkspace = useCallback(
    async (workspaceId: string) => {
      try {
        const result = await moveToWorkspaceMutation.mutateAsync({
          id: item.id,
          workspaceId,
        });
        acknowledgeSceneMetadata({ ...result, workspaceId });
        const targetWorkspace = workspaces.find((ws) => ws.id === workspaceId);
        toast.success(
          t("menu.moveToWorkspace.success", {
            name: targetWorkspace?.name ?? "",
          }),
        );
        await invalidateSceneQueries(item.id);
      } catch (error) {
        console.error("Failed to move scene:", error);
        toast.error(t("menu.moveToWorkspace.failed"));
      }
    },
    [
      item.id,
      acknowledgeSceneMetadata,
      moveToWorkspaceMutation,
      workspaces,
      t,
      invalidateSceneQueries,
    ],
  );

  const handleToggleCategory = useCallback(
    async (categoryId: string, assigned: boolean) => {
      try {
        if (assigned) {
          await unassignCategoryMutation.mutateAsync({
            sceneId: item.id,
            categoryId,
          });
        } else {
          await assignCategoryMutation.mutateAsync({
            sceneId: item.id,
            categoryId,
          });
        }
        await Promise.allSettled([
          utils.scene.getUserScenesInfinite.invalidate(),
          utils.category.list.invalidate(),
        ]);
      } catch (error) {
        console.error("Failed to toggle category:", error);
        toast.error(t("category.toast.assignFailed"));
      }
    },
    [item.id, assignCategoryMutation, unassignCategoryMutation, utils, t],
  );

  /**
   * One click or tap opens the scene (double-click zooms on phones and has no
   * keyboard equivalent). Clicks on the card's own controls, and on popups
   * portalled out of it (menus, dialogs), are theirs, not the card's.
   */
  const handleCardClick = useCallback(
    (e: React.MouseEvent<HTMLElement>) => {
      const target = e.target as HTMLElement;
      if (!e.currentTarget.contains(target)) return;
      if (target.closest("button, a, input, [role='menuitem']")) return;
      loadScene();
    },
    [loadScene],
  );

  const handleMenuAction = useCallback(
    (action: SceneCardMenuAction, e: React.MouseEvent) => {
      switch (action) {
        case "import":
          handleImportScene(e);
          break;
        case "edit":
          handleEditScene(e);
          break;
        case "delete":
          handleDeleteClick(e);
          break;
        case "publish":
          void handlePublishScene(e);
          break;
        case "unpublish":
          void handleUnpublishScene(e);
          break;
        case "copyPublicLink":
          void handleCopyPublicLink(e);
          break;
        case "openPublicLink":
          handleOpenPublicLink(e);
          break;
        case "archive":
          void handleArchiveChange(e, true);
          break;
        case "unarchive":
          void handleArchiveChange(e, false);
          break;
      }
    },
    [
      handleImportScene,
      handleEditScene,
      handleDeleteClick,
      handlePublishScene,
      handleUnpublishScene,
      handleCopyPublicLink,
      handleOpenPublicLink,
      handleArchiveChange,
    ],
  );

  return (
    <>
      <Card
        className="focus-visible:ring-ring cursor-pointer gap-3 overflow-hidden pt-0 transition-shadow duration-200 outline-none hover:shadow-lg focus-visible:ring-2"
        role="link"
        tabIndex={0}
        aria-label={t("menu.openScene.named", { name: item.name })}
        onClick={handleCardClick}
        onKeyDown={(e) => {
          if (e.key === "Enter" && e.target === e.currentTarget) loadScene();
        }}
      >
        <CardHeader className="p-0">
          <div className="relative aspect-video min-h-32 overflow-hidden">
            <Image
              src={item.thumbnail ?? "/placeholder.svg"}
              alt={item.name}
              fill
              sizes="(max-width: 768px) 100vw, (max-width: 1024px) 50vw, (max-width: 1280px) 33vw, (max-width: 1536px) 25vw, 20vw"
              className="object-cover transition-transform duration-200"
            />
            <div className="absolute top-3 left-3">
              <Badge variant={item.isPublished ? "default" : "secondary"}>
                {t(
                  item.isPublished
                    ? "publish.badge.public"
                    : "publish.badge.private",
                )}
              </Badge>
            </div>
            <div className="absolute bottom-0 left-0 flex gap-2">
              <Badge
                variant="secondary"
                className="bg-primary text-primary-foreground/85 rounded-l-none rounded-tr-[10px] rounded-br-none"
              >
                {item.workspaceName ?? ""}
              </Badge>
            </div>
            <div className="absolute top-3 right-3">
              <SceneCardMenu
                scene={{
                  isPublished: item.isPublished,
                  isArchived: item.isArchived,
                  workspaceId: item.workspaceId,
                  assignedCategoryIds: item.categories.map(
                    (categoryItem) => categoryItem.id,
                  ),
                }}
                workspaces={workspaces}
                categories={categories}
                onAction={handleMenuAction}
                onMoveToWorkspace={handleMoveToWorkspace}
                onToggleCategory={handleToggleCategory}
              />
            </div>
          </div>
        </CardHeader>

        <CardContent className="flex min-w-0 flex-1 flex-col gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <OverflowTooltip
              delayDuration={600}
              variant="secondary"
              sideOffset={6}
              contentClassName="max-w-[320px] text-xs leading-relaxed"
              content={item.name}
            >
              <h3 className="truncate text-lg font-semibold">{item.name}</h3>
            </OverflowTooltip>
            {item.description ? (
              <Tooltip delay={300}>
                <TooltipTrigger
                  render={
                    <span className="text-muted-foreground hover:text-foreground shrink-0">
                      <Info aria-hidden="true" />
                    </span>
                  }
                />
                <TooltipContent
                  variant="secondary"
                  sideOffset={6}
                  className="max-w-[280px] text-xs leading-relaxed"
                >
                  <div className="mb-1 text-sm font-semibold">
                    {t("labels.description")}
                  </div>
                  <div>{item.description}</div>
                </TooltipContent>
              </Tooltip>
            ) : null}
          </div>
          {/* An empty description says nothing; the card stays quieter without it. */}
          {item.description && (
            <p className="text-muted-foreground text-sm break-words">
              {item.description}
            </p>
          )}
          <div className="flex flex-wrap gap-1">
            {item.categories.map((categoryItem) => (
              <Badge
                key={categoryItem.id}
                variant="secondary"
                className="text-xs"
              >
                {categoryItem.name}
              </Badge>
            ))}
          </div>
        </CardContent>

        <CardFooter className="mt-auto">
          <div className="text-muted-foreground flex items-center gap-1 text-xs">
            {/* data-icon sizing only applies inside a Button. */}
            <Clock className="size-3 shrink-0" aria-hidden="true" />
            <span>{t("labels.updatedTimeAgo", { time: timeAgo })}</span>
          </div>
        </CardFooter>
      </Card>

      {showDeleteDialog && (
        <AlertDialog open={showDeleteDialog} onOpenChange={setShowDeleteDialog}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t("dialog.delete.title")}</AlertDialogTitle>
              <AlertDialogDescription>
                {t("dialog.delete.description", { name: item.name })}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={isDeleting}>
                {t("buttons.cancel")}
              </AlertDialogCancel>
              <AlertDialogAction
                onClick={handleConfirmDelete}
                disabled={isDeleting}
                variant="danger"
              >
                {isDeleting ? t("buttons.deleting") : t("buttons.delete")}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}

      {edit && (
        <SceneEditDialog
          open
          onOpenChange={(open) => {
            if (!open) setEdit(null);
          }}
          initial={{
            name: edit.scene.name,
            description: edit.scene.description,
            categories: edit.scene.categories.map(
              (categoryItem) => categoryItem.name,
            ),
            workspaceId: edit.scene.workspaceId,
          }}
          onConfirm={handleConfirmEdit}
        />
      )}
    </>
  );
});
