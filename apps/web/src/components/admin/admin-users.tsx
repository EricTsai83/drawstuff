"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { SearchIcon, ShieldCheckIcon } from "lucide-react";

import { useAdminI18n } from "@/components/admin/admin-i18n";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
} from "@/components/ui/card";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { api, type RouterInputs } from "@/trpc/react";

const PAGE_SIZE = 25;
type UserCursor = NonNullable<RouterInputs["admin"]["listUsers"]["cursor"]>;

/** User search and permissions; each row opens the user page. */
export function AdminUsers() {
  const { t } = useAdminI18n();
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [operatorsOnly, setOperatorsOnly] = useState(false);
  const [cursors, setCursors] = useState<UserCursor[]>([]);
  const heading = useRef<HTMLHeadingElement>(null);
  const cursor = cursors.at(-1);
  // Look ahead one row so the existing list API can keep returning an array.
  const users = api.admin.listUsers.useQuery({
    search,
    limit: PAGE_SIZE + 1,
    operatorsOnly,
    cursor,
  });
  const rows = users.data?.slice(0, PAGE_SIZE) ?? [];
  const last = rows.at(-1);
  const hasNext = (users.data?.length ?? 0) > PAGE_SIZE;

  function changePage(next: UserCursor[]) {
    setCursors(next);
    heading.current?.focus();
  }

  return (
    <section aria-labelledby="users-heading">
      <Card>
        <CardHeader className="border-b">
          <div>
            <h2
              ref={heading}
              tabIndex={-1}
              id="users-heading"
              className="scroll-mt-44 text-lg font-semibold"
            >
              {t("users.title")}
            </h2>
            <p className="text-muted-foreground text-sm">
              {t("users.description")}
            </p>
          </div>
          <form
            className="mt-3 flex flex-wrap items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              setSearch(searchInput.trim());
              setCursors([]);
            }}
          >
            <FieldGroup className="max-w-lg min-w-0 sm:flex-1">
              <Field>
                <FieldLabel htmlFor="admin-user-search" className="sr-only">
                  {t("users.searchLabel")}
                </FieldLabel>
                <Input
                  id="admin-user-search"
                  maxLength={200}
                  value={searchInput}
                  placeholder={t("users.searchPlaceholder")}
                  onChange={(event) => setSearchInput(event.target.value)}
                />
              </Field>
            </FieldGroup>
            <Button type="submit" variant="secondary">
              <SearchIcon data-icon="inline-start" aria-hidden="true" />
              {t("users.search")}
            </Button>
            <Button
              type="button"
              variant={operatorsOnly ? "secondary" : "ghost"}
              aria-pressed={operatorsOnly}
              onClick={() => {
                setOperatorsOnly((value) => !value);
                setCursors([]);
              }}
            >
              <ShieldCheckIcon data-icon="inline-start" aria-hidden="true" />
              {t("users.operatorsOnly")}
            </Button>
          </form>
        </CardHeader>
        <CardContent aria-busy={users.isFetching}>
          {users.isPending && (
            <div
              role="status"
              className="text-muted-foreground flex min-h-32 items-center justify-center gap-2"
            >
              <Spinner /> {t("users.loading")}
            </div>
          )}
          {users.isError && (
            <Alert variant="destructive">
              <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                {t("users.loadFailed")}
                <Button
                  variant="outline"
                  size="sm"
                  disabled={users.isFetching}
                  onClick={() => void users.refetch()}
                >
                  {t("users.retry")}
                </Button>
              </AlertDescription>
            </Alert>
          )}
          {users.isSuccess && !rows.length && (
            <p
              role="status"
              className="text-muted-foreground py-8 text-center text-sm"
            >
              {t(cursor ? "users.emptyPage" : "users.empty")}
            </p>
          )}
          {rows.length > 0 && (
            <Table className="max-md:table-fixed">
              <TableHeader>
                <TableRow>
                  <TableHead>{t("table.user")}</TableHead>
                  <TableHead className="max-md:hidden">
                    {t("table.permission")}
                  </TableHead>
                  <TableHead className="text-right max-md:hidden">
                    {t("table.scenes")}
                  </TableHead>
                  <TableHead className="text-right max-md:hidden">
                    {t("table.activeRooms")}
                  </TableHead>
                  <TableHead className="text-right max-md:w-24">
                    {t("table.actions")}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((target) => (
                  <TableRow key={target.id}>
                    <TableCell>
                      <div className="max-w-80">
                        <p className="truncate font-medium">{target.name}</p>
                        <p className="text-muted-foreground text-xs wrap-anywhere whitespace-normal">
                          {target.email}
                        </p>
                        <p className="text-muted-foreground mt-1 text-xs whitespace-normal md:hidden">
                          {t(target.isOperator ? "role.operator" : "role.user")}{" "}
                          · {t("table.scenes")} {target.sceneCount} ·{" "}
                          {t("table.activeRooms")} {target.activeRoomCount}
                        </p>
                      </div>
                    </TableCell>
                    <TableCell className="max-md:hidden">
                      {target.isOperator ? (
                        <Badge variant="secondary">{t("role.operator")}</Badge>
                      ) : (
                        <Badge variant="outline">{t("role.user")}</Badge>
                      )}
                    </TableCell>
                    <TableCell className="text-right tabular-nums max-md:hidden">
                      {target.sceneCount}
                    </TableCell>
                    <TableCell className="text-right tabular-nums max-md:hidden">
                      {target.activeRoomCount}
                    </TableCell>
                    <TableCell className="text-right">
                      <Link
                        aria-label={t("users.manageLabel", {
                          email: target.email,
                        })}
                        href={`/admin/users/${encodeURIComponent(target.id)}`}
                        className={buttonVariants({
                          variant: "outline",
                          size: "sm",
                        })}
                      >
                        {t("users.manage")}
                      </Link>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
        {(cursor ?? hasNext) && (
          <CardFooter className="flex-wrap justify-between gap-2">
            <span role="status" className="text-muted-foreground tabular-nums">
              {t("users.page", { page: cursors.length + 1 })}
            </span>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={!cursor}
                onClick={() => changePage(cursors.slice(0, -1))}
              >
                {t("users.previous")}
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={!hasNext || users.isFetching}
                onClick={() => {
                  if (last)
                    changePage([
                      ...cursors,
                      { createdAt: last.createdAt, id: last.id },
                    ]);
                }}
              >
                {t("users.next")}
              </Button>
            </div>
          </CardFooter>
        )}
      </Card>
    </section>
  );
}
