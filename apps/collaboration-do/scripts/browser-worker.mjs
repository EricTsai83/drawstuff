import { join } from "node:path";
import { unstable_startWorker } from "wrangler";

export async function startBrowserWorker({ web, directory, secrets }) {
  const root = join(import.meta.dirname, "..");
  const bindings = {
    ...secrets,
    COLLAB_ALLOWED_ORIGINS: web,
    COLLAB_ADAPTER_URL:
      "https://adapter.invalid/api/internal/collaboration/adapter",
  };
  const worker = await unstable_startWorker({
    config: join(root, "wrangler.jsonc"),
    entrypoint: join(root, "tests/support/browser-worker.ts"),
    bindings: Object.fromEntries(
      Object.entries(bindings).map(([name, value]) => [
        name,
        { type: "plain_text", value },
      ]),
    ),
    dev: {
      inspector: false,
      logLevel: "error",
      persist: false,
      remote: false,
      watch: false,
      server: {
        hostname: "127.0.0.1",
        port: 65431,
        secure: true,
        httpsKeyPath: join(directory, "key.pem"),
        httpsCertPath: join(directory, "cert.pem"),
      },
    },
    sendMetrics: false,
  });
  return worker;
}
