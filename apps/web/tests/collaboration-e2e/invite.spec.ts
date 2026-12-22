import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { accounts, resumeGoogle } from "./accounts";

const room = "Browser collaboration";
const denied =
  /access to this room was removed|don't have access to this room/i;
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });

async function status(page: Page, label: RegExp) {
  await button(page, "Quick actions").click();
  await expect(page.getByRole("menuitem", { name: label })).toBeVisible();
  await page.keyboard.press("Escape");
}

async function draw(page: Page, x = 500) {
  await page
    .locator("label")
    .filter({ has: page.getByTestId("toolbar-rectangle") })
    .click();
  await page.mouse.move(x, 400);
  await page.mouse.down();
  await page.mouse.move(x + 140, 500, { steps: 6 });
  await page.mouse.up();
  await page.keyboard.press("Escape");
}

async function exportedShapes(page: Page) {
  await button(page, room).click();
  const download = page.waitForEvent("download");
  await button(page, "Download a local copy").click();
  const scene = JSON.parse(
    await readFile(await (await download).path(), "utf8"),
  ) as {
    elements: { isDeleted: boolean; type: string; id: string }[];
  };
  await page.keyboard.press("Escape");
  return scene.elements
    .filter((item) => !item.isDeleted)
    .map(({ type, id }) => ({ type, id }));
}

async function confirm(page: Page, label: string) {
  await button(page, label).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: label })
    .click();
}

test("signed-out invite, durable membership, live edits and removal", async ({
  page: owner,
  context,
  browser,
}) => {
  const users = await accounts();
  const guestContext = await browser.newContext({
    ignoreHTTPSErrors: true,
    viewport: { width: 1728, height: 1080 },
  });
  const guest = await guestContext.newPage();
  const sockets: (() => Promise<void>)[] = [];
  await guest.routeWebSocket(/\/v1\/rooms\/[^/]+\/socket/, (socket) => {
    const server = socket.connectToServer();
    sockets.push(async () => {
      await server.close({ code: 1001, reason: "test disconnect" });
      await socket.close({ code: 1001, reason: "test disconnect" });
    });
  });
  try {
    for (const profile of [context, guestContext]) {
      await profile.addInitScript(() => {
        localStorage.setItem("i18nextLng", "en");
        Reflect.deleteProperty(Window.prototype, "showSaveFilePicker");
        Reflect.deleteProperty(window, "showSaveFilePicker");
      });
    }
    await users.owner.signIn(owner);
    await owner.goto("/");
    await button(owner, "Quick actions").click();
    await owner.getByRole("menuitem", { name: "Collaborate" }).click();
    await owner.locator("#collab-room-name").fill(room);
    await button(owner, "Start collaboration").click();
    await button(owner, "Create link").click();
    const link = owner.locator("#collab-room-link");
    const invite = new URL(await link.inputValue());
    expect(invite.hash).toMatch(/^#invite=.+/);
    await test.step("OAuth return redeems a Viewer invitation once", async () => {
      await resumeGoogle(guest, users.guest, invite);
      await status(guest, /^View only$/);
    });
    const role = owner.getByRole("combobox", {
      name: "Role for " + users.guest.email,
    });
    await expect(role).toContainText("View only");
    await expect(role).toHaveCount(1);
    await test.step("owner grants edit access and receives the guest's rectangle", async () => {
      await role.click();
      await owner
        .getByRole("option", { name: "Can edit", exact: true })
        .click();
      await expect(role).toContainText("Can edit");
      await owner.keyboard.press("Escape");
      await status(guest, /^Collaborating$/);
      await draw(guest);
      const shapes = await exportedShapes(guest);
      expect(shapes).toEqual([{ type: "rectangle", id: expect.any(String) }]);
      await expect.poll(() => exportedShapes(owner)).toEqual(shapes);
    });
    await test.step("a dropped socket reconnects and receives the owner's next edit", async () => {
      const before = sockets.length;
      await sockets.at(-1)!();
      await expect.poll(() => sockets.length).toBeGreaterThan(before);
      await status(guest, /^Collaborating$/);
      await draw(owner, 850);
      const shapes = await exportedShapes(owner);
      expect(shapes).toHaveLength(2);
      await expect.poll(() => exportedShapes(guest)).toEqual(shapes);
    });
    await button(owner, "Quick actions").click();
    await owner.getByRole("menuitem", { name: /^Collaborating/ }).click();
    let revoked = "";
    await test.step("rotation and revocation keep the existing grant", async () => {
      await confirm(owner, "Regenerate link");
      await expect.poll(() => link.inputValue()).not.toBe(invite.href);
      revoked = await link.inputValue();
      await confirm(owner, "Revoke link");
      await expect(button(owner, "Create link")).toBeVisible();
      await guest.reload();
      await status(guest, /^Collaborating$/);
    });
    await test.step("removal disconnects the guest and blocks the still-active link", async () => {
      await button(owner, "Create link").click();
      const active = await link.inputValue();
      await button(owner, "Actions for " + users.guest.email).click();
      await owner.getByRole("menuitem", { name: "Remove member" }).click();
      await expect(role).toHaveCount(0);
      await expect(guest.getByText(denied)).toBeVisible();
      for (const url of [invite.href, revoked, active]) {
        // A fragment-only navigation could leave the previous denial on screen.
        await guest.goto("about:blank");
        await guest.goto(url);
        await expect(guest.getByText(denied)).toBeVisible();
      }
      await expect(role).toHaveCount(0);
      await confirm(owner, "Regenerate link");
      await expect.poll(() => link.inputValue()).not.toBe(active);
      await guest.goto("about:blank");
      await guest.goto(await link.inputValue());
      await status(guest, /^View only$/);
      await expect(role).toContainText("View only");
    });
  } finally {
    await guestContext.close();
  }
});
