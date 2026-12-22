import { useEffect } from "react";
import { toast } from "sonner";
import { useSceneSession } from "@/hooks/scene-session-context";
import { getEditorStorageMode } from "@/lib/editor-storage-mode";
import {
  captureSceneContent,
  hasSceneContentChanged,
} from "@/lib/scene-content";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Download, Image as ImageIcon, CloudUpload } from "lucide-react";
import type { ExcalidrawImperativeAPI } from "@drawstuff/excalidraw-adapter/types";
import { useOverwriteConfirm } from "@/hooks/excalidraw/use-overwrite-confirm";
import { useAppI18n } from "@/hooks/use-app-i18n";
import { getCurrentSceneSnapshot } from "@/lib/excalidraw";
import { importFromLocalStorage } from "@/data/local-storage";
import { loadScene, openConfirmModal } from "@/lib/initialize-scene";
import { parseSharedSceneHash } from "@/lib/shared-scene-link";
import { importSharedSceneFilesBySharedSceneId } from "@/lib/import-data-from-db";
import { WORKFLOW_DIALOG_CONTENT_CLASS_NAME } from "@/components/responsive-dialog-layout";

export function OverwriteConfirmDialog({
  excalidrawAPI,
  clearCurrentSceneId,
  onSceneNotFoundError,
}: {
  excalidrawAPI: ExcalidrawImperativeAPI | null;
  clearCurrentSceneId: () => void;
  onSceneNotFoundError?: () => void;
}) {
  const {
    open,
    handleOpenChange,
    handleConfirm,
    handleClose,
    handleExportImage,
    handleSaveToDisk,
    handleUploadToCloud,
  } = useOverwriteConfirm({
    excalidrawAPI,
    onSceneNotFoundError,
  });
  const { t } = useAppI18n();
  const { getCanvasGeneration } = useSceneSession();

  function handleDialogOpenChange(nextOpen: boolean) {
    if (!nextOpen) {
      handleClose();
    }
    handleOpenChange(nextOpen);
  }

  // Listen for #json=... hash changes so we can prompt before overwriting the canvas
  useEffect(() => {
    let request = 0;
    async function loadHash() {
      const token = ++request;
      const hash = window.location.hash;
      const parsed = parseSharedSceneHash(hash);
      const current = getCurrentSceneSnapshot(excalidrawAPI);
      if (
        !parsed ||
        !current ||
        !excalidrawAPI ||
        getEditorStorageMode() !== "personal"
      )
        return;
      const generation = getCanvasGeneration();
      const content = captureSceneContent(current);
      const active = () =>
        token === request &&
        window.location.hash === hash &&
        getEditorStorageMode() === "personal" &&
        generation === getCanvasGeneration();
      try {
        if (current.elements.length && !(await openConfirmModal())) return;
        if (!active()) return;
        const [scene, files] = await Promise.all([
          loadScene(parsed.id, parsed.key, importFromLocalStorage()),
          importSharedSceneFilesBySharedSceneId(parsed.id, parsed.key),
        ]);
        if (!active()) return;
        const latest = getCurrentSceneSnapshot(excalidrawAPI);
        if (!latest || hasSceneContentChanged(latest, content)) {
          toast.info(t("toast.scene.loadCancelledByEdit"));
          return;
        }
        clearCurrentSceneId();
        excalidrawAPI.updateScene({
          elements: scene.elements,
          appState: scene.appState ?? {},
        });
        const filesToAdd = Object.values(files);
        if (filesToAdd.length > 0) excalidrawAPI.addFiles(filesToAdd);
      } catch {
        if (active()) toast.error(t("toast.scene.loadFailed"));
      } finally {
        if (token === request && window.location.hash === hash) {
          window.history.replaceState(
            {},
            document.title,
            window.location.pathname + window.location.search,
          );
        }
      }
    }
    const onHashChange = () => void loadHash();
    window.addEventListener("hashchange", onHashChange);
    return () => {
      request++;
      window.removeEventListener("hashchange", onHashChange);
    };
  }, [excalidrawAPI, clearCurrentSceneId, getCanvasGeneration, t]);

  return (
    // Replacing the canvas is answered with a button; the explicit keep action
    // (or Escape) is the "no", never an outside click.
    <Dialog
      open={open}
      onOpenChange={handleDialogOpenChange}
      disablePointerDismissal
    >
      <DialogContent
        aria-label={t("overwriteConfirm.modal.shareableLink.title")}
        className={WORKFLOW_DIALOG_CONTENT_CLASS_NAME}
        showCloseButton={false}
      >
        <DialogTitle>
          {t("overwriteConfirm.modal.shareableLink.title")}
        </DialogTitle>
        <DialogDescription className="text-muted-foreground mb-2 text-sm">
          {t("app.overwriteConfirm.modal.shareableLink.description")}
        </DialogDescription>

        <Button
          variant="destructive"
          aria-label={t("overwriteConfirm.modal.shareableLink.button")}
          onClick={handleConfirm}
        >
          {t("overwriteConfirm.modal.shareableLink.button")}
        </Button>
        <Button variant="ghost" onClick={() => handleDialogOpenChange(false)}>
          {t("overwriteConfirm.modal.shareableLink.keep")}
        </Button>

        <DialogFooter className="w-full sm:flex sm:justify-between">
          <Button
            type="button"
            variant="outline"
            aria-label={t("overwriteConfirm.action.exportToImage.button")}
            className="justify-start gap-4 sm:min-w-40 sm:justify-center sm:gap-2"
            onClick={() => handleExportImage()}
          >
            <ImageIcon data-icon="inline-start" aria-hidden="true" />
            {t("overwriteConfirm.action.exportToImage.button")}
          </Button>
          <Button
            type="button"
            variant="outline"
            aria-label={t("overwriteConfirm.action.saveToDisk.button")}
            className="justify-start gap-4 sm:min-w-40 sm:justify-center sm:gap-2"
            onClick={() => handleSaveToDisk()}
          >
            <Download data-icon="inline-start" aria-hidden="true" />
            {t("overwriteConfirm.action.saveToDisk.button")}
          </Button>
          <Button
            type="button"
            variant="outline"
            aria-label={t("app.overwriteConfirm.action.uploadToCloud.button")}
            className="justify-start gap-4 sm:min-w-40 sm:justify-center sm:gap-2"
            onClick={() => handleUploadToCloud()}
          >
            <CloudUpload data-icon="inline-start" aria-hidden="true" />
            {t("app.overwriteConfirm.action.uploadToCloud.button")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
