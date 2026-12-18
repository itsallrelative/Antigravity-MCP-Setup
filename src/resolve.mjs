import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Check whether a file path exists, is a regular file, and is executable.
 * @param {string} filePath
 * @returns {boolean}
 */
export function isExecutable(filePath) {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Collect candidate directories for binary resolution:
 * PATH entries + Homebrew + local bin + nvm node versions.
 * @param {{ env?: Record<string, string | undefined>, homeDir?: string }} [options]
 * @returns {string[]}
 */
export function getSearchPaths(options = {}) {
  const env = options.env ?? process.env;
  const homeDir = options.homeDir ?? os.homedir();
  const seen = new Set();
  const dirs = [];

  const add = (dir) => {
    if (dir && !seen.has(dir)) {
      seen.add(dir);
      dirs.push(dir);
    }
  };

  // 1. Current process PATH
  if (env.PATH) {
    for (const p of env.PATH.split(path.delimiter)) {
      add(p);
    }
  }

  // 2. Common macOS Homebrew & local bin paths
  add('/opt/homebrew/bin');
  add('/opt/homebrew/sbin');
  add('/usr/local/bin');
  add(path.join(homeDir, '.local', 'bin'));

  // 3. Current Node.js binary directory (helpful when launched via nvm/fnm/volta)
  add(path.dirname(process.execPath));

  // 4. nvm installed Node versions (newest first)
  const nvmVersionsDir = path.join(homeDir, '.nvm', 'versions', 'node');
  try {
    if (fs.existsSync(nvmVersionsDir)) {
      const entries = fs
        .readdirSync(nvmVersionsDir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
        .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
      for (const ver of entries) {
        add(path.join(nvmVersionsDir, ver, 'bin'));
      }
    }
  } catch {
    // Ignore unreadable nvm directory
  }

  // 5. Standard POSIX system paths
  add('/usr/bin');
  add('/bin');

  return dirs;
}

/**
 * Resolve a command name or path to an absolute executable path.
 * Returns null if the binary cannot be found or is not executable.
 * @param {string} command
 * @param {{ env?: Record<string, string | undefined>, homeDir?: string }} [options]
 * @returns {string | null}
 */
export function resolveBinary(command, options = {}) {
  if (!command || typeof command !== 'string') return null;

  const trimmed = command.trim();
  if (!trimmed) return null;

  // If command contains a path separator, resolve directly
  if (trimmed.includes('/') || trimmed.includes(path.sep)) {
    const resolved = path.resolve(trimmed);
    return isExecutable(resolved) ? resolved : null;
  }

  // Try `which` first using current environment
  try {
    const out = execFileSync('which', [trimmed], {
      encoding: 'utf8',
      env: options.env ?? process.env,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    const firstLine = out.split(/\r?\n/)[0]?.trim();
    if (firstLine && isExecutable(firstLine)) {
      return firstLine;
    }
  } catch {
    // Fall through to manual search paths
  }

  // Fallback across PATH + Homebrew + local bin + nvm
  for (const dir of getSearchPaths(options)) {
    const candidate = path.join(dir, trimmed);
    if (isExecutable(candidate)) {
      return candidate;
    }
  }

  return null;
}
