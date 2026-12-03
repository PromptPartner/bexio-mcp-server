import { describe, it, expect } from "vitest";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

/**
 * The Claude directory accepts only CLAUDE_PLUGIN_OPTION_<KEY> names in a plugin's
 * .mcp.json env. The server must start from those names alone, and must map them
 * before tools/index.ts reads BEXIO_READ_ONLY at import time.
 */
const here = fileURLToPath(new URL(".", import.meta.url));

function listTools(env: Record<string, string>): Promise<{ names: string[]; stderr: string }> {
  return new Promise((resolve, reject) => {
    const clean = Object.fromEntries(
      Object.entries(process.env).filter(([k]) => !k.startsWith("BEXIO_") && !k.startsWith("CLAUDE_PLUGIN_OPTION_"))
    );
    const child = spawn(process.execPath, [`${here}node_modules/tsx/dist/cli.mjs`, `${here}index.ts`], {
      env: { ...clean, ...env },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill(), 20000);
    child.stderr.on("data", (d) => (stderr += d));
    child.stdout.on("data", (d) => {
      out += d;
      for (const line of out.split("\n")) {
        try {
          const msg = JSON.parse(line);
          if (msg.id === 2) {
            clearTimeout(timer);
            child.kill();
            resolve({ names: msg.result.tools.map((t: { name: string }) => t.name), stderr });
          }
        } catch {
          /* partial line */
        }
      }
    });
    child.on("exit", () => {
      clearTimeout(timer);
      resolve({ names: [], stderr });
    });
    child.on("error", reject);
    const send = (m: object) => child.stdin.write(JSON.stringify(m) + "\n");
    send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } });
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  });
}

describe("Claude plugin option names", () => {
  it("starts from CLAUDE_PLUGIN_OPTION_API_TOKEN alone", async () => {
    const { names, stderr } = await listTools({ CLAUDE_PLUGIN_OPTION_API_TOKEN: "dummy" });
    expect(stderr).not.toMatch(/BEXIO_API_TOKEN .*is required/);
    expect(names).toContain("create_invoice");
  }, 30000);

  it("CLAUDE_PLUGIN_OPTION_READ_ONLY=true leaves only read tools", async () => {
    const { names } = await listTools({ CLAUDE_PLUGIN_OPTION_API_TOKEN: "dummy", CLAUDE_PLUGIN_OPTION_READ_ONLY: "true" });
    expect(names).toContain("list_invoices");
    expect(names).not.toContain("create_invoice");
  }, 30000);

  it("CLAUDE_PLUGIN_OPTION_READ_ONLY=false keeps writes", async () => {
    const { names } = await listTools({ CLAUDE_PLUGIN_OPTION_API_TOKEN: "dummy", CLAUDE_PLUGIN_OPTION_READ_ONLY: "false" });
    expect(names).toContain("create_invoice");
  }, 30000);
});
