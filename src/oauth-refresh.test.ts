import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * OAuth access tokens expire after an hour. The shared v2.0 axios instance refreshes
 * on 401 through its interceptor, but v3.0/v4.0 calls (bills, expenses, files,
 * payroll) and the binary/multipart paths call axios directly. They must refresh
 * too, or an OAuth setup breaks on every non-v2.0 tool once the hour is up.
 */
const unauthorized = () => Object.assign(new Error("401"), { response: { status: 401, data: {} } });

let tokenFile: string;

beforeEach(() => {
  tokenFile = join(mkdtempSync(join(tmpdir(), "bexio-oauth-")), "tokens.json");
  writeFileSync(tokenFile, JSON.stringify({ access_token: "old", refresh_token: "r1" }));
  vi.stubEnv("BEXIO_OAUTH_TOKEN_FILE", tokenFile);
  vi.stubEnv("BEXIO_OAUTH_CLIENT_ID", "id");
  vi.stubEnv("BEXIO_OAUTH_CLIENT_SECRET", "secret");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ access_token: "new", refresh_token: "r2", expires_in: 3600 })))
  );
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
});

async function freshClient() {
  const axios = (await import("axios")).default;
  const { BexioClient } = await import("./bexio-client.js");
  return { axios, client: new BexioClient({ apiToken: "old" } as never) };
}

describe("OAuth refresh on v3.0/v4.0 and binary calls", () => {
  it("a v4.0 call that meets 401 refreshes once and retries with the new token", async () => {
    const { axios, client } = await freshClient();
    const auth: string[] = [];
    vi.spyOn(axios, "request").mockImplementation(async (cfg: { headers?: Record<string, string> }) => {
      auth.push(String(cfg.headers?.Authorization));
      if (auth.length === 1) throw unauthorized();
      return { data: { id: "bill-1" } } as never;
    });

    await expect(client.getBill("bill-1")).resolves.toEqual({ id: "bill-1" });
    expect(auth).toEqual(["Bearer old", "Bearer new"]);
    expect(JSON.parse(readFileSync(tokenFile, "utf8")).refresh_token).toBe("r2");
  });

  it("a binary download that meets 401 refreshes and retries", async () => {
    const { axios, client } = await freshClient();
    const auth: string[] = [];
    vi.spyOn(axios, "get").mockImplementation(async (_url: string, cfg?: { headers?: Record<string, string> }) => {
      auth.push(String(cfg?.headers?.Authorization));
      if (auth.length === 1) throw unauthorized();
      return { data: Buffer.from("pdf") } as never;
    });

    await expect(client.downloadFile(7)).resolves.toBe(Buffer.from("pdf").toString("base64"));
    expect(auth).toEqual(["Bearer old", "Bearer new"]);
  });

  it("a multipart upload that meets 401 is retried with a fresh form body", async () => {
    const { axios, client } = await freshClient();
    const auth: string[] = [];
    const forms: unknown[] = [];
    vi.spyOn(axios, "post").mockImplementation(
      async (_url: string, form: unknown, cfg?: { headers?: Record<string, string> }) => {
        auth.push(String(cfg?.headers?.Authorization));
        forms.push(form);
        if (auth.length === 1) throw unauthorized();
        return { data: [{ id: 1 }] } as never;
      }
    );

    await expect(client.uploadFileBuffer("a.pdf", Buffer.from("x"), "application/pdf")).resolves.toEqual([{ id: 1 }]);
    expect(auth).toEqual(["Bearer old", "Bearer new"]);
    // A form-data body is a stream and can be read only once.
    expect(forms[0]).not.toBe(forms[1]);
  });

  // The client id and secret may come from a file instead of the environment:
  // an MCP client configuration is a plain JSON file that tools read and
  // rewrite, and the operator already holds these values elsewhere.
  it("takes the client credentials from BEXIO_OAUTH_APP_FILE", async () => {
    const appFile = join(mkdtempSync(join(tmpdir(), "bexio-app-")), "app.json");
    writeFileSync(appFile, JSON.stringify({ client_id: "from-file", client_secret: "secret-from-file" }));
    vi.unstubAllEnvs();
    vi.stubEnv("BEXIO_OAUTH_TOKEN_FILE", tokenFile);
    vi.stubEnv("BEXIO_OAUTH_APP_FILE", appFile);
    vi.resetModules();

    const { axios, client } = await freshClient();
    let first = true;
    vi.spyOn(axios, "request").mockImplementation(async () => {
      if (first) { first = false; throw unauthorized(); }
      return { data: [{ id: 1 }] } as never;
    });

    await expect(client.getBill("bill-1")).resolves.toBeDefined();
    const sent = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1].body as URLSearchParams;
    expect(sent.get("client_id")).toBe("from-file");
    expect(sent.get("client_secret")).toBe("secret-from-file");
  });

  // A misspelt path must not take down a setup that also has the variables.
  it("falls back to the environment when the app file cannot be read", async () => {
    vi.stubEnv("BEXIO_OAUTH_APP_FILE", join(tmpdir(), "does-not-exist-bexio-app.json"));
    vi.resetModules();

    const { axios, client } = await freshClient();
    let first = true;
    vi.spyOn(axios, "request").mockImplementation(async () => {
      if (first) { first = false; throw unauthorized(); }
      return { data: [{ id: 1 }] } as never;
    });

    await expect(client.getBill("bill-1")).resolves.toBeDefined();
    const sent = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1].body as URLSearchParams;
    expect(sent.get("client_id")).toBe("id");
  });

  it("without OAuth configured, a 401 is not retried", async () => {
    vi.unstubAllEnvs();
    vi.resetModules();
    const { axios, client } = await freshClient();
    const spy = vi.spyOn(axios, "request").mockRejectedValue(unauthorized());
    await expect(client.getBill("bill-1")).rejects.toThrow();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(fetch).not.toHaveBeenCalled();
  });
});
