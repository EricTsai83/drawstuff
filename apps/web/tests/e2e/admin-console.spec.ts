import { createHmac, randomUUID } from "node:crypto";

import { expect, test, type Page } from "@playwright/test";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import * as schema from "../../src/server/db/schema";

/**
 * The admin console against a real PostgreSQL: the only e2e that needs one,
 * so it is opt-in. Run with a disposable database on the config's safe URL
 * and fake external credentials, e.g.
 *
 *   docker run -d -p 127.0.0.1:65432:5432 -e POSTGRES_USER=drawstuff \
 *     -e POSTGRES_PASSWORD=drawstuff -e POSTGRES_DB=drawstuff_e2e postgres:17
 *   SKIP_ENV_VALIDATION=1 POSTGRES_URL=<that URL> pnpm exec drizzle-kit push --force
 *   DRAWSTUFF_E2E_DATABASE=1 BETTER_AUTH_SECRET=e2e-secret \
 *     UPLOADTHING_TOKEN=fake UPSTASH_REDIS_REST_URL=http://127.0.0.1:9 \
 *     UPSTASH_REDIS_REST_TOKEN=fake \
 *     pnpm test:e2e tests/e2e/admin-console.spec.ts --project chromium-desktop
 *
 * Fake storage credentials matter: nothing here may reach production
 * storage, and "Run maintenance now" deletes queued objects.
 */
const DATABASE_URL =
  "postgres://drawstuff:drawstuff@127.0.0.1:65432/drawstuff_e2e";
const enabled = process.env.DRAWSTUFF_E2E_DATABASE === "1";

const ADMIN = "e2e-admin";
const TARGET = "e2e-target";
const ROOM_OPEN = "e2e-room-storage-open";
const SHARED = "e2e-shared-link";

test.describe.configure({ mode: "serial" });
test.skip(!enabled, "needs the disposable e2e PostgreSQL");

let sessionToken = "";

test.beforeAll(async () => {
  if (!enabled) return;
  const client = postgres(DATABASE_URL, { max: 1 });
  const db = drizzle(client, { schema });
  try {
    const tables = await client<{ tablename: string }[]>`
      select tablename from pg_tables
      where schemaname = 'public' and tablename like 'drawstuff_%'`;
    await db.execute(
      sql.raw(
        `truncate ${tables.map((t) => `"${t.tablename}"`).join(", ")} cascade`,
      ),
    );

    const now = new Date();
    const hourAgo = new Date(now.getTime() - 2 * 60 * 60_000);
    await db.insert(schema.user).values([
      {
        id: ADMIN,
        name: "E2E Admin",
        email: "admin@e2e.test",
        emailVerified: true,
      },
      { id: TARGET, name: "E2E Target", email: "target@e2e.test" },
    ]);
    await db.insert(schema.adminGrant).values({
      userId: ADMIN,
      role: "operator",
      grantSource: "bootstrap",
    });
    sessionToken = randomUUID();
    await db.insert(schema.session).values([
      {
        id: randomUUID(),
        token: sessionToken,
        userId: ADMIN,
        expiresAt: new Date(now.getTime() + 60 * 60_000),
        createdAt: now,
        updatedAt: now,
      },
      {
        id: randomUUID(),
        token: randomUUID(),
        userId: TARGET,
        expiresAt: new Date(now.getTime() + 60 * 60_000),
        createdAt: now,
        updatedAt: now,
      },
    ]);
    await db.insert(schema.scene).values({
      userId: TARGET,
      name: "E2E published scene",
      isPublished: true,
      publishedSlug: "e2e-published",
      publishedAt: now,
    });
    await db.insert(schema.sharedScene).values({
      sharedSceneId: SHARED,
      ownerId: TARGET,
      compressedData: Buffer.from("e2e"),
    });
    await db.insert(schema.collaborationRoom).values({
      roomId: ROOM_OPEN,
      ownerId: TARGET,
      status: "ended",
      storageState: "ready",
      endedAt: hourAgo,
    });
    await db.insert(schema.deferredFileCleanup).values({
      utFileKey: "e2e-failed-key",
      reason: "delete-scene",
      status: "failed",
      attempts: 6,
      lastError: "storage refused",
    });
    await db.insert(schema.maintenanceRun).values({
      trigger: "cron",
      status: "succeeded",
      startedAt: hourAgo,
      report: JSON.stringify({
        failed: 0,
        jobs: [
          {
            name: "record-retention",
            status: "ok",
            detail: { auditEvents: 0 },
          },
          {
            name: "drain-cleanup-queue",
            status: "ok",
            detail: { processed: 0, remaining: 0 },
          },
        ],
      }),
    });
  } finally {
    await client.end();
  }
});

