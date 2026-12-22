"use client";

import { useCallback } from "react";
import { toast } from "sonner";
import { useSceneSession } from "@/hooks/scene-session-context";
import { useAppI18n } from "@/hooks/use-app-i18n";
import { getEditorStorageMode } from "@/lib/editor-storage-mode";
import { api } from "@/trpc/react";

/** The editor already applied the name locally. Only rename its own cloud revision. */
export function useSceneRename() {
  const { t } = useAppI18n();
  const utils = api.useUtils();
  const {
    getCurrentSceneIdentity,
    acknowledgeSceneMetadata,
    markCurrentSceneDirty,
  } = useSceneSession();
  const { mutateAsync } = api.scene.renameScene.useMutation();

  return useCallback(
    async (name: string) => {
      if (getEditorStorageMode() !== "personal") return;
      const { id, revision } = getCurrentSceneIdentity();
      if (!id) return;
      if (revision === undefined) {
        markCurrentSceneDirty();
        toast.error(t("errors.failedToUpdateSceneName"));
        return;
      }
      try {
        const result = await mutateAsync({
          id,
          name,
          expectedRevision: revision,
        });
        acknowledgeSceneMetadata(result);
      } catch (error) {
        const current = getCurrentSceneIdentity();
        if (
          getEditorStorageMode() !== "personal" ||
          current.id !== id ||
          current.revision !== revision
        )
          return;
        markCurrentSceneDirty();
        const code = (error as { data?: { code?: string } })?.data?.code;
        toast.error(
          t(
            code === "CONFLICT"
              ? "toast.scene.remoteConflict"
              : "errors.failedToUpdateSceneName",
          ),
        );
      } finally {
        void utils.scene.getUserScenesInfinite.invalidate();
        void utils.scene.getScene.invalidate({ id });
      }
    },
    [
      acknowledgeSceneMetadata,
      getCurrentSceneIdentity,
      markCurrentSceneDirty,
      mutateAsync,
      t,
      utils,
    ],
  );
}
