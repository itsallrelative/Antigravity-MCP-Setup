import fs from 'node:fs';
import readline from 'node:readline';
import { runCheck } from './check.mjs';
import { convertInput } from './convert.mjs';
import { runImport } from './import.mjs';

export const SERVER_INFO = {
  name: 'antigravity-mcp-setup',
  version: '0.3.0',
};

export const PROTOCOL_VERSION = '2024-11-05';

export const TOOLS = [
  {
    name: 'mcp_check',
    description:
      'Run pre-flight checks on an MCP config file (JSON-RPC initialize for stdio servers, HEAD/GET reachability for remote HTTP/SSE servers, executable checks, and placeholder env var warnings).',
    inputSchema: {
      type: 'object',
      properties: {
        configPath: {
          type: 'string',
          description:
            'Optional path to MCP config JSON. Auto-detects ./.mcp.json, ~/.gemini/config/mcp_config.json, or ~/.gemini/antigravity/mcp_config.json when omitted.',
        },
        timeoutMs: {
          type: 'number',
          description: 'Per-server timeout in milliseconds (default: 5000).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'mcp_fix_paths',
    description:
      'Rewrite bare command names (npx, uvx, node, python3, etc.) in an MCP config file to resolved absolute executable paths in-place and return the changes.',
    inputSchema: {
      type: 'object',
      properties: {
        configPath: {
          type: 'string',
          description: 'Optional path to MCP config JSON. Auto-detects when omitted.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'mcp_convert',
    description:
      'Convert a `claude mcp add ...` CLI string or an existing JSON config file path into Antigravity MCP JSON with resolved absolute binary paths.',
    inputSchema: {
      type: 'object',
      properties: {
        input: {
          type: 'string',
          description: 'A `claude mcp add ...` command string or path to an existing .json config file.',
        },
        outPath: {
          type: 'string',
          description: 'Optional target config file path to merge the converted servers into.',
        },
      },
      required: ['input'],
      additionalProperties: false,
    },
  },
  {
    name: 'mcp_import',
    description:
      'Auto-detect Claude Desktop, Cursor, and VS Code MCP configs, resolve binary paths, and merge into Antigravity config. Defaults to dryRun=true for safety.',
    inputSchema: {
      type: 'object',
      properties: {
        from: {
          type: 'string',
          enum: ['claude', 'cursor', 'vscode', 'all'],
          description: 'Source editor/app to import from (default: "all").',
        },
        outPath: {
          type: 'string',
          description: 'Optional target config file path.',
        },
        dryRun: {
          type: 'boolean',
          description: 'Preview changes without writing to disk (default: true).',
        },
        force: {
          type: 'boolean',
          description: 'Overwrite existing servers of the same name (default: false).',
        },
      },
      additionalProperties: false,
    },
  },
];

function toolSuccess(data) {
  return {
    content: [
      {
        type: 'text',
        text: typeof data === 'string' ? data : JSON.stringify(data, null, 2),
      },
    ],
  };
}

function toolError(message) {
  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: message,
      },
    ],
  };
}

/**
 * Execute one of the exposed MCP tools.
 * @param {string} name
 * @param {Record<string, any>} args
 */
async function callTool(name, args) {
  switch (name) {
    case 'mcp_check': {
      const configPath = args.configPath !== undefined ? String(args.configPath) : undefined;
      const timeoutMs = args.timeoutMs !== undefined ? Number(args.timeoutMs) : 5000;
      if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
        return toolError(`Invalid timeoutMs: ${args.timeoutMs}`);
      }

      const report = await runCheck({ configPath, timeoutMs, json: true });
      if (!report.configPath || (report.results.length === 0 && report.exitCode === 1)) {
        return {
          isError: true,
          content: [{ type: 'text', text: JSON.stringify(report.jsonReport, null, 2) }],
        };
      }
      return toolSuccess(report.jsonReport);
    }

    case 'mcp_fix_paths': {
      const configPath = args.configPath !== undefined ? String(args.configPath) : undefined;
      const report = await runCheck({ configPath, fix: true, json: true });
      if (!report.configPath || (report.results.length === 0 && report.exitCode === 1)) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                { configPath: report.configPath, fixes: report.fixes, report: report.jsonReport },
                null,
                2
              ),
            },
          ],
        };
      }
      return toolSuccess({
        configPath: report.configPath,
        fixes: report.fixes,
        passed: report.jsonReport.passed,
        failed: report.jsonReport.failed,
        skipped: report.jsonReport.skipped,
      });
    }

    case 'mcp_convert': {
      if (typeof args.input !== 'string' || !args.input.trim()) {
        return toolError('Missing required parameter "input" (string).');
      }
      const outFile = args.outPath !== undefined ? String(args.outPath) : undefined;
      const converted = convertInput(args.input, { outFile });
      return toolSuccess(converted);
    }

    case 'mcp_import': {
      const from = args.from !== undefined ? String(args.from) : 'all';
      const outFile = args.outPath !== undefined ? String(args.outPath) : undefined;
      const dryRun = args.dryRun !== undefined ? Boolean(args.dryRun) : true;
      const force = args.force !== undefined ? Boolean(args.force) : false;

      const result = runImport({
        from,
        outFile,
        dryRun,
        force,
        log: () => {},
      });
      return toolSuccess(result);
    }

    default:
      return null;
  }
}

