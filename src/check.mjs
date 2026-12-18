import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { detectConfigPath, expandHome, getDefaultConfigPaths } from './config-path.mjs';
import { isExecutable, resolveBinary } from './resolve.mjs';

const INITIALIZE_REQUEST = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: {
      name: 'antigravity-mcp-setup',
      version: '0.1.0',
    },
  },
};

/**
 * Identify empty or placeholder environment variable values.
 * @param {Record<string, unknown> | undefined} envObj
 * @returns {Array<{ key: string, reason: string }>}
 */
export function findPlaceholderEnvVars(envObj) {
  if (!envObj || typeof envObj !== 'object') return [];
  const warnings = [];

  for (const [key, rawVal] of Object.entries(envObj)) {
    const val = rawVal == null ? '' : String(rawVal).trim();
    if (val === '') {
      warnings.push({ key, reason: 'empty value' });
    } else if (/YOUR_/i.test(val)) {
      warnings.push({ key, reason: 'placeholder "YOUR_..."' });
    } else if (/REPLACE_/i.test(val)) {
      warnings.push({ key, reason: 'placeholder "REPLACE_..."' });
    } else if (/^<[^<>]+>$/.test(val)) {
      warnings.push({ key, reason: 'placeholder "<...>"' });
    } else if (/xxx/i.test(val)) {
      warnings.push({ key, reason: 'placeholder "xxx"' });
    }
  }

  return warnings;
}

/**
 * Truncate stderr output into a concise single-line or bounded snippet.
 * @param {string} stderrText
 * @param {number} [maxLen]
 * @returns {string}
 */
