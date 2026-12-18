import fs from 'node:fs';
import path from 'node:path';
import { resolveBinary } from './resolve.mjs';

/**
 * Tokenize a shell command string, respecting single quotes, double quotes,
 * and backslash escapes.
 * @param {string} input
 * @returns {string[]}
 */
export function tokenizeShellArgs(input) {
  const tokens = [];
  let current = '';
  let inToken = false;
  let quote = null; // null | "'" | '"'

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];

    if (quote === "'") {
      if (ch === "'") {
        quote = null;
      } else {
        current += ch;
      }
      inToken = true;
      continue;
    }

    if (quote === '"') {
      if (ch === '"') {
        quote = null;
      } else if (ch === '\\' && i + 1 < input.length) {
        const next = input[i + 1];
        if (next === '"' || next === '\\' || next === '$' || next === '`') {
          current += next;
          i += 1;
        } else {
          current += ch;
        }
      } else {
        current += ch;
      }
      inToken = true;
      continue;
    }

    // Outside quotes
    if (/\s/.test(ch)) {
      if (inToken) {
        tokens.push(current);
        current = '';
        inToken = false;
      }
      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      inToken = true;
      continue;
    }

    if (ch === '\\' && i + 1 < input.length) {
      current += input[i + 1];
      i += 1;
      inToken = true;
      continue;
    }

    current += ch;
    inToken = true;
  }

  if (quote !== null) {
    throw new Error(`Unterminated ${quote} quote in command string`);
  }

  if (inToken) {
    tokens.push(current);
  }

  return tokens;
}

/**
 * Parse a `KEY=VALUE` environment variable assignment.
 * @param {string} pair
 * @returns {[string, string]}
 */
function parseEnvPair(pair) {
  const eqIndex = pair.indexOf('=');
  if (eqIndex <= 0) {
    throw new Error(`Invalid environment variable "${pair}". Expected KEY=VALUE.`);
  }
  return [pair.slice(0, eqIndex), pair.slice(eqIndex + 1)];
}

/**
 * Resolve a server entry's `command` to an absolute path when possible.
 * @param {Record<string, any>} entry
 * @param {{ resolveFn?: (cmd: string) => string | null }} [options]
 * @returns {Record<string, any>}
 */
function resolveServerEntry(entry, options = {}) {
  const resolveFn = options.resolveFn ?? resolveBinary;
  const cloned = { ...entry };

  if (typeof cloned.command === 'string' && cloned.command.trim()) {
    const resolved = resolveFn(cloned.command);
    if (resolved) {
      cloned.command = resolved;
    }
  }

  return cloned;
}

/**
 * Parse a `claude mcp add ...` CLI string into `{ mcpServers: { [name]: ... } }`.
 * @param {string} cliString
 * @param {{ resolveFn?: (cmd: string) => string | null }} [options]
 * @returns {{ mcpServers: Record<string, any> }}
 */
