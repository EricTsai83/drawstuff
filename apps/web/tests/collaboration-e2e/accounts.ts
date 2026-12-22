import { randomUUID } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import { makeSignature } from "better-auth/crypto";
import postgres from "postgres";

const origin = "http://127.0.0.1:3108";

export async function accounts() {
  const { POSTGRES_URL, BETTER_AUTH_SECRET } = process.env;
  if (
    !POSTGRES_URL ||
    new URL(POSTGRES_URL).hostname !== "127.0.0.1" ||
    process.env.DRAWSTUFF_BROWSER_FIXTURE !== "1" ||
    !BETTER_AUTH_SECRET
  )
    throw new Error("Requires the isolated browser test runner");
  const sql = postgres(POSTGRES_URL, { max: 1 });
  async function create(name: string) {
    const id = randomUUID();
    const email = name + "@example.invalid";
    const token = randomUUID();
    await sql`insert into drawstuff_user (id,name,email,email_verified,created_at,updated_at)
      values (${id}, ${name}, ${email}, true, now(), now())`;
    await sql`insert into drawstuff_session (id,user_id,token,expires_at,created_at,updated_at)
      values (${randomUUID()}, ${id}, ${token}, now()+interval '1 hour', now(), now())`;
    const signed = encodeURIComponent(
      token + "." + (await makeSignature(token, BETTER_AUTH_SECRET!)),
    );
    return {
      email,
      async signIn(page: Page) {
        await page.context().addCookies([
          {
            name: "better-auth.session_token",
            value: signed,
            url: origin,
            httpOnly: true,
            sameSite: "Lax",
          },
        ]);
        const result = await page.request.get(origin + "/api/auth/get-session");
        expect(await result.json()).toMatchObject({ user: { id } });
      },
    };
  }
  try {
    return { owner: await create("owner"), guest: await create("guest") };
  } finally {
    await sql.end();
  }
}

/** Run the real Better Auth sign-in initiation. Intercept the provider navigation
 * inside this context and resume with a verified fixture session in the same tab. */
export async function resumeGoogle(
  page: Page,
  guest: Awaited<ReturnType<typeof accounts>>["guest"],
  invite: URL,
) {
  let returnTo: URL | undefined;
  await page.route("**/api/auth/sign-in/social", async (route) => {
    const input = route.request().postDataJSON() as {
      callbackURL: string;
      provider: string;
    };
    expect(input.provider).toBe("google");
    returnTo = new URL(input.callbackURL, origin);
    expect(returnTo.origin).toBe(origin);
    expect(returnTo.searchParams.get("collab-room")).toBe(
      invite.searchParams.get("collab-room"),
    );
    expect(returnTo.searchParams.get("collab-resume")).toBeTruthy();
    expect(returnTo.href).not.toContain(invite.hash.slice("#invite=".length));
    await route.continue();
  });
  await page.route("https://accounts.google.com/**", async (route) => {
    if (!returnTo) throw new Error("Missing sign-in return path");
    await guest.signIn(page);
    await route.fulfill({ status: 302, headers: { location: returnTo.href } });
  });
  await page.goto(invite.href);
  await page.getByRole("button", { name: "Continue with Google" }).click();
  await expect(page).toHaveURL(origin + invite.pathname + invite.search);
  expect(returnTo).toBeDefined();
  expect(
    await page.evaluate(() =>
      sessionStorage.getItem("drawstuff:sign-in-invite"),
    ),
  ).toBeNull();
}
