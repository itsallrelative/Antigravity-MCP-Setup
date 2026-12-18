import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const WINDOWS_EXTS = ['.cmd', '.exe', '.bat', ''];

/**
 * Check whether a file path exists, is a regular file, and is executable.
 * On Windows, checks regular file + readability since POSIX X_OK is not used.
 * @param {string} filePath
 * @param {{ platform?: string }} [options]
 * @returns {boolean}
 */
export function isExecutable(filePath, options = {}) {
  const platform = options.platform ?? process.platform;
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    if (platform === 'win32') {
      fs.accessSync(filePath, fs.constants.R_OK);
      return true;
    }
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Collect candidate directories for binary resolution:
 * PATH entries + platform-specific common locations (Homebrew, local bin, nvm).
 * @param {{ env?: Record<string, string | undefined>, homeDir?: string, platform?: string }} [options]
 * @returns {string[]}
 */
export function getSearchPaths(options = {}) {
  const env = options.env ?? process.env;
  const homeDir = options.homeDir ?? os.homedir();
  const platform = options.platform ?? process.platform;
  const seen = new Set();
  const dirs = [];

  const add = (dir) => {
    if (dir && !seen.has(dir)) {
      seen.add(dir);
      dirs.push(dir);
    }
  };

  const delimiter = platform === 'win32' ? ';' : path.delimiter;

  // 1. Current process PATH
  const pathVal = env.PATH ?? env.Path ?? '';
  if (pathVal) {
    for (const p of pathVal.split(delimiter)) {
      add(p);
    }
  }

  // 2. Current Node.js binary directory
  add(path.dirname(process.execPath));

  if (platform === 'win32') {
    const appData = env.APPDATA || path.join(homeDir, 'AppData', 'Roaming');
    const localAppData = env.LOCALAPPDATA || path.join(homeDir, 'AppData', 'Local');
    add(path.join(appData, 'npm'));
    add(path.join(localAppData, 'Programs', 'nodejs'));
    add(path.join(homeDir, '.local', 'bin'));
    return dirs;
  }

  // 3. Common macOS Homebrew & local bin paths
  add('/opt/homebrew/bin');
  add('/opt/homebrew/sbin');
  add('/usr/local/bin');
  add(path.join(homeDir, '.local', 'bin'));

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
 * Pick the best candidate from `where` output on Windows, preferring .cmd/.exe shims.
 * @param {string[]} lines
 * @param {{ platform?: string }} [options]
 * @returns {string | null}
 */
export function selectWindowsCandidate(lines, options = {}) {
  const valid = lines.map((l) => l.trim()).filter((l) => l && isExecutable(l, options));
  if (valid.length === 0) return null;

  for (const ext of ['.cmd', '.exe', '.bat']) {
    const match = valid.find((p) => p.toLowerCase().endsWith(ext));
    if (match) return match;
  }
  return valid[0];
}

/**
 * Resolve a command name or path to an absolute executable path.
 * Returns null if the binary cannot be found or is not executable.
 * @param {string} command
 * @param {{ env?: Record<string, string | undefined>, homeDir?: string, platform?: string, execFileSyncFn?: typeof execFileSync }} [options]
 * @returns {string | null}
 */
export function resolveBinary(command, options = {}) {
  if (!command || typeof command !== 'string') return null;

  const trimmed = command.trim();
  if (!trimmed) return null;

  const platform = options.platform ?? process.platform;
  const execSyncFn = options.execFileSyncFn ?? execFileSync;

  // If command contains a path separator or Windows drive prefix, resolve directly
  const isPathLike =
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    (platform === 'win32' && /^[A-Za-z]:/.test(trimmed));

  if (isPathLike) {
    const resolved = path.resolve(trimmed);
    if (isExecutable(resolved, { platform })) return resolved;
    if (platform === 'win32' && !/\.(cmd|exe|bat)$/i.test(resolved)) {
      for (const ext of ['.cmd', '.exe', '.bat']) {
        if (isExecutable(`${resolved}${ext}`, { platform })) {
          return `${resolved}${ext}`;
        }
      }
    }
    return null;
  }

  // Try `where` on Windows or `which` on POSIX
  const lookupCmd = platform === 'win32' ? 'where' : 'which';
  try {
    const out = execSyncFn(lookupCmd, [trimmed], {
      encoding: 'utf8',
      env: options.env ?? process.env,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    const lines = out.split(/\r?\n/);
    if (platform === 'win32') {
      const picked = selectWindowsCandidate(lines, { platform });
      if (picked) return picked;
    } else {
      const firstLine = lines[0]?.trim();
      if (firstLine && isExecutable(firstLine, { platform })) {
        return firstLine;
      }
    }
  } catch {
    // Fall through to manual search paths
  }

  // Fallback across search paths
  const exts = platform === 'win32' && !/\.(cmd|exe|bat)$/i.test(trimmed) ? WINDOWS_EXTS : [''];
  for (const dir of getSearchPaths(options)) {
    for (const ext of exts) {
      const candidate = path.join(dir, `${trimmed}${ext}`);
      if (isExecutable(candidate, { platform })) {
        return candidate;
      }
    }
  }

  return null;
}
