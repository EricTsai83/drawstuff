// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RouterInputs, RouterOutputs } from "@/trpc/react";

const { listUsers, refetch } = vi.hoisted(() => ({
  listUsers: vi.fn<(input: RouterInputs["admin"]["listUsers"]) => unknown>(),
  refetch: vi.fn(),
}));
vi.mock("@/trpc/react", () => ({
  api: { admin: { listUsers: { useQuery: listUsers } } },
}));
vi.mock("@/hooks/use-app-i18n", () => ({
  useAppI18n: () => ({ langCode: "en" }),
}));

import { AdminUsers } from "@/components/admin/admin-users";

const createdAt = new Date("2026-10-10T10:00:00Z");
const users: RouterOutputs["admin"]["listUsers"] = Array.from(
  { length: 26 },
  (_, i) => ({
    id: String(i + 1),
    name: `User ${i + 1}`,
    email: `user${i + 1}@example.com`,
    emailVerified: true,
    image: null,
    createdAt,
    sceneCount: 3,
    activeRoomCount: 0,
    isOperator: false,
  }),
);

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function render(
  data = users,
  status: "success" | "pending" | "error" = "success",
) {
  listUsers.mockReturnValue({
    data,
    isSuccess: status === "success",
    isPending: status === "pending",
    isFetching: status === "pending",
    isError: status === "error",
    refetch,
  });
  act(() => root.render(<AdminUsers />));
}

function button(label: string) {
  const match = [...container.querySelectorAll("button")].find(
    (item) => item.textContent === label,
  );
  if (!match) throw new Error(`Missing button: ${label}`);
  return match;
}

it("uses the last visible user as the cursor and keeps the extra row for the next page", () => {
  render();
  expect(container.querySelectorAll("tbody tr")).toHaveLength(25);
  expect(container.textContent).not.toContain("User 26");
  expect(button("Previous page").disabled).toBe(true);
  act(() => button("Next page").click());
  expect(listUsers).toHaveBeenLastCalledWith({
    search: "",
    operatorsOnly: false,
    cursor: { id: "25", createdAt },
    limit: 26,
  });
  render(users.slice(25));
  expect(container.textContent).toContain("Page 2");
  expect(container.textContent).toContain("User 26");
  expect(button("Next page").disabled).toBe(true);
  act(() => button("Previous page").click());
  expect(listUsers.mock.lastCall?.[0].cursor).toBeUndefined();
  render(users.slice(0, 25));
  expect(container.textContent).not.toContain("Next page");
});

it("resets pagination on either filter and keeps both while paging", () => {
  render();
  act(() => button("Next page").click());
  act(() => button("Administrators only").click());
  expect(listUsers.mock.lastCall?.[0].cursor).toBeUndefined();
  act(() => button("Next page").click());
  const input = container.querySelector("input")!;
  act(() => {
    Reflect.set(HTMLInputElement.prototype, "value", "  Team ", input);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  act(() => button("Search").click());
  const filters = { search: "Team", operatorsOnly: true, limit: 26 };
  expect(listUsers).toHaveBeenLastCalledWith({ ...filters, cursor: undefined });
  act(() => button("Next page").click());
  expect(listUsers).toHaveBeenLastCalledWith({
    ...filters,
    cursor: { id: "25", createdAt },
  });
});

it("allows retry or going back from an unavailable or emptied page", () => {
  render();
  act(() => button("Next page").click());
  render([], "pending");
  expect(container.textContent).toContain("Loading users");
  render([], "error");
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Unable to load users",
  );
  act(() => button("Retry").click());
  expect(refetch).toHaveBeenCalledOnce();
  render([]);
  expect(container.textContent).toContain("No users remain on this page");
  act(() => button("Previous page").click());
  expect(container.textContent).toContain("No matching users");
});
