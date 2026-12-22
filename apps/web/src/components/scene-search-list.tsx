"use client";

import { CollaborationRoomList } from "@/components/collaboration-room-list";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@/components/ui/tabs";
import { Activity, useMemo, useEffect, useState, useRef, useId } from "react";
import { useQueryState } from "nuqs";
import { z } from "zod";
import {
  RotateCcw,
  Search,
  Settings2,
  SlidersHorizontal,
  Tag,
} from "lucide-react";
import Link from "next/link";
import { Input } from "@/components/ui/input";
import {
  SceneCard,
  type SceneCardCategoryOption,
  type SceneCardWorkspaceOption,
} from "./scene-card";
import { SceneGridSkeleton } from "@/components/skeleton/scene-grid-skeleton";
import { api, type RouterOutputs } from "@/trpc/react";
import { WorkspaceSelector } from "@/components/excalidraw/workspace-selector";
import { useWorkspaceOptions } from "@/hooks/use-workspace-options";
import { useAppI18n } from "@/hooks/use-app-i18n";
import { Button } from "@/components/ui/button";
import { CategoryManagementDialog } from "@/components/category-management-dialog";
import { useIsInRouteOverlay } from "@/components/route-overlay-context";
import { routes } from "@/lib/routes";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Field,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { SCENE_GRID_CLASS_NAME } from "@/components/scene-grid-layout";
import { cn } from "@/lib/utils";

type SceneListItem =
  RouterOutputs["scene"]["getUserScenesInfinite"]["items"][number];
type SceneInfinitePage = RouterOutputs["scene"]["getUserScenesInfinite"];
type PublishFilter = "all" | "public" | "private";
type ArchiveFilter = "active" | "archived";

