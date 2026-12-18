# antigravity-mcp-setup

[![CI](https://github.com/itsallrelative/Antigravity-MCP-Setup/actions/workflows/ci.yml/badge.svg)](https://github.com/itsallrelative/Antigravity-MCP-Setup/actions/workflows/ci.yml)

Convert Claude/Cursor/VS Code MCP configs to Antigravity, fix `PATH` issues, and test stdio & remote servers before restarting your IDE. Zero dependencies.

## Quickstart

Run directly with `npx` (Node.js >= 20, zero runtime dependencies, macOS/Linux/Windows):

```bash
# Auto-import existing MCP configs from Claude Desktop, Cursor, or VS Code
npx antigravity-mcp-setup import --dry-run
npx antigravity-mcp-setup import

# Auto-detect your MCP config and test all stdio + remote HTTP/SSE servers
npx antigravity-mcp-setup check

# Fix bare command names (npx, uvx, node, python3) to absolute paths in-place
npx antigravity-mcp-setup check --fix

# Output machine-readable JSON for CI pipelines or AI agents
npx antigravity-mcp-setup check --json

# Convert a `claude mcp add` command to Antigravity MCP JSON
npx antigravity-mcp-setup convert "claude mcp add demo -e API_KEY=YOUR_KEY -- npx -y @modelcontextprotocol/server-everything"
```

## Import from Claude Desktop, Cursor, or VS Code

`import` auto-detects existing MCP configs on macOS, Linux, and Windows, resolves bare `command` binaries to absolute paths, and merges them into your Antigravity config without overwriting existing entries (unless `--force` is passed):

- **Claude Desktop:**
  - macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`
  - Linux: `~/.config/Claude/claude_desktop_config.json`
  - Windows: `%APPDATA%/Claude/claude_desktop_config.json`
- **Cursor:** `~/.cursor/mcp.json` and `./.cursor/mcp.json`
- **VS Code:** `./.vscode/mcp.json` (supports both `mcpServers` and `servers` keys)

```bash
npx antigravity-mcp-setup import --from all --dry-run
npx antigravity-mcp-setup import --from vscode --out ./.mcp.json --force
```

## Convert claude mcp add to Antigravity

Paste any `claude mcp add ...` command or pass an existing `claude_desktop_config.json` / Cursor `.mcp.json` file:

```bash
# Mode A: CLI command string -> stdout JSON
npx antigravity-mcp-setup convert "claude mcp add github -e GITHUB_TOKEN=ghp_123 -- npx -y @modelcontextprotocol/server-github"

# Mode B: Existing JSON file -> merge into Antigravity config
npx antigravity-mcp-setup convert ~/Library/Application\ Support/Claude/claude_desktop_config.json --out ~/.gemini/antigravity/mcp_config.json
```

All bare `command` names (`npx`, `uvx`, `node`, `python3`, etc.) are automatically resolved to their absolute executable paths across `PATH`, `/opt/homebrew/bin`, `/usr/local/bin`, `~/.local/bin`, and `~/.nvm` on macOS/Linux, and via `where` (preferring `.cmd`/`.exe` shims) on Windows.

## Fix Antigravity MCP servers not working

GUI-launched IDEs on macOS, Linux, and Windows often launch without your interactive shell `PATH`, causing `npx` or `uvx` MCP servers to fail silently.

`check` (alias `doctor`) diagnoses and fixes the most common issues:

- Verifies that every stdio `command` binary exists and is executable
- Warns about empty or placeholder `env` values (`YOUR_...`, `REPLACE_...`, `<...>`, `xxx`)
- Spawns each stdio server, sends a JSON-RPC 2.0 `initialize` handshake (`protocolVersion: "2024-11-05"`), and reports latency or `stderr` failures
- Probes remote HTTP/SSE servers (`url` / `httpUrl`) via `HEAD` (with `GET` fallback) and reports reachability or auth warnings (`HTTP 401`/`403`)
- With `--fix`, rewrites bare `command` names to absolute paths in-place
- With `--json`, prints structured JSON (`{ configPath, passed, failed, skipped, servers }`)

```bash
npx antigravity-mcp-setup check --timeout 5000 --fix
npx antigravity-mcp-setup check --json
```

## Default config paths

When no path is passed to `check`, `antigravity-mcp-setup` auto-detects the first existing file in this order:

1. `./.mcp.json` (workspace-local)
2. `~/.gemini/config/mcp_config.json` (Gemini CLI global)
3. `~/.gemini/antigravity/mcp_config.json` (Antigravity global)

## Starter MCP template & agent rule

This repo includes a zero-dependency stdio MCP starter and a drop-in agent rule:

- **Starter server**: [`templates/stdio-server/index.mjs`](./templates/stdio-server/index.mjs) — strict `stderr`-only logging, handles `initialize`, `tools/list`, and `tools/call` (`ping`).
- **Agent rule**: Copy [`rules/antigravity-mcp.md`](./rules/antigravity-mcp.md) into your workspace's `.agents/rules/` directory:

```bash
npx antigravity-mcp-setup init-rule
# or specify a custom directory:
npx antigravity-mcp-setup init-rule --dir .agents/rules
```

## Demo

> _Placeholder: 10-second terminal GIF showing `import`, `convert`, `check --fix`, and `check` passing._

## License

[MIT](./LICENSE) © 2026
