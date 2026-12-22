import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api";
import * as schema from "../src/server/db/schema.ts";
import { startBrowserWorker } from "../../collaboration-do/scripts/browser-worker.mjs";

const web = "http://127.0.0.1:3108";
const secret = () => randomBytes(32).toString("hex");
const webRoot = join(import.meta.dirname, "..");
const localPg = join(webRoot, "../../.local/postgres/bin");
const pgBin =
  process.env.PG_BIN ||
  (existsSync(join(localPg, "postgres"))
    ? localPg
    : execFileSync("pg_config", ["--bindir"], { encoding: "utf8" }).trim());
const directory = mkdtempSync(join(tmpdir(), "drawstuff-browser-"));
const data = join(directory, "pg");
const pgctl = (...args) =>
  execFileSync(join(pgBin, "pg_ctl"), ["-D", data, "-w", ...args], {
    stdio: "inherit",
  });
let started = false;
let worker, child;
const abort = new AbortController();
const interrupt = () => {
  abort.abort();
  child?.kill("SIGTERM");
};
process.once("SIGINT", interrupt);
process.once("SIGTERM", interrupt);

try {
  // Start a new, password-protected cluster. Never migrate an existing URL.
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  const password = secret();
  const passwordFile = join(directory, "password");
  writeFileSync(passwordFile, password, { mode: 0o600 });
  execFileSync(
    join(pgBin, "initdb"),
    [
      "-D",
      data,
      "-U",
      "postgres",
      "-A",
      "scram-sha-256",
      "--pwfile",
      passwordFile,
      "--no-locale",
      "-E",
      "UTF8",
    ],
    { stdio: ["ignore", "ignore", "inherit"] },
  );
  pgctl(
    "start",
    "-l",
    join(directory, "postgres.log"),
    "-o",
    `-h 127.0.0.1 -p ${port} -k ''`,
  );
  started = true;
  const database = `postgres://postgres:${password}@127.0.0.1:${port}/postgres`;
  const sql = postgres(database, { max: 1 });
  try {
    const statements = await generateMigration(
      generateDrizzleJson({}),
      generateDrizzleJson(schema),
    );
    for (const statement of statements) await sql.unsafe(statement);
  } finally {
    await sql.end();
  }
  const cert = join(directory, "cert.pem");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=127.0.0.1",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
      "-keyout",
      join(directory, "key.pem"),
      "-out",
      cert,
    ],
    { stdio: "ignore" },
  );
  const secrets = {
    COLLAB_ADAPTER_SECRET: secret(),
    COLLAB_AUTHORITY_SECRET: secret(),
    COLLAB_IDENTITY_SECRET: secret(),
  };
  // Keep Wrangler temporary bundles under the Worker workspace.
  process.chdir(join(webRoot, "../collaboration-do"));
  worker = await startBrowserWorker({ web, directory, secrets });
  await worker.ready;
  const gateway = (await worker.url).origin;
  if (gateway !== "https://127.0.0.1:65431")
    throw new Error("Unexpected fixture gateway: " + gateway);
  abort.signal.throwIfAborted();
  child = spawn(
    "pnpm",
    ["exec", "playwright", "test", "--config", "playwright.collab.config.ts"],
    {
      cwd: webRoot,
      stdio: "inherit",
      env: {
        // The browser and built app only need local tools and fixture settings.
        // Never pass through developer credentials or session-specific options.
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        TMPDIR: process.env.TMPDIR,
        LANG: process.env.LANG,
        PNPM_HOME: process.env.PNPM_HOME,
        XDG_CACHE_HOME: process.env.XDG_CACHE_HOME,
        PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH,
        ...secrets,
        CI: "1", // Use the same non-interactive build locally and in Actions.
        NODE_EXTRA_CA_CERTS: cert,
        SKIP_ENV_VALIDATION: "1",
        POSTGRES_URL: database,
        POSTGRES_URL_NON_POOLING: database,
        NEXT_PUBLIC_BASE_URL: web,
        BETTER_AUTH_URL: web,
        BETTER_AUTH_SECRET: secret(),
        GOOGLE_CLIENT_ID: "fixture",
        GOOGLE_CLIENT_SECRET: secret(),
        COLLAB_CONTROL_URL: gateway,
        COLLAB_ROOMS_DISABLED: "0",
        UPSTASH_REDIS_REST_URL: "http://127.0.0.1:9",
        UPSTASH_REDIS_REST_TOKEN: "fixture",
        UPLOADTHING_TOKEN: "fixture",
        CRON_SECRET: secret(),
        CLEANUP_OWNER_EMAIL: "owner@example.invalid",
        DRAWSTUFF_BROWSER_FIXTURE: "1",
      },
    },
  );
  const [code] = await once(child, "exit");
  process.exitCode = code ?? 1;
} finally {
  try {
    await worker?.dispose();
  } finally {
    if (started) pgctl("stop", "-m", "immediate");
    rmSync(directory, { recursive: true, force: true });
  }
}