export function SceneSearchList({
  showHeading = true,
  initialWorkspaces,
}: {
  showHeading?: boolean;
  initialWorkspaces?: RouterOutputs["workspace"]["listWithMeta"];
}) {
  // modal 內的設定頁導航要留在同一個 history entry；整頁模式維持 push。
  const isInRouteOverlay = useIsInRouteOverlay();
  const { t } = useAppI18n();
  const [workspaceId, setWorkspaceId] = useQueryState("workspaceId");
  const [searchInput, setSearchInput] = useQueryState("search", {
    defaultValue: "",
    clearOnDefault: true,
  });
  // Keep the URL current, but only fetch once typing pauses. Deep links
  // start with the right query on the very first render.
  const [searchQuery, setSearchQuery] = useState(searchInput);
  useEffect(() => {
    if (searchInput === searchQuery) return;
    const timer = setTimeout(() => setSearchQuery(searchInput), 250);
    return () => clearTimeout(timer);
  }, [searchInput, searchQuery]);
  const [publishFilter, setPublishFilter] = useQueryState("publish", {
    defaultValue: "all",
    clearOnDefault: true,
    parse: (value): PublishFilter =>
      value === "public" || value === "private" ? value : "all",
  });
  const [archiveFilter, setArchiveFilter] = useQueryState("archive", {
    defaultValue: "active",
    clearOnDefault: true,
    parse: (value): ArchiveFilter =>
      value === "archived" ? "archived" : "active",
  });
  const [categoryFilter, setCategoryFilter] = useQueryState("category", {
    defaultValue: "",
    clearOnDefault: true,
  });
  const [view, setView] = useQueryState("view", {
    defaultValue: "scenes",
    clearOnDefault: true,
    parse: (value): DashboardView => (value === "rooms" ? "rooms" : "scenes"),
  });
  const scenesActive = view === "scenes";
  const {
    workspaces,
    lastActiveWorkspaceId,
    defaultWorkspaceId,
    isPending: isLoadingWorkspaces,
    isFetchingWorkspaces,
    isError: isWorkspaceError,
    refetch: refetchWorkspaces,
  } = useWorkspaceOptions({
    enabled: scenesActive,
    initialData: initialWorkspaces,
  });
  const [manageCategoriesOpen, setManageCategoriesOpen] = useState(false);
  const {
    data: categories,
    isError: isCategoriesError,
    refetch: refetchCategories,
  } = api.category.list.useQuery(undefined, { enabled: scenesActive });
  const activeArchiveFilter: ArchiveFilter =
    archiveFilter === "archived" ? "archived" : "active";
  const activePublishFilter: PublishFilter =
    publishFilter === "public" || publishFilter === "private"
      ? publishFilter
      : "all";

  // URL 上的分類參數必須是合法 UUID 才拿去過濾，避免無效輸入打到後端
  const activeCategoryId = z.uuid().safeParse(categoryFilter).success
    ? categoryFilter
    : undefined;

  // 分類被刪除（或參數無效）時自動清掉篩選
  useEffect(() => {
    if (!scenesActive || !categoryFilter || !categories) return;
    if (!categories.some((c) => c.id === categoryFilter)) {
      void setCategoryFilter("");
    }
  }, [scenesActive, categoryFilter, categories, setCategoryFilter]);

  const queryWorkspace = useMemo(
    () => workspaces.find((workspace) => workspace.id === workspaceId),
    [workspaces, workspaceId],
  );
  const effectiveWorkspaceId =
    queryWorkspace?.id ?? lastActiveWorkspaceId ?? defaultWorkspaceId;
  const selectedWorkspace = useMemo(
    () => workspaces.find((workspace) => workspace.id === effectiveWorkspaceId),
    [effectiveWorkspaceId, workspaces],
  );

  useEffect(() => {
    if (
      !scenesActive ||
      !workspaceId ||
      isLoadingWorkspaces ||
      isFetchingWorkspaces ||
      isWorkspaceError
    )
      return;
    if (!queryWorkspace) {
      void setWorkspaceId(null);
    }
  }, [
    scenesActive,
    workspaceId,
    queryWorkspace,
    isLoadingWorkspaces,
    isFetchingWorkspaces,
    isWorkspaceError,
    setWorkspaceId,
  ]);

  const {
    data,
    isPending,
    isError,
    isFetchingNextPage,
    hasNextPage,
    fetchNextPage,
    refetch,
  } = api.scene.getUserScenesInfinite.useInfiniteQuery(
    {
      limit: 10,
      workspaceId: effectiveWorkspaceId,
      categoryId: activeCategoryId,
      search: searchQuery || undefined,
      archived: activeArchiveFilter === "archived",
      isPublished:
        activePublishFilter === "all"
          ? undefined
          : activePublishFilter === "public",
    },
    {
      getNextPageParam: (last: SceneInfinitePage) => last.nextCursor,
      enabled: scenesActive && !!effectiveWorkspaceId,
      refetchOnWindowFocus: true,
      refetchOnReconnect: true,
    },
  );
  const isLoading =
    isLoadingWorkspaces || (!!effectiveWorkspaceId && isPending);
  const workspaceUnavailable = isWorkspaceError && !effectiveWorkspaceId;

  // 當 workspace 或搜尋字串變動時，React Query 會依 key 自動重置/重新抓取。
  const isFirstScrollResetRef = useRef(true);
  useEffect(() => {
    // 首次 mount 不捲動，避免重設 overlay 底下畫布的捲動位置
    if (isFirstScrollResetRef.current) {
      isFirstScrollResetRef.current = false;
      return;
    }
    // 變動時滾回頂部，避免 UX 不連貫
    window?.scrollTo?.({ top: 0, behavior: "instant" as ScrollBehavior });
  }, [
    effectiveWorkspaceId,
    searchQuery,
    activeCategoryId,
    activeArchiveFilter,
  ]);

  // 搜尋與 publish/archive/category 篩選皆由 server 處理，client 不再重複過濾。
  const allItems = useMemo<SceneListItem[]>(() => {
    const pages: SceneInfinitePage[] = data?.pages ?? [];
    const aggregated: SceneListItem[] = [];
    for (const p of pages) {
      aggregated.push(...p.items);
    }
    return aggregated;
  }, [data]);

  // IntersectionObserver sentinel
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = sentinelRef.current;
    if (!scenesActive || !el) return;
    if (!hasNextPage) return;

    const bottomMarginPx = Math.max(600, Math.round(window.innerHeight * 0.8));
    const observer = new IntersectionObserver(
      (entries) => {
        const first = entries[0];
        if (
          first &&
          first.isIntersecting &&
          hasNextPage &&
          !isFetchingNextPage
        ) {
          void fetchNextPage();
        }
      },
      {
        root: null,
        rootMargin: `0px 0px ${bottomMarginPx}px 0px`,
        threshold: 0,
      },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [scenesActive, hasNextPage, isFetchingNextPage, fetchNextPage]);

  // A search, category, publish or archive filter turns the page into results.
  const isFiltering =
    !!searchQuery ||
    !!activeCategoryId ||
    activePublishFilter !== "all" ||
    activeArchiveFilter === "archived";
  // Split items into "Recently modified by you" and "Your scenes" sections
  const recentlyModifiedItems = allItems.slice(0, 5);
  const yourSceneItems = allItems.slice(5);

  return (
    <div className="flex max-w-full min-w-0 flex-col gap-5 overflow-x-clip p-4 pt-0 sm:p-6 sm:pt-0">
      {showHeading && (
        <h1 className="pt-6 text-center text-2xl font-semibold sm:pt-10 lg:text-3xl">
          {t("dashboard.title")}
        </h1>
      )}
      <Tabs
        value={view}
        onValueChange={(value) =>
          void setView(value === "rooms" ? "rooms" : "scenes")
        }
      >
        <TabsList aria-label={t("dashboard.title")}>
          <TabsTab value="scenes">{t("dashboard.tabs.scenes")}</TabsTab>
          <TabsTab value="rooms">{t("collaboration.rooms.title")}</TabsTab>
        </TabsList>
        {/* Preserve pagination and retained room intents while inactive. */}
        <TabsPanel value="rooms" keepMounted>
          <CollaborationRoomList active={!scenesActive} />
        </TabsPanel>
        <TabsPanel value="scenes" keepMounted>
          {/* Header Section */}
          <div className="flex flex-col gap-4 pb-2 sm:pb-4">
            <div className="flex w-full items-center gap-2 lg:justify-end">
              <div className="min-w-0 flex-1 lg:max-w-80">
                {/* The selector also subscribes to workspace data. */}
                <Activity mode={scenesActive ? "visible" : "hidden"}>
                  <WorkspaceSelector
                    options={workspaces}
                    value={effectiveWorkspaceId}
                    onChange={(workspace) => void setWorkspaceId(workspace.id)}
                  />
                </Activity>
              </div>
              {selectedWorkspace ? (
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={t("dashboard.workspace.manage")}
                  render={
                    <Link
                      href={routes.workspaceSettings(selectedWorkspace.id)}
                      replace={isInRouteOverlay}
                    />
                  }
                  nativeButton={false}
                >
                  <Settings2 />
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={t("dashboard.workspace.manage")}
                  disabled
                >
                  <Settings2 />
                </Button>
              )}
            </div>
          </div>

          <div className="flex min-w-0 flex-col gap-3">
            <SceneSearchBar
              searchQuery={searchInput}
              onSearchChange={setSearchInput}
            />
            <DashboardFilters
              publish={activePublishFilter}
              archive={activeArchiveFilter}
              category={activeCategoryId}
              categories={categories ?? []}
              onPublishChange={(value) => void setPublishFilter(value)}
              onArchiveChange={(value) => void setArchiveFilter(value)}
              onCategoryChange={(id) => void setCategoryFilter(id ?? "")}
              onManageCategories={() => setManageCategoriesOpen(true)}
            />
            {/* 分類查詢單獨失敗時就地提示並提供重試，不遮蔽已載入的場景清單；
            場景查詢也失敗時交由下方整頁錯誤狀態統一處理（其重試會一併重試分類） */}
            {isCategoriesError && !isError && !workspaceUnavailable && (
              <div className="text-muted-foreground flex items-center gap-2 text-sm">
                <span>{t("dashboard.categoriesLoadFailed")}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => void refetchCategories()}
                >
                  <RotateCcw data-icon="inline-start" />
                  {t("buttons.retry")}
                </Button>
              </div>
            )}
          </div>
          <CategoryManagementDialog
            open={scenesActive && manageCategoriesOpen}
            onOpenChange={setManageCategoriesOpen}
          />

          {isError || workspaceUnavailable ? (
            <div
              className="border-border border-t py-12 text-center"
              role="alert"
            >
              <div className="text-muted-foreground text-lg">
                {t("dashboard.loadFailed")}
              </div>
              <div className="text-muted-foreground mt-2 text-sm">
                {t("dashboard.loadFailed.hint")}
              </div>
              <Button
                type="button"
                variant="outline"
                className="mt-4"
                onClick={() => {
                  if (workspaceUnavailable) void refetchWorkspaces();
                  else void refetch();
                  if (isCategoriesError) void refetchCategories();
                }}
              >
                <RotateCcw data-icon="inline-start" />
                {t("buttons.retry")}
              </Button>
            </div>
          ) : (
            <>
              {isLoading ? (
                <section className="flex flex-col gap-4 border-t pt-4">
                  <SceneGridSkeleton count={5} />
                </section>
              ) : allItems.length === 0 ? (
                // One empty state that says why: a filter matched nothing,
                // nothing is archived, or this is a new account.
                <div className="border-border border-t py-12 text-center">
                  <div className="text-muted-foreground text-lg">
                    {t(
                      isFiltering
                        ? activeArchiveFilter === "archived"
                          ? "dashboard.noArchivedScenes"
                          : "dashboard.noScenesFound"
                        : "dashboard.noScenesYet",
                    )}
                  </div>
                  <div className="text-muted-foreground mt-2 text-sm">
                    {t(
                      isFiltering
                        ? activeArchiveFilter === "archived"
                          ? "dashboard.noArchivedScenes.hint"
                          : "dashboard.noScenesFound.hint"
                        : "dashboard.noScenesYet.hint",
                    )}
                  </div>
                  {!isFiltering && (
                    <Button
                      className="mt-5"
                      render={<Link href={routes.canvas} />}
                      nativeButton={false}
                    >
                      {t("dashboard.openEditor")}
                    </Button>
                  )}
                </div>
              ) : (
                <>
                  {/* While searching or filtering, one list of results; the
                      "recent" split only describes the unfiltered library. */}
                  <section className="flex flex-col gap-4">
                    <div className="border-border border-t pt-4">
                      <h2 className="text-lg font-medium">
                        {t(
                          isFiltering
                            ? "dashboard.results"
                            : "dashboard.recentlyModified",
                        )}
                      </h2>
                    </div>
                    <SceneGrid
                      items={isFiltering ? allItems : recentlyModifiedItems}
                      workspaces={workspaces}
                      categories={categories}
                    />
                  </section>

                  {!isFiltering &&
                    (yourSceneItems.length > 0 || hasNextPage) && (
                      <section className="flex flex-col gap-4">
                        <div className="border-border border-t pt-4">
                          <h2 className="text-lg font-medium">
                            {t("dashboard.yourScenes")}
                          </h2>
                        </div>
                        <SceneGrid
                          items={yourSceneItems}
                          workspaces={workspaces}
                          categories={categories}
                        />
                      </section>
                    )}
                  {/* One sentinel for both layouts: the observer is attached
                      once, so a swapped node would stop infinite scroll. */}
                  <div ref={sentinelRef} />
                  {isFetchingNextPage && <SceneGridSkeleton count={5} />}
                  {!hasNextPage &&
                    !isFetchingNextPage &&
                    (isFiltering || yourSceneItems.length > 0) && (
                      <div className="text-muted-foreground py-6 text-center text-sm">
                        {t("dashboard.reachedEnd")}
                      </div>
                    )}
                </>
              )}

              {/* Show results count if searching */}
              {!isLoading && searchQuery && (
                <SceneResultsCount
                  loadedCount={allItems.length}
                  searchQuery={searchQuery}
                />
              )}
            </>
          )}
        </TabsPanel>
      </Tabs>
    </div>
  );
}

