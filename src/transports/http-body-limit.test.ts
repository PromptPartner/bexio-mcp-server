import { describe, it, expect, afterEach, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { createHttpServer } from "./http.js";

/**
 * Issue #32: upload_file sends the file as base64 inside the JSON body. Fastify's
 * default bodyLimit is 1 MiB, so with base64's ~33% overhead every file over about
 * 768 KB was refused with 413 before any handler ran. Receipts and scans are often
 * bigger. The limit is now 25 MiB, overridable with BEXIO_HTTP_BODY_LIMIT (bytes).
 */
let app: FastifyInstance | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
  vi.unstubAllEnvs();
});

// A call to a tool that does not exist: it gets past the body parser only if the
// body fits, and then answers 404 without touching bexio.
const body = (bytes: number) =>
  JSON.stringify({ name: "no_such_tool", arguments: { content_base64: "A".repeat(bytes) } });

describe("HTTP body limit (issue #32)", () => {
  it("accepts a 2 MB body, the size of a phone photo in base64", async () => {
    app = await createHttpServer({ host: "127.0.0.1", port: 0 });
    const res = await app.inject({
      method: "POST",
      url: "/tools/call",
      payload: body(2 * 1024 * 1024),
      headers: { "content-type": "application/json" },
    });
    expect(res.statusCode).toBe(404);
  });

  it("BEXIO_HTTP_BODY_LIMIT lowers or raises the limit", async () => {
    vi.stubEnv("BEXIO_HTTP_BODY_LIMIT", String(64 * 1024));
    app = await createHttpServer({ host: "127.0.0.1", port: 0 });
    const res = await app.inject({
      method: "POST",
      url: "/tools/call",
      payload: body(128 * 1024),
      headers: { "content-type": "application/json" },
    });
    expect(res.statusCode).toBe(413);
  });
});
