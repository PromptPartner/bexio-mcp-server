/**
 * Claude plugins hand user options to a local MCP server only under the names
 * CLAUDE_PLUGIN_OPTION_<KEY>: the directory refuses other env names in a plugin's
 * .mcp.json. Copy them onto the server's own variables. index.ts imports this module
 * first, because tools/index.ts reads BEXIO_READ_ONLY when it loads.
 * A BEXIO_* variable that is already set wins.
 */
const PLUGIN_OPTIONS: Record<string, string> = {
  CLAUDE_PLUGIN_OPTION_API_TOKEN: "BEXIO_API_TOKEN",
  CLAUDE_PLUGIN_OPTION_READ_ONLY: "BEXIO_READ_ONLY",
};

for (const [option, variable] of Object.entries(PLUGIN_OPTIONS)) {
  const value = process.env[option];
  if (value && !process.env[variable]) process.env[variable] = value;
}
