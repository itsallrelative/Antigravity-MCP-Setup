#!/usr/bin/env node
/**
 * Minimal, zero-dependency stdio MCP server starter.
 *
 * Rules for stdio MCP servers:
 * - stdout is reserved exclusively for newline-delimited JSON-RPC 2.0 messages.
 * - All diagnostic/debug logs MUST go to stderr (console.error).
 */

import readline from 'node:readline';

const SERVER_INFO = {
  name: 'antigravity-stdio-starter',
  version: '0.1.0',
};

const PROTOCOL_VERSION = '2024-11-05';

const TOOLS = [
  {
    name: 'ping',
    description: 'Health-check tool that responds with pong and an optional message.',
    inputSchema: {
      type: 'object',
      properties: {
        message: {
          type: 'string',
          description: 'Optional message to echo back.',
        },
      },
      additionalProperties: false,
    },
  },
];

function sendMessage(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function sendResult(id, result) {
  sendMessage({ jsonrpc: '2.0', id, result });
}

function sendError(id, code, message) {
  sendMessage({ jsonrpc: '2.0', id, error: { code, message } });
}

function handleRequest(req) {
  const { id, method, params } = req;

  // Notifications have no `id`; do not reply
  if (id === undefined || id === null) {
    return;
  }

  switch (method) {
    case 'initialize':
      sendResult(id, {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {
          tools: {},
        },
        serverInfo: SERVER_INFO,
      });
      break;

    case 'tools/list':
      sendResult(id, { tools: TOOLS });
      break;

    case 'tools/call': {
      const toolName = params?.name;
      const args = params?.arguments ?? {};
      if (toolName === 'ping') {
        const suffix = args.message ? `: ${String(args.message)}` : '';
        sendResult(id, {
          content: [{ type: 'text', text: `pong${suffix}` }],
        });
      } else {
        sendError(id, -32601, `Unknown tool: ${String(toolName)}`);
      }
      break;
    }

    case 'ping':
      sendResult(id, {});
      break;

    default:
      sendError(id, -32601, `Method not found: ${String(method)}`);
      break;
  }
}

console.error(`[${SERVER_INFO.name}] listening on stdio`);

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;

  try {
    const msg = JSON.parse(trimmed);
    handleRequest(msg);
  } catch (err) {
    console.error(`[${SERVER_INFO.name}] invalid JSON-RPC input: ${err.message}`);
  }
});