/** Signs in as the seeded operator with a real Better Auth session cookie. */
async function signIn(page: Page) {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret) throw new Error("BETTER_AUTH_SECRET must be set for this run");
  const signature = createHmac("sha256", secret)
    .update(sessionToken)
    .digest("base64");
  const url = new URL(test.info().project.use.baseURL ?? "");
  await page.context().addCookies([
    {
      name: "better-auth.session_token",
      value: encodeURIComponent(`${sessionToken}.${signature}`),
      domain: url.hostname,
      path: "/",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
}

/** Types the target ID into the confirmation of an irreversible action. */
async function confirmTyped(page: Page, targetId: string, label: string) {
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Enter the target ID to confirm").fill(targetId);
  await dialog.getByRole("button", { name: label }).click();
  await expect(dialog).toBeHidden();
}

/** Confirms a reversible action, which asks once without typing. */
async function confirmOnce(page: Page, label: string) {
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("Enter the target ID to confirm")).toHaveCount(
    0,
  );
  await dialog.getByRole("button", { name: label }).click();
  await expect(dialog).toBeHidden();
}

test.beforeEach(({}, testInfo) => {
  test.skip(
    testInfo.project.name !== "chromium-desktop",
    "the console is a desktop operator tool",
  );
});

/** Opens an admin page from the shared navigation, as an operator would. */
async function openPage(page: Page, name: string) {
  await page
    .getByRole("navigation", { name: "Admin pages" })
    .getByRole("link", { name, exact: true })
    .click();
  await expect(
    page
      .getByRole("navigation", { name: "Admin pages" })
      .getByRole("link", { name, exact: true }),
  ).toHaveAttribute("aria-current", "page");
}

test("every page is reachable from the navigation with its sections", async ({
  page,
}) => {
  await signIn(page);
  await page.goto("/admin");
  await expect(
    page.getByRole("heading", { level: 1, name: "Operations" }),
  ).toBeVisible();

  const sections: [string, (string | RegExp)[]][] = [
    ["Overview", ["System overview", "Needs attention"]],
    ["Users", ["Users and permissions"]],
    ["Rooms", ["Room lookup"]],
    // The heading includes the count once the seeded failure has loaded.
    ["Data", ["Data release", /^Failed file cleanup\s*1$/]],
    ["Maintenance", ["Maintenance"]],
    ["Controls", ["Controls"]],
    ["Audit log", ["Recent audit log"]],
  ];
  for (const [name, headings] of sections) {
    await openPage(page, name);
    for (const heading of headings)
      await expect(
        page.getByRole("heading", { level: 2, name: heading, exact: true }),
      ).toBeVisible();
    await page.screenshot({
      path: test.info().outputPath(`page-${name.replace(" ", "-")}.png`),
      fullPage: true,
    });
  }
  // The signed-in operator's internal ID is no longer printed on every page.
  await expect(page.getByText(/administrator ID/i)).toHaveCount(0);

  await openPage(page, "Data");

  // Data release: every kind is listed, the fence says why it is kept.
  const release = page.locator("section", {
    has: page.locator("#release-heading"),
  });
  await expect(release.getByRole("row")).toHaveCount(18);
  await expect(
    release.getByRole("row", { name: /Room creation fences/ }),
  ).toContainText("Kept on purpose");
  await expect(release.getByText(/^Neon: /)).toBeVisible();
  // Sizes that Neon cannot measure say why instead of showing a dash.
  await expect(
    release.getByRole("row", { name: /Unreferenced storage objects/ }),
  ).toContainText("Scan to measure");

  // Maintenance: the seeded run and an unreachable Worker in this sandbox.
  await openPage(page, "Maintenance");
  const maintenance = page.locator("section", {
    has: page.locator("#maintenance-heading"),
  });
  await expect(maintenance.getByText("drain-cleanup-queue")).toBeVisible();
  await expect(maintenance.getByText(/Unreachable/)).toBeVisible();
  await expect(
    maintenance.getByRole("link", { name: /Cloudflare events/ }),
  ).toHaveAttribute("href", /dash\.cloudflare\.com/);

  await openPage(page, "Data");
  await page.screenshot({
    path: test.info().outputPath("admin-data.png"),
    fullPage: true,
  });
});

test("operators fix anomalies, toggle collaboration, and set limits", async ({
  page,
}) => {
  await signIn(page);
  await page.goto("/admin");

  // Close the storage of an ended room whose fence never arrived.
  const anomalies = page.locator("section", {
    has: page.locator("#anomalies-heading"),
  });
  await expect(anomalies.getByText(ROOM_OPEN)).toBeVisible();
  await anomalies.getByRole("button", { name: "Close storage" }).click();
  await confirmTyped(page, ROOM_OPEN, "Close storage");
  await expect(page.getByText("Room storage closed.")).toBeVisible();
  await expect(anomalies.getByText(ROOM_OPEN)).toHaveCount(0);

  // The anomaly links to the failed cleanup on the Data page; retry it there.
  await anomalies.getByRole("link", { name: "View details" }).click();
  await expect(page).toHaveURL(/\/admin\/data#failed-cleanup-heading$/);
  const failed = page.locator("section", {
    has: page.locator("#failed-cleanup-heading"),
  });
  await failed.getByRole("button", { name: "Retry all" }).click();
  await confirmOnce(page, "Retry");
  await expect(failed.getByText("No failed cleanup tasks.")).toBeVisible();

  // With both handled, the overview says so instead of listing zeros.
  await openPage(page, "Overview");
  await expect(
    page.getByText("All clear. Nothing needs attention."),
  ).toBeVisible();

  // Turn collaboration off and back on.
  await openPage(page, "Controls");
  const controls = page.locator("section", {
    has: page.locator("#controls-heading"),
  });
  await controls
    .getByRole("button", { name: "Turn off collaboration" })
    .click();
  await confirmOnce(page, "Turn off collaboration");
  await expect(controls.getByText("Off", { exact: true })).toBeVisible();
  await controls
    .getByRole("button", { name: "Turn collaboration back on" })
    .click();
  await confirmOnce(page, "Turn collaboration back on");
  await expect(controls.getByText("On", { exact: true })).toBeVisible();

  // Lower the live-room limit.
  const rooms = controls.getByRole("textbox", { name: "Live rooms" });
  await rooms.fill("3");
  await controls
    .getByRole("listitem")
    .filter({ hasText: "Live rooms" })
    .getByRole("button", { name: "Save" })
    .click();
  await confirmOnce(page, "Save");
  await expect(page.getByText("Limit saved.")).toBeVisible();
  await expect(rooms).toHaveValue("3");

  // A storage scan with fake credentials fails visibly, not silently.
  await openPage(page, "Data");
  const release = page.locator("section", {
    has: page.locator("#release-heading"),
  });
  await release.getByRole("button", { name: "Scan storage" }).click();
  await expect(page.locator("[data-sonner-toast]").last()).toBeVisible();

  // Every action above is in the audit log.
  await openPage(page, "Audit log");
  const audit = page.locator("section", {
    has: page.locator("#audit-heading"),
  });
  for (const action of [
    "Close room storage",
    "Retry file cleanup",
    "Turn off collaboration",
    "Turn on collaboration",
    "Change limit",
  ])
    await expect(
      audit.getByRole("cell", { name: action, exact: true }).first(),
    ).toBeVisible();
});

test("operators look up a room and take an account's content down", async ({
  page,
}) => {
  await signIn(page);
  await page.goto("/admin/rooms");

  const lookup = page.locator("section", {
    has: page.locator("#room-lookup-heading"),
  });
  await lookup.getByPlaceholder("Room ID").fill(ROOM_OPEN);
  await lookup.getByRole("button", { name: "Search" }).click();
  await expect(lookup.getByText("storage ended")).toBeVisible();

  // From the user list to the user page; the Users tab stays current.
  await openPage(page, "Users");
  await page
    .getByRole("row", { name: /E2E Target/ })
    .getByRole("link", { name: "Manage" })
    .click();
  await expect(page).toHaveURL(new RegExp(`/admin/users/${TARGET}$`));
  await expect(
    page
      .getByRole("navigation", { name: "Admin pages" })
      .getByRole("link", { name: "Users", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  await expect(
    page.getByRole("heading", { name: "Storage and exposure" }),
  ).toBeVisible();
  await expect(page.getByText("/p/e2e-published")).toBeVisible();
  await expect(page.getByText(SHARED)).toBeVisible();

  await page.getByRole("button", { name: "Unpublish" }).click();
  await confirmOnce(page, "Unpublish");
  await expect(page.getByText("Scene unpublished.")).toBeVisible();
  await expect(page.getByText("/p/e2e-published")).toHaveCount(0);

  await page.getByRole("button", { name: "Delete link" }).click();
  await confirmTyped(page, SHARED, "Delete link");
  await expect(page.getByText("Shared link deleted.")).toBeVisible();

  await page.getByRole("button", { name: "Sign out everywhere" }).click();
  await confirmOnce(page, "Sign out everywhere");
  await expect(page.getByText("Signed out of 1 session(s).")).toBeVisible();

  await page.screenshot({
    path: test.info().outputPath("admin-user.png"),
    fullPage: true,
  });
});

test("pages through users with identical timestamps and resets the cursor on filtering", async ({
  page,
}) => {
  const client = postgres(DATABASE_URL, { max: 1 });
  try {
    const db = drizzle(client, { schema });
    const createdAt = new Date();
    await db.insert(schema.user).values(
      Array.from({ length: 27 }, (_, index) => ({
        id: `e2e-page-${index}`,
        name: `Directory ${index}`,
        email: `directory-${index}@e2e.test`,
        createdAt,
      })),
    );
  } finally {
    await client.end();
  }
  await signIn(page);
  await page.goto("/admin");
  await openPage(page, "Users");
  const search = page.locator("#admin-user-search");
  await search.fill("directory-");
  await search.press("Enter");
  const emails = page.getByText(/^directory-\d+@e2e\.test$/);
  await expect(emails).toHaveCount(25);
  const first = await emails.allTextContents();
  const next = page.getByRole("button", { name: "Next page" });
  await next.click();
  await expect(emails).toHaveCount(2);
  expect(new Set([...first, ...(await emails.allTextContents())]).size).toBe(
    27,
  );
  await expect(next).toBeDisabled();
  await page.getByRole("button", { name: "Previous page" }).click();
  await expect(emails).toHaveText(first);
  await next.click();
  await expect(emails).toHaveCount(2);
  await search.fill("admin@e2e.test");
  await search.press("Enter");
  await expect(page.getByText("admin@e2e.test", { exact: true })).toBeVisible();
  await expect(next).toBeHidden();
});
