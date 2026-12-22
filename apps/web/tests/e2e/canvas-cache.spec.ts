import { expect, test, type Page } from "@playwright/test";
import { STORAGE_KEYS } from "../../src/config/app-constants";

async function draw(page: Page, offset: number) {
  await page.mouse.click(295, 315);
  await page.keyboard.press("r");
  await expect(page.getByRole("radio", { name: "Rectangle" })).toBeChecked();
  const x = (page.viewportSize()!.width > 700 ? 310 : 115) + offset;
  await page.mouse.move(x, 295);
  await page.mouse.down();
  await page.mouse.move(x + 80, 370, { steps: 4 });
  await page.mouse.up();
}

test("editing and closing an older tab leaves another scene's cache intact", async ({
  page,
  context,
}) => {
  await page.goto("/");
  const canvas = page.locator("canvas").first();
  await expect(canvas).toBeVisible();
  await draw(page, 0);
  await expect
    .poll(() =>
      page.evaluate(
        (key) => localStorage.getItem(key),
        STORAGE_KEYS.LOCAL_STORAGE_ELEMENTS,
      ),
    )
    .toContain("rectangle");
  const other = await context.newPage();
  await other.route("**/cache-test", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<title>Cache writer</title>",
    }),
  );
  await other.goto("/cache-test");
  // Simulate another signed-in tab finishing a cloud load without a live DB.
  await other.evaluate((keys) => {
    localStorage.setItem(keys.CURRENT_SCENE_ID, "other");
    localStorage.setItem(keys.CURRENT_SCENE_REVISION, "7");
    localStorage.setItem(
      keys.LOCAL_STORAGE_ELEMENTS,
      JSON.stringify([{ id: "other-drawing" }]),
    );
  }, STORAGE_KEYS);
  await page.bringToFront();
  await draw(page, 90);
  const warning = page.getByText(/Another tab updated/);
  await expect(warning).toBeVisible();
  if (page.viewportSize()!.width >= 1080) {
    const title = page.getByTestId("scene-name-trigger");
    await expect(title).toBeVisible();
    const banner = await warning.boundingBox();
    const name = await title.boundingBox();
    expect(
      name!.y,
      "Scene title must sit below the local save warning",
    ).toBeGreaterThanOrEqual(banner!.y + banner!.height);
  }
  const prevented = await page.evaluate(
    () =>
      !window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
  );
  expect(prevented).toBe(true);
  expect(
    await other.evaluate(
      (keys) => [
        localStorage.getItem(keys.CURRENT_SCENE_ID),
        localStorage.getItem(keys.CURRENT_SCENE_REVISION),
        localStorage.getItem(keys.LOCAL_STORAGE_ELEMENTS),
      ],
      STORAGE_KEYS,
    ),
  ).toEqual(["other", "7", JSON.stringify([{ id: "other-drawing" }])]);
});

test("an older empty editor cannot erase another tab's anonymous drawing", async ({
  page,
  context,
}) => {
  await page.goto("/");
  await expect(page.locator("canvas").first()).toBeVisible();
  const other = await context.newPage();
  await other.goto("/");
  await expect(other.locator("canvas").first()).toBeVisible();
  await draw(other, 0);
  const read = () =>
    page.evaluate(
      (key) => localStorage.getItem(key),
      STORAGE_KEYS.LOCAL_STORAGE_ELEMENTS,
    );
  await expect.poll(read).toContain("rectangle");
  await other.close({ runBeforeUnload: true });
  await page.bringToFront();
  await page.evaluate(() =>
    window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
  );
  expect(await read()).toContain("rectangle");
  await page.reload();
  await expect(page.locator("canvas").first()).toBeVisible();
  await draw(page, 90);
  await expect
    .poll(async () => (await read())?.match(/"type":"rectangle"/g)?.length)
    .toBe(2);
});