type DashboardView = "scenes" | "rooms";

type DashboardFiltersProps = {
  categories: Array<{ id: string; name: string; sceneCount: number }>;
  publish: PublishFilter;
  archive: ArchiveFilter;
  category: string | undefined;
  onPublishChange: (value: PublishFilter) => void;
  onArchiveChange: (value: ArchiveFilter) => void;
  onCategoryChange: (categoryId: string | undefined) => void;
  onManageCategories: () => void;
};

function DashboardFilters({
  categories,
  publish,
  archive,
  category,
  onPublishChange,
  onArchiveChange,
  onCategoryChange,
  onManageCategories,
}: DashboardFiltersProps) {
  const { t } = useAppI18n();
  const activeCount =
    Number(publish !== "all") +
    Number(archive !== "active") +
    Number(Boolean(category));
  const clear = (): void => {
    onPublishChange("all");
    onArchiveChange("active");
    onCategoryChange(undefined);
  };
  const trigger = (
    <Button type="button" variant="outline" className="w-full sm:w-auto">
      <SlidersHorizontal data-icon="inline-start" />
      {t("dashboard.filters")}
      {activeCount > 0 && ` (${activeCount})`}
    </Button>
  );

  return (
    <>
      <div className="sm:hidden">
        <Dialog>
          <DialogTrigger render={trigger} />
          <DialogContent className="max-h-(--app-dialog-max-height) overflow-y-auto">
            <DialogHeader>
              <DialogTitle>{t("dashboard.filters")}</DialogTitle>
              <DialogDescription>
                {t("dashboard.filters.description")}
              </DialogDescription>
            </DialogHeader>
            <FilterFields
              {...{
                categories,
                publish,
                archive,
                category,
                onPublishChange,
                onArchiveChange,
                onCategoryChange,
                onManageCategories,
              }}
            />
            <DialogFooter showCloseButton>
              <Button type="button" variant="ghost" onClick={clear}>
                <RotateCcw data-icon="inline-start" />
                {t("dashboard.filters.clear")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
      <div className="hidden sm:block lg:hidden">
        <Popover>
          <PopoverTrigger render={trigger} />
          <PopoverContent align="end" className="w-96 max-w-[calc(100vw-3rem)]">
            <FilterFields
              {...{
                categories,
                publish,
                archive,
                category,
                onPublishChange,
                onArchiveChange,
                onCategoryChange,
                onManageCategories,
              }}
            />
            <Button type="button" variant="ghost" size="sm" onClick={clear}>
              <RotateCcw data-icon="inline-start" />
              {t("dashboard.filters.clear")}
            </Button>
          </PopoverContent>
        </Popover>
      </div>
      <div className="hidden lg:block">
        <FilterFields
          layout="toolbar"
          {...{
            categories,
            publish,
            archive,
            category,
            onPublishChange,
            onArchiveChange,
            onCategoryChange,
            onManageCategories,
          }}
        />
      </div>
    </>
  );
}

function FilterFields({
  categories,
  publish,
  archive,
  category,
  onPublishChange,
  onArchiveChange,
  onCategoryChange,
  onManageCategories,
  layout = "stacked",
}: DashboardFiltersProps & { layout?: "stacked" | "toolbar" }) {
  const { t } = useAppI18n();
  const id = useId();
  const isToolbar = layout === "toolbar";
  const publishOptions: Array<{ value: PublishFilter; label: string }> = [
    { value: "all", label: t("dashboard.filter.all") },
    { value: "public", label: t("dashboard.filter.public") },
    { value: "private", label: t("dashboard.filter.private") },
  ];
  const archiveOptions: Array<{ value: ArchiveFilter; label: string }> = [
    { value: "active", label: t("dashboard.archive.active") },
    { value: "archived", label: t("dashboard.archive.archived") },
  ];

  return (
    <FieldGroup
      className={cn(
        isToolbar &&
          "grid grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)_minmax(10rem,0.8fr)_auto] items-end gap-4",
      )}
    >
      <FieldSet className={cn("gap-2", isToolbar && "min-w-0")}>
        <FieldLegend variant="label">
          {t("dashboard.filters.publish")}
        </FieldLegend>
        <RadioGroup
          className="flex min-h-8 flex-wrap items-center gap-x-4 gap-y-2"
          value={publish}
          onValueChange={(value) => onPublishChange(value as PublishFilter)}
        >
          {publishOptions.map((option) => (
            <Field
              key={option.value}
              orientation="horizontal"
              className="w-auto gap-2"
            >
              <RadioGroupItem
                value={option.value}
                id={`${id}-publish-${option.value}`}
              />
              <FieldLabel htmlFor={`${id}-publish-${option.value}`}>
                {option.label}
              </FieldLabel>
            </Field>
          ))}
        </RadioGroup>
      </FieldSet>
      <FieldSet className={cn("gap-2", isToolbar && "min-w-0")}>
        <FieldLegend variant="label">
          {t("dashboard.filters.archive")}
        </FieldLegend>
        <RadioGroup
          className="flex min-h-8 flex-wrap items-center gap-x-4 gap-y-2"
          value={archive}
          onValueChange={(value) => onArchiveChange(value as ArchiveFilter)}
        >
          {archiveOptions.map((option) => (
            <Field
              key={option.value}
              orientation="horizontal"
              className="w-auto gap-2"
            >
              <RadioGroupItem
                value={option.value}
                id={`${id}-archive-${option.value}`}
              />
              <FieldLabel htmlFor={`${id}-archive-${option.value}`}>
                {option.label}
              </FieldLabel>
            </Field>
          ))}
        </RadioGroup>
      </FieldSet>
      <Field className={cn("max-w-64", isToolbar && "max-w-none min-w-0")}>
        <FieldLabel>{t("dashboard.filters.category")}</FieldLabel>
        <Select
          value={category ?? "all"}
          onValueChange={(value) =>
            onCategoryChange(
              value == null || value === "all" ? undefined : value,
            )
          }
        >
          <SelectTrigger className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem value="all">{t("dashboard.category.all")}</SelectItem>
              {categories.map((option) => (
                <SelectItem key={option.id} value={option.id}>
                  {option.name}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      </Field>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className={cn(
          "justify-start",
          isToolbar && "self-end whitespace-nowrap",
        )}
        onClick={onManageCategories}
        aria-label={t("dashboard.category.manage")}
        title={t("dashboard.category.manage")}
      >
        <Tag data-icon="inline-start" />
        {t("dashboard.category.manage")}
      </Button>
    </FieldGroup>
  );
}

type SceneSearchBarProps = {
  searchQuery: string;
  onSearchChange: (value: string) => void;
};

function SceneSearchBar({ searchQuery, onSearchChange }: SceneSearchBarProps) {
  const { t } = useAppI18n();
  const [composition, setComposition] = useState<string | null>(null);
  return (
    <div className="relative">
      <Search
        className="text-muted-foreground absolute top-1/2 left-3 size-4 -translate-y-1/2"
        aria-hidden="true"
      />
      <Input
        type="text"
        aria-label={t("search.placeholder")}
        placeholder={t("search.placeholder")}
        value={composition ?? searchQuery}
        onCompositionStart={(event) =>
          setComposition(event.currentTarget.value)
        }
        onCompositionEnd={(event) => {
          setComposition(null);
          onSearchChange(event.currentTarget.value);
        }}
        onChange={(event) => {
          if (composition !== null) setComposition(event.target.value);
          else onSearchChange(event.target.value);
        }}
        className="h-10 pl-10 text-base"
      />
    </div>
  );
}

type SceneResultsCountProps = {
  loadedCount: number;
  searchQuery: string;
};

function SceneResultsCount({
  loadedCount,
  searchQuery,
}: SceneResultsCountProps) {
  const { t } = useAppI18n();
  return (
    <div className="text-muted-foreground text-sm">
      {t("search.resultsCount", { count: loadedCount, query: searchQuery })}
    </div>
  );
}

type SceneGridProps = {
  items: SceneListItem[];
  workspaces: SceneCardWorkspaceOption[];
  categories: SceneCardCategoryOption[] | undefined;
};

function SceneGrid({ items, workspaces, categories }: SceneGridProps) {
  return (
    <div className={SCENE_GRID_CLASS_NAME}>
      {items.map((item) => (
        <SceneCard
          key={item.id}
          item={item}
          workspaces={workspaces}
          categories={categories}
        />
      ))}
    </div>
  );
}
