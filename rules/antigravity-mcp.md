# Antigravity MCP Configuration Checklist

When adding, modifying, or debugging MCP servers for Antigravity or Gemini CLI:

1. **Use absolute binary paths in `command`**
   - GUI-launched IDEs often do not inherit your interactive shell `PATH` (Homebrew `/opt/homebrew/bin`, `nvm`, `~/.local/bin`).
   - Always resolve bare commands like `npx`, `uvx`, `node`, or `python3` to their full paths (e.g. `/opt/homebrew/bin/npx`).
   - Run `npx antigravity-mcp-setup check --fix` to auto-rewrite bare commands in-place.

2. **Check the active config file location**
   - Workspace-local: `./.mcp.json`
   - Gemini CLI global: `~/.gemini/config/mcp_config.json`
   - Antigravity global: `~/.gemini/antigravity/mcp_config.json`

3. **Never write logs to `stdout` in stdio MCP servers**
   - `stdout` is strictly reserved for newline-delimited JSON-RPC 2.0 frames.
   - Direct all debug or startup logs to `stderr` (`console.error` in Node.js, `sys.stderr` in Python).

4. **Replace placeholder environment variables**
   - Verify that `env` entries do not contain empty strings or placeholders (`YOUR_...`, `REPLACE_...`, `<...>`, `xxx`).

5. **Pre-flight test before restarting the IDE**
   - Run `npx antigravity-mcp-setup check` to verify each stdio server responds to JSON-RPC `initialize` within the timeout.