test("two local editors exchange additions and deletions without a reload", async ({
  page,
  context,
}) => {
  await page.goto("/");
  await expect(page.locator("canvas").first()).toBeVisible();
  const other = await context.newPage();
  await other.goto("/");
  await expect(other.locator("canvas").first()).toBeVisible();
  const count = () =>
    page.evaluate((key) => {
      const elements = JSON.parse(localStorage.getItem(key) ?? "[]") as {
        isDeleted?: boolean;
      }[];
      return elements.filter((el) => !el.isDeleted).length;
    }, STORAGE_KEYS.LOCAL_STORAGE_ELEMENTS);
  await draw(other, 0);
  await expect.poll(count).toBe(1);
  await page.bringToFront();
  await draw(page, 90);
  await expect.poll(count).toBe(2);
  await other.bringToFront();
  // Locate the top edge of the second rectangle, regardless of how
  // many of the simulated pointer moves landed before the next paint.
  const remove = other.getByRole("button", { name: "Delete", exact: true });
  await other.mouse.click(298, 430);
  await expect(remove).toBeHidden();
  const compact = other.viewportSize()!.width < 700;
  const target = await other.evaluate((key) => {
    const elements = JSON.parse(localStorage.getItem(key) ?? "[]") as {
      id: string;
      x: number;
      y: number;
      width: number;
    }[];
    return elements.sort((a, b) => b.x - a.x)[0]!;
  }, STORAGE_KEYS.LOCAL_STORAGE_ELEMENTS);
  // A storage commit can be visible before the receiving canvas has painted.
  await expect
    .poll(
      async () => {
        if (await remove.isVisible()) return true;
        await other.mouse.click(target.x + target.width / 2, target.y);
        return remove.isVisible();
      },
      { intervals: [350, 500] },
    )
    .toBe(true);
  if (compact) await remove.tap();
  else await remove.click();
  await expect.poll(count).toBe(1);
  await expect
    .poll(() =>
      page.evaluate(
        ({ key, id }) => {
          const elements = JSON.parse(localStorage.getItem(key) ?? "[]") as {
            id: string;
            isDeleted?: boolean;
          }[];
          return elements.some((el) => el.id === id && !el.isDeleted);
        },
        { key: STORAGE_KEYS.LOCAL_STORAGE_ELEMENTS, id: target.id },
      ),
    )
    .toBe(false);
  await page.bringToFront();
  await draw(page, 90);
  await expect.poll(count).toBe(2);
  for (const tab of [page, other]) {
    await expect(tab.getByText(/Another tab updated/)).toBeHidden();
  }
});

test("merges independent drawings queued against the same local version", async ({
  page,
  context,
}) => {
  await page.goto("/");
  await expect(page.locator("canvas").first()).toBeVisible();
  const other = await context.newPage();
  await other.goto("/");
  await expect(other.locator("canvas").first()).toBeVisible();

  // Hold both autosaves until both editors have independently changed the
  // same empty base. No timer assumptions about which tab writes first.
  const lock = "drawstuff-local-draft";
  await other.evaluate(
    (name) =>
      new Promise<void>((ready) => {
        void navigator.locks.request(
          name,
          () =>
            new Promise<void>((release) => {
              window.addEventListener("release-draft", () => release(), {
                once: true,
              });
              ready();
            }),
        );
      }),
    lock,
  );
  try {
    await draw(other, 0);
    await page.bringToFront();
    await draw(page, 90);
    await expect
      .poll(() =>
        page.evaluate(async (name) => {
          const { pending } = await navigator.locks.query();
          return pending?.filter((item) => item.name === name).length;
        }, lock),
      )
      .toBe(2);
  } finally {
    await other.evaluate(() =>
      window.dispatchEvent(new Event("release-draft")),
    );
  }
  await expect
    .poll(() =>
      page.evaluate((key) => {
        const elements = JSON.parse(localStorage.getItem(key) ?? "[]") as {
          id: string;
          type: string;
        }[];
        return new Set(
          elements.filter((el) => el.type === "rectangle").map((el) => el.id),
        ).size;
      }, STORAGE_KEYS.LOCAL_STORAGE_ELEMENTS),
    )
    .toBe(2);
  for (const tab of [page, other])
    await expect(tab.getByText(/Another tab updated/)).toBeHidden();
});