export function parseClaudeCliString(cliString, options = {}) {
  const tokens = tokenizeShellArgs(cliString.trim());
  if (tokens.length === 0) {
    throw new Error('Empty command string');
  }

  let idx = 0;
  if (tokens[0] === 'claude') idx += 1;
  if (tokens[idx] === 'mcp') idx += 1;
  if (tokens[idx] === 'add') idx += 1;

  const dashDashIndex = tokens.indexOf('--', idx);
  const headTokens = dashDashIndex === -1 ? tokens.slice(idx) : tokens.slice(idx, dashDashIndex);
  const tailTokens = dashDashIndex === -1 ? [] : tokens.slice(dashDashIndex + 1);

  const env = {};
  let transport = 'stdio';
  const positional = [];

  for (let i = 0; i < headTokens.length; i += 1) {
    const tok = headTokens[i];

    if (tok === '-e' || tok === '--env') {
      const val = headTokens[++i];
      if (!val) throw new Error(`Missing value after ${tok}`);
      const [k, v] = parseEnvPair(val);
      env[k] = v;
    } else if (tok.startsWith('--env=')) {
      const [k, v] = parseEnvPair(tok.slice('--env='.length));
      env[k] = v;
    } else if (tok === '-t' || tok === '--transport') {
      const val = headTokens[++i];
      if (!val) throw new Error(`Missing value after ${tok}`);
      transport = val;
    } else if (tok.startsWith('--transport=')) {
      transport = tok.slice('--transport='.length);
    } else if (tok === '-s' || tok === '--scope') {
      // Scope is handled by target config file in Antigravity; consume value
      const val = headTokens[++i];
      if (!val) throw new Error(`Missing value after ${tok}`);
    } else if (tok.startsWith('--scope=')) {
      // Consumed
    } else if (tok.startsWith('-')) {
      throw new Error(`Unknown option "${tok}" in claude mcp add command`);
    } else {
      positional.push(tok);
    }
  }

  const name = positional[0];
  if (!name) {
    throw new Error('Missing server <name> in claude mcp add command');
  }

  // Handle remote HTTP/SSE transport if no `--` command was provided
  if (dashDashIndex === -1) {
    if ((transport === 'http' || transport === 'sse') && positional[1]) {
      const serverConfig = { url: positional[1] };
      if (Object.keys(env).length > 0) {
        serverConfig.env = env;
      }
      return { mcpServers: { [name]: serverConfig } };
    }
    throw new Error('Missing "--" separator before server command in claude mcp add string');
  }

  if (tailTokens.length === 0) {
    throw new Error('Missing server command after "--"');
  }

  const [command, ...args] = tailTokens;
  const serverConfig = resolveServerEntry(
    {
      command,
      args,
      ...(Object.keys(env).length > 0 ? { env } : {}),
    },
    options
  );

  return {
    mcpServers: {
      [name]: serverConfig,
    },
  };
}

/**
 * Convert a Claude Desktop / Cursor / MCP JSON config file into Antigravity MCP JSON.
 * @param {string} filePath
 * @param {{ resolveFn?: (cmd: string) => string | null }} [options]
 * @returns {{ mcpServers: Record<string, any> }}
 */
export function convertConfigFile(filePath, options = {}) {
  const raw = fs.readFileSync(filePath, 'utf8');
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Failed to parse JSON file "${filePath}": ${err.message}`);
  }

  if (!parsed || typeof parsed !== 'object' || !parsed.mcpServers || typeof parsed.mcpServers !== 'object') {
    throw new Error(`Invalid MCP config in "${filePath}": expected a top-level "mcpServers" object`);
  }

  const mcpServers = {};
  for (const [name, entry] of Object.entries(parsed.mcpServers)) {
    if (entry && typeof entry === 'object') {
      mcpServers[name] = resolveServerEntry(entry, options);
    }
  }

  return { mcpServers };
}

/**
 * Convert either a JSON config file path or a `claude mcp add` CLI string.
 * Optionally merge and write the result to `outFile`.
 * @param {string} input
 * @param {{ outFile?: string, resolveFn?: (cmd: string) => string | null }} [options]
 * @returns {{ mcpServers: Record<string, any> }}
 */
export function convertInput(input, options = {}) {
  if (!input || typeof input !== 'string') {
    throw new Error('Input is required: provide a `claude mcp add ...` string or a path to a .json file');
  }

  const trimmed = input.trim();
  const looksLikeJsonFile =
    trimmed.endsWith('.json') && fs.existsSync(trimmed) && fs.statSync(trimmed).isFile();

  const converted = looksLikeJsonFile
    ? convertConfigFile(trimmed, options)
    : parseClaudeCliString(trimmed, options);

  if (options.outFile) {
    const outPath = path.resolve(options.outFile);
    let existing = {};
    if (fs.existsSync(outPath)) {
      const rawExisting = fs.readFileSync(outPath, 'utf8').trim();
      if (rawExisting) {
        try {
          existing = JSON.parse(rawExisting);
        } catch (err) {
          throw new Error(`Failed to parse existing output file "${outPath}": ${err.message}`);
        }
      }
    }

    const existingServers =
      existing && typeof existing.mcpServers === 'object' && existing.mcpServers !== null
        ? existing.mcpServers
        : {};

    const merged = {
      ...existing,
      mcpServers: {
        ...existingServers,
        ...converted.mcpServers,
      },
    };

    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, `${JSON.stringify(merged, null, 2)}\n`, 'utf8');
    return merged;
  }

  return converted;
}
