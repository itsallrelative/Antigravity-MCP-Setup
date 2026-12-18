# Contributing to `antigravity-mcp-setup`

Thank you for helping improve `antigravity-mcp-setup`!

## Principles
- **Zero runtime dependencies:** Only use Node.js built-in modules (`node:fs`, `node:path`, `node:os`, `node:child_process`, `node:http`, `node:test`, `node:assert`).
- **ESM only:** Keep all source and test files as `.mjs` modules.
- **Cross-platform:** Ensure changes work on macOS, Linux, and Windows (`process.platform === "win32"`).

## Local Development

```bash
git clone https://github.com/itsallrelative/Antigravity-MCP-Setup.git
cd Antigravity-MCP-Setup
npm test
```

## Submitting Changes
1. Add or update unit tests in `test/antigravity-mcp-setup.test.mjs` for any bug fix or feature.
2. Ensure `npm test` passes with zero failures.
3. Keep pull requests focused and concise.
