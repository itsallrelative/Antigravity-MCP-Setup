import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Expand a leading `~/` to the user's home directory.
 * @param {string} filePath
 * @param {string} [homeDir]
 * @returns {string}
 */
export function expandHome(filePath, homeDir = os.homedir()) {
  if (filePath === '~') return homeDir;
  if (filePath.startsWith('~/') || filePath.startsWith(`~${path.sep}`)) {
    return path.join(homeDir, filePath.slice(2));
  }
  return filePath;
}

/**
 * Return the ordered list of default MCP config file paths.
 * @param {{ cwd?: string, homeDir?: string }} [options]
 * @returns {string[]}
 */
export function getDefaultConfigPaths(options = {}) {
  const cwd = options.cwd ?? process.cwd();
  const homeDir = options.homeDir ?? os.homedir();

  return [
    path.resolve(cwd, '.mcp.json'),
    path.join(homeDir, '.gemini', 'config', 'mcp_config.json'),
    path.join(homeDir, '.gemini', 'antigravity', 'mcp_config.json'),
  ];
}

/**
 * Auto-detect the first existing MCP config file from the default search order.
 * Returns null if none exist.
 * @param {{ cwd?: string, homeDir?: string }} [options]
 * @returns {string | null}
 */
export function detectConfigPath(options = {}) {
  for (const candidate of getDefaultConfigPaths(options)) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}
