import { describe, it, expect, vi, afterEach } from "vitest";

/**
 * BEXIO_READ_ONLY / BEXIO_ALLOW_TOOLS / BEXIO_DENY_TOOLS are read when tools/index.ts
 * loads, so each case sets the env and imports a fresh copy of the module.
 *
 * Both transports must honour the filter. stdio resolves tools through getHandler();
 * HTTP builds its map with createHandlerRegistry(). A tool that is hidden from the list
 * but still in the HTTP registry is hidden, not disabled.
 */
async function loadWith(env: Record<string, string>) {
  vi.resetModules();
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  return import("./tools/index.js");
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("tool filter reaches every transport", () => {
  it("read-only: the HTTP registry holds exactly the listed tools", async () => {
    const mod = await loadWith({ BEXIO_READ_ONLY: "1" });
    const listed = new Set(mod.getAllToolDefinitions().map((t) => t.name));
    const registry = mod.createHandlerRegistry();
    expect(registry.has("create_invoice")).toBe(false);
    expect(registry.has("create_outgoing_payment")).toBe(false);
    expect(registry.has("list_invoices")).toBe(true);
    expect([...registry.keys()].filter((n) => !listed.has(n))).toEqual([]);
  });

  it("deny list: a denied tool is in neither the list nor the HTTP registry", async () => {
    const mod = await loadWith({ BEXIO_DENY_TOOLS: "create_outgoing_payment,send_invoice" });
    const registry = mod.createHandlerRegistry();
    const listed = mod.getAllToolDefinitions().map((t) => t.name);
    for (const name of ["create_outgoing_payment", "send_invoice"]) {
      expect(listed).not.toContain(name);
      expect(registry.has(name)).toBe(false);
      expect(mod.getHandler(name)).toBeUndefined();
    }
    expect(registry.has("create_invoice")).toBe(true);
  });

  it("allow list: a named write comes back on both paths in read-only mode", async () => {
    const mod = await loadWith({ BEXIO_READ_ONLY: "1", BEXIO_ALLOW_TOOLS: "create_invoice" });
    expect(mod.createHandlerRegistry().has("create_invoice")).toBe(true);
    expect(mod.getHandler("create_invoice")).toBeDefined();
    expect(mod.createHandlerRegistry().has("issue_bill")).toBe(false);
  });

  it("no flags: every handler is registered, as before", async () => {
    const mod = await loadWith({});
    expect(mod.createHandlerRegistry().has("create_outgoing_payment")).toBe(true);
  });
});
