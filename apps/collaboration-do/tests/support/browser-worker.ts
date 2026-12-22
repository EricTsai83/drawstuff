// The real adapter runs in the local Next.js test process. Only translate the
// fixture transport here. Production continues requiring an HTTPS endpoint.
export {
  default,
  CollaborationLifecycle,
  CollaborationRoomV2,
} from "../../src/index.ts";

const send = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const request = new Request(input, init);
  if (
    request.url !== "https://adapter.invalid/api/internal/collaboration/adapter"
  )
    throw new Error("Unexpected outbound request from browser fixture");
  return send(
    new Request(
      "http://127.0.0.1:3108/api/internal/collaboration/adapter",
      request,
    ),
  );
};
