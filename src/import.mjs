import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { detectConfigPath, expandHome } from './config-path.mjs';
import { resolveBinary } from './resolve.mjs';

const VALID_SOURCES = new Set(['claude', 'cursor', 'vscode', 'all']);

/**
 * Return candidate MCP config file paths for the requested source(s).
 * @param {{
 *   from?: string,
 *   cwd?: string,
 *   homeDir?: string,
 *   platform?: string,
 *   appData?: string
 * }} [options]
 * @returns {Array<{ source: string, path: string }>}
 */
export function getImportSources(options = {}) {
  const from = (options.from || 'all').toLowerCase();
  if (!VALID_SOURCES.has(from)) {
    throw new Error(`Invalid --from source "${options.from}". Expected claude, cursor, vscode, or all.`);
  }

  const cwd = options.cwd ?? process.cwd();
  const homeDir = options.homeDir ?? os.homedir();
  const platform = options.platform ?? process.platform;
  const appData = options.appData ?? process.env.APPDATA ?? path.join(homeDir, 'AppData', 'Roaming');

  const candidates = [];

  if (from === 'all' || from === 'claude') {
    let claudePath;
    if (platform === 'darwin') {
      claudePath = path.join(homeDir, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
    } else if (platform === 'win32') {
      claudePath = path.join(appData, 'Claude', 'claude_desktop_config.json');
    } else {
      claudePath = path.join(homeDir, '.config', 'Claude', 'claude_desktop_config.json');
    }
    candidates.push({ source: 'claude', path: claudePath });
  }

  if (from === 'all' || from === 'cursor') {
    candidates.push({ source: 'cursor', path: path.join(homeDir, '.cursor', 'mcp.json') });
    candidates.push({ source: 'cursor', path: path.resolve(cwd, '.cursor', 'mcp.json') });
  }

  if (from === 'all' || from === 'vscode') {
    candidates.push({ source: 'vscode', path: path.resolve(cwd, '.vscode', 'mcp.json') });
  }

  return candidates;
}

/**
 * Extract and normalize server entries from a config object.
 * Handles both standard `mcpServers` and VS Code's `servers` key.
 * @param {Record<string, any>} parsed
 * @param {{ resolveFn?: (cmd: string) => string | null }} [options]
 * @returns {Record<string, any>}
 */
export function extractServers(parsed, options = {}) {
  const resolveFn = options.resolveFn ?? resolveBinary;
  const rawServers =
    (parsed?.mcpServers && typeof parsed.mcpServers === 'object' ? parsed.mcpServers : null) ||
    (parsed?.servers && typeof parsed.servers === 'object' ? parsed.servers : null) ||
    {};

  const normalized = {};
  for (const [name, entry] of Object.entries(rawServers)) {
    if (!entry || typeof entry !== 'object') continue;
    const cloned = { ...entry };
    if (typeof cloned.command === 'string' && cloned.command.trim()) {
      const resolved = resolveFn(cloned.command);
      if (resolved) {
        cloned.command = resolved;
      }
    }
    normalized[name] = cloned;
  }

  return normalized;
}

/**
 * Import MCP servers from Claude Desktop, Cursor, and/or VS Code into Antigravity config.
 * @param {{
 *   from?: string,
 *   outFile?: string,
 *   dryRun?: boolean,
 *   force?: boolean,
 *   cwd?: string,
 *   homeDir?: string,
 *   platform?: string,
 *   appData?: string,
 *   resolveFn?: (cmd: string) => string | null,
 *   log?: (line: string) => void
 * }} [options]
 * @returns {{
 *   targetPath: string,
 *   sourcesFound: Array<{ source: string, path: string, count: number }>,
 *   imported: string[],
 *   overwritten: string[],
 *   skipped: string[],
 *   dryRun: boolean,
 *   merged: { mcpServers: Record<string, any> }
 * }}
 */
export function runImport(options = {}) {
  const log = options.log ?? ((line) => console.log(line));
  const cwd = options.cwd ?? process.cwd();
  const homeDir = options.homeDir ?? os.homedir();
  const platform = options.platform ?? process.platform;
  const dryRun = Boolean(options.dryRun);
  const force = Boolean(options.force);
  const resolveFn =
    options.resolveFn ?? ((cmd) => resolveBinary(cmd, { homeDir, platform }));

  const candidates = getImportSources({
    from: options.from,
    cwd,
    homeDir,
    platform,
    appData: options.appData,
  });

  const targetPath = options.outFile
    ? path.resolve(expandHome(options.outFile, homeDir))
    : (detectConfigPath({ cwd, homeDir }) ??
      path.join(homeDir, '.gemini', 'antigravity', 'mcp_config.json'));

  let existing = {};
  if (fs.existsSync(targetPath)) {
    const rawTarget = fs.readFileSync(targetPath, 'utf8').trim();
    if (rawTarget) {
      try {
        existing = JSON.parse(rawTarget);
      } catch (err) {
        throw new Error(`Failed to parse target config "${targetPath}": ${err.message}`);
      }
    }
  }

  const existingServers =
    existing?.mcpServers && typeof existing.mcpServers === 'object' ? { ...existing.mcpServers } : {};

  const sourcesFound = [];
  const discoveredServers = {};

  for (const candidate of candidates) {
    if (!fs.existsSync(candidate.path)) continue;
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(candidate.path, 'utf8'));
    } catch (err) {
      log(`⚠️  Skipping invalid JSON in ${candidate.path}: ${err.message}`);
      continue;
    }

    const extracted = extractServers(parsed, { resolveFn });
    const names = Object.keys(extracted);
    sourcesFound.push({ source: candidate.source, path: candidate.path, count: names.length });

    for (const [name, entry] of Object.entries(extracted)) {
      if (!(name in discoveredServers) || force) {
        discoveredServers[name] = entry;
      }
    }
  }

  const imported = [];
  const overwritten = [];
  const skipped = [];

  for (const [name, entry] of Object.entries(discoveredServers)) {
    if (name in existingServers) {
      if (force) {
        existingServers[name] = entry;
        overwritten.push(name);
      } else {
        skipped.push(name);
      }
    } else {
      existingServers[name] = entry;
      imported.push(name);
    }
  }

  const merged = {
    ...existing,
    mcpServers: existingServers,
  };

  if (sourcesFound.length === 0) {
    log('ℹ️  No existing Claude Desktop, Cursor, or VS Code MCP configs found.');
    return { targetPath, sourcesFound, imported, overwritten, skipped, dryRun, merged };
  }

  for (const src of sourcesFound) {
    log(`📄 Found ${src.source} config (${src.count} server(s)): ${src.path}`);
  }

  for (const name of imported) {
    log(`✅ ${dryRun ? 'Would import' : 'Imported'} "${name}"`);
  }
  for (const name of overwritten) {
    log(`♻️  ${dryRun ? 'Would overwrite' : 'Overwrote'} "${name}" (--force)`);
  }
  for (const name of skipped) {
    log(`⏭  Skipped existing "${name}" (use --force to overwrite)`);
  }

  if (!dryRun && (imported.length > 0 || overwritten.length > 0)) {
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.writeFileSync(targetPath, `${JSON.stringify(merged, null, 2)}\n`, 'utf8');
    log(`💾 Updated ${targetPath}`);
  } else if (dryRun) {
    log(`🔍 Dry run — no changes written to ${targetPath}`);
  } else {
    log(`ℹ️  No new servers to write to ${targetPath}`);
  }

  return { targetPath, sourcesFound, imported, overwritten, skipped, dryRun, merged };
}