function formatStderrSnippet(stderrText, maxLen = 240) {
  const cleaned = stderrText.trim().replace(/\s+/g, ' ');
  if (!cleaned) return '';
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 3)}...`;
}

/**
 * Spawn a stdio MCP server, send JSON-RPC `initialize`, and await response.
 * @param {string} command
 * @param {string[]} args
 * @param {Record<string, string>} env
 * @param {string | undefined} cwd
 * @param {number} timeoutMs
 * @returns {Promise<{ ok: boolean, latencyMs: number, serverName?: string, reason?: string, stderr?: string }>}
 */
export function probeStdioServer(command, args, env, cwd, timeoutMs = 5000) {
  return new Promise((resolve) => {
    const start = Date.now();
    let settled = false;
    let stdoutBuffer = '';
    let stderrBuffer = '';
    let timer = null;

    let child;
    try {
      child = spawn(command, args, {
        env: { ...process.env, ...env },
        cwd: cwd || undefined,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (err) {
      resolve({
        ok: false,
        latencyMs: Date.now() - start,
        reason: `Failed to spawn process: ${err.message}`,
      });
      return;
    }

    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try {
        if (!child.killed) {
          child.kill('SIGTERM');
          setTimeout(() => {
            try {
              if (!child.killed) child.kill('SIGKILL');
            } catch {
              // ignore
            }
          }, 150).unref();
        }
      } catch {
        // ignore
      }
      resolve(result);
    };

    timer = setTimeout(() => {
      finish({
        ok: false,
        latencyMs: Date.now() - start,
        reason: `Timed out after ${timeoutMs}ms waiting for initialize response`,
        stderr: formatStderrSnippet(stderrBuffer),
      });
    }, timeoutMs);

    child.stderr.on('data', (chunk) => {
      stderrBuffer += chunk.toString('utf8');
    });

    child.stdout.on('data', (chunk) => {
      stdoutBuffer += chunk.toString('utf8');
      let newlineIdx;
      while ((newlineIdx = stdoutBuffer.indexOf('\n')) !== -1) {
        const line = stdoutBuffer.slice(0, newlineIdx).replace(/\r$/, '').trim();
        stdoutBuffer = stdoutBuffer.slice(newlineIdx + 1);
        if (!line) continue;

        try {
          const msg = JSON.parse(line);
          if (msg && msg.id === INITIALIZE_REQUEST.id) {
            const latencyMs = Date.now() - start;
            if (msg.error) {
              finish({
                ok: false,
                latencyMs,
                reason: `JSON-RPC error ${msg.error.code ?? ''}: ${msg.error.message ?? 'unknown error'}`.trim(),
                stderr: formatStderrSnippet(stderrBuffer),
              });
            } else {
              finish({
                ok: true,
                latencyMs,
                serverName: msg.result?.serverInfo?.name || 'unknown',
              });
            }
            return;
          }
        } catch {
          // Ignore non-JSON lines or wait for complete JSON-RPC message
        }
      }
    });

    child.on('error', (err) => {
      finish({
        ok: false,
        latencyMs: Date.now() - start,
        reason: `Process error: ${err.message}`,
        stderr: formatStderrSnippet(stderrBuffer),
      });
    });

    child.on('exit', (code, signal) => {
      if (!settled) {
        const exitDetail = signal ? `signal ${signal}` : `code ${code}`;
        finish({
          ok: false,
          latencyMs: Date.now() - start,
          reason: `Exited early with ${exitDetail} before initialize response`,
          stderr: formatStderrSnippet(stderrBuffer),
        });
      }
    });

    // Send initialize request
    try {
      child.stdin.write(`${JSON.stringify(INITIALIZE_REQUEST)}\n`);
    } catch (err) {
      finish({
        ok: false,
        latencyMs: Date.now() - start,
        reason: `Failed to write initialize request: ${err.message}`,
        stderr: formatStderrSnippet(stderrBuffer),
      });
    }
  });
}

/**
 * Run pre-flight checks on an MCP config file.
 * @param {{
 *   configPath?: string,
 *   timeoutMs?: number,
 *   fix?: boolean,
 *   cwd?: string,
 *   homeDir?: string,
 *   log?: (line: string) => void,
 *   errorLog?: (line: string) => void
 * }} [options]
 * @returns {Promise<{ exitCode: number, configPath: string | null, results: any[], fixes: Array<{ name: string, from: string, to: string }> }>}
 */
export async function runCheck(options = {}) {
  const log = options.log ?? ((line) => console.log(line));
  const errorLog = options.errorLog ?? ((line) => console.error(line));
  const timeoutMs = options.timeoutMs ?? 5000;
  const fix = Boolean(options.fix);

  let targetPath = options.configPath
    ? path.resolve(expandHome(options.configPath, options.homeDir))
    : detectConfigPath({ cwd: options.cwd, homeDir: options.homeDir });

  if (!targetPath) {
    const searched = getDefaultConfigPaths({ cwd: options.cwd, homeDir: options.homeDir });
    errorLog('❌ No MCP config file found. Searched:');
    for (const p of searched) {
      errorLog(`   - ${p}`);
    }
    return { exitCode: 1, configPath: null, results: [], fixes: [] };
  }

  if (!fs.existsSync(targetPath)) {
    errorLog(`❌ Config file not found: ${targetPath}`);
    return { exitCode: 1, configPath: targetPath, results: [], fixes: [] };
  }

  log(`Checking MCP config: ${targetPath}`);

  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(targetPath, 'utf8'));
  } catch (err) {
    errorLog(`❌ Failed to parse JSON in ${targetPath}: ${err.message}`);
    return { exitCode: 1, configPath: targetPath, results: [], fixes: [] };
  }

  const servers = parsed?.mcpServers;
  if (!servers || typeof servers !== 'object' || Object.keys(servers).length === 0) {
    log('ℹ️  No servers configured in mcpServers.');
    return { exitCode: 0, configPath: targetPath, results: [], fixes: [] };
  }

  // Apply --fix before probing so checks run against the fixed paths
  const fixes = [];
  if (fix) {
    for (const [name, entry] of Object.entries(servers)) {
      if (!entry || typeof entry !== 'object' || typeof entry.command !== 'string') continue;
      const original = entry.command.trim();
      if (!original) continue;
      const isBare = !original.includes('/') && !original.includes(path.sep);
      if (isBare) {
        const resolved = resolveBinary(original);
        if (resolved && resolved !== original) {
          entry.command = resolved;
          fixes.push({ name, from: original, to: resolved });
          log(`🔧 Fixed "${name}": ${original} -> ${resolved}`);
        }
      }
    }

    if (fixes.length > 0) {
      fs.writeFileSync(targetPath, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8');
    }
  }

  const results = [];
  let hasFailure = false;

  for (const [name, entry] of Object.entries(servers)) {
    if (!entry || typeof entry !== 'object') continue;

    // Skip HTTP/SSE remote servers (no `command`)
    if (!entry.command) {
      const target = entry.url || entry.serverUrl || 'remote endpoint';
      log(`⏭  ${name}: skipped remote server (${target})`);
      results.push({ name, status: 'skipped' });
      continue;
    }

    // Warn about empty or placeholder env vars
    const envWarnings = findPlaceholderEnvVars(entry.env);
    for (const w of envWarnings) {
      log(`⚠️  ${name}: env var ${w.key} has ${w.reason}`);
    }

    // Resolve and verify binary
    const cmd = String(entry.command).trim();
    const resolvedCmd = resolveBinary(cmd);
    if (!resolvedCmd || !isExecutable(resolvedCmd)) {
      hasFailure = true;
      const reason = `Binary not found or not executable: "${cmd}"`;
      log(`❌ ${name}: ${reason}`);
      results.push({ name, status: 'failed', reason });
      continue;
    }

    const args = Array.isArray(entry.args) ? entry.args.map(String) : [];
    const env = entry.env && typeof entry.env === 'object' ? entry.env : {};
    const cwd = typeof entry.cwd === 'string' && entry.cwd.trim() ? entry.cwd : undefined;

    const probe = await probeStdioServer(resolvedCmd, args, env, cwd, timeoutMs);
    if (probe.ok) {
      log(`✅ ${name}: ${probe.serverName} (${probe.latencyMs}ms)`);
      results.push({ name, status: 'passed', latencyMs: probe.latencyMs, serverName: probe.serverName });
    } else {
      hasFailure = true;
      log(`❌ ${name}: ${probe.reason}`);
      if (probe.stderr) {
        log(`   stderr: ${probe.stderr}`);
      }
      results.push({
        name,
        status: 'failed',
        reason: probe.reason,
        stderr: probe.stderr,
      });
    }
  }

  return {
    exitCode: hasFailure ? 1 : 0,
    configPath: targetPath,
    results,
    fixes,
  };
}
