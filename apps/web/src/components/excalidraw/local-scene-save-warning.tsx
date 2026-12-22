"use client";

import { useSyncExternalStore } from "react";
import {
  getLocalSceneSaveIssue,
  getServerLocalSceneSaveIssue,
  subscribeLocalSceneSaveStatus,
} from "@/data/local-scene-save-status";
import { useAppI18n } from "@/hooks/use-app-i18n";

export function LocalSceneSaveWarning() {
  const issue = useSyncExternalStore(
    subscribeLocalSceneSaveStatus,
    getLocalSceneSaveIssue,
    getServerLocalSceneSaveIssue,
  );
  const { t } = useAppI18n();
  if (!issue) return null;
  return (
    <div
      role="alert"
      className="bg-destructive text-destructive-foreground shrink-0 px-4 py-2 text-sm"
    >
      {t(
        issue === "other-tab" ? "storage.otherTab" : "storage.localSaveFailed",
      )}
    </div>
  );
}