/**
 * Process a single JSON-RPC 2.0 request/notification object.
 * Returns a response object, or `null` for notifications.
 * @param {any} req
 * @returns {Promise<any | null>}
 */
export async function handleJsonRpcMessage(req) {
  if (!req || typeof req !== 'object') {
    return {
      jsonrpc: '2.0',
      id: null,
      error: { code: -32600, message: 'Invalid Request' },
    };
  }

  const { id, method, params } = req;

  // Notifications (e.g. notifications/initialized) have no `id` and expect no reply
  if (id === undefined || id === null) {
    return null;
  }

  if (typeof method !== 'string') {
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32600, message: 'Invalid Request: missing method' },
    };
  }

  switch (method) {
    case 'initialize':
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
        },
      };

    case 'ping':
      return { jsonrpc: '2.0', id, result: {} };

    case 'tools/list':
      return { jsonrpc: '2.0', id, result: { tools: TOOLS } };

    case 'tools/call': {
      if (!params || typeof params !== 'object' || typeof params.name !== 'string') {
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32602, message: 'Invalid params: expected { name, arguments? }' },
        };
      }

      const args = params.arguments && typeof params.arguments === 'object' ? params.arguments : {};
      try {
        const result = await callTool(params.name, args);
        if (result === null) {
          return {
            jsonrpc: '2.0',
            id,
            error: { code: -32601, message: `Unknown tool: ${params.name}` },
          };
        }
        return { jsonrpc: '2.0', id, result };
      } catch (err) {
        return {
          jsonrpc: '2.0',
          id,
          result: toolError(err?.message || 'Tool execution failed'),
        };
      }
    }

    default:
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Method not found: ${method}` },
      };
  }
}

/**
 * Start the stdio MCP server and process newline-delimited JSON-RPC messages until EOF.
 * @returns {Promise<number>}
 */
export function startServer() {
  return new Promise((resolve) => {
    console.error(`[${SERVER_INFO.name}] v${SERVER_INFO.version} MCP server listening on stdio`);

    const rl = readline.createInterface({
      input: process.stdin,
      crlfDelay: Infinity,
    });

    let pending = Promise.resolve();

    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;

      pending = pending.then(async () => {
        let msg;
        try {
          msg = JSON.parse(trimmed);
        } catch (err) {
          console.error(`[${SERVER_INFO.name}] invalid JSON: ${err.message}`);
          process.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: null,
              error: { code: -32700, message: 'Parse error' },
            })}\n`
          );
          return;
        }

        const response = await handleJsonRpcMessage(msg);
        if (response !== null) {
          process.stdout.write(`${JSON.stringify(response)}\n`);
        }
      });
    });

    rl.on('close', () => {
      pending.then(() => resolve(0));
    });
  });
}
