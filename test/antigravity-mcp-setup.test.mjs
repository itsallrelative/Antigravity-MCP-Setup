import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { findPlaceholderEnvVars, runCheck } from '../src/check.mjs';
import { detectConfigPath, getDefaultConfigPaths } from '../src/config-path.mjs';
import { convertInput, parseClaudeCliString, tokenizeShellArgs } from '../src/convert.mjs';
import { getImportSources, runImport } from '../src/import.mjs';
import { isExecutable, resolveBinary, selectWindowsCandidate } from '../src/resolve.mjs';
import { handleJsonRpcMessage } from '../src/server.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const TEMPLATE_SERVER = path.join(REPO_ROOT, 'templates', 'stdio-server', 'index.mjs');
const CLI_BIN = path.join(REPO_ROOT, 'bin', 'agy-mcp-setup.mjs');

function makeTempDir(prefix = 'agy-mcp-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('resolveBinary', () => {
  it('resolves bare `node` to an executable absolute path', () => {
    const resolved = resolveBinary('node');
    assert.ok(resolved, 'expected node to resolve');
    assert.ok(path.isAbsolute(resolved), 'expected absolute path');
    assert.equal(isExecutable(resolved), true);
  });

  it('returns null for a non-existent binary', () => {
    assert.equal(resolveBinary('definitely-missing-binary-xyz-12345'), null);
  });

  it('validates explicit paths', () => {
    assert.equal(resolveBinary(process.execPath), process.execPath);
    assert.equal(resolveBinary('/nonexistent/path/to/binary'), null);
  });

  it('prefers .cmd and .exe shims on Windows via `where`', () => {
    const tmp = makeTempDir();
    const shimless = path.join(tmp, 'npx');
    const cmdShim = path.join(tmp, 'npx.cmd');
    fs.writeFileSync(shimless, 'shell');
    fs.writeFileSync(cmdShim, '@echo off');

    let calledCmd = null;
    const picked = resolveBinary('npx', {
      platform: 'win32',
      execFileSyncFn: (cmd) => {
        calledCmd = cmd;
        return `${shimless}\r\n${cmdShim}\r\n`;
      },
    });

    assert.equal(calledCmd, 'where');
    assert.equal(picked, cmdShim);

    const exeCandidate = path.join(tmp, 'node.exe');
    fs.writeFileSync(exeCandidate, 'exe');
    assert.equal(
      selectWindowsCandidate([shimless, exeCandidate], { platform: 'win32' }),
      exeCandidate
    );

    fs.rmSync(tmp, { recursive: true, force: true });
  });
});

describe('detectConfigPath', () => {
  it('prioritizes ./.mcp.json > ~/.gemini/config/mcp_config.json > ~/.gemini/antigravity/mcp_config.json', () => {
    const tmp = makeTempDir();
    const cwd = path.join(tmp, 'workspace');
    const home = path.join(tmp, 'home');
    fs.mkdirSync(cwd, { recursive: true });
    fs.mkdirSync(path.join(home, '.gemini', 'config'), { recursive: true });
    fs.mkdirSync(path.join(home, '.gemini', 'antigravity'), { recursive: true });

    const paths = getDefaultConfigPaths({ cwd, homeDir: home });
    assert.equal(paths.length, 3);
    assert.equal(detectConfigPath({ cwd, homeDir: home }), null);

    fs.writeFileSync(paths[2], '{}');
    assert.equal(detectConfigPath({ cwd, homeDir: home }), paths[2]);

    fs.writeFileSync(paths[1], '{}');
    assert.equal(detectConfigPath({ cwd, homeDir: home }), paths[1]);

    fs.writeFileSync(paths[0], '{}');
    assert.equal(detectConfigPath({ cwd, homeDir: home }), paths[0]);

    fs.rmSync(tmp, { recursive: true, force: true });
  });
});

describe('convert', () => {
  it('tokenizes quoted shell arguments cleanly', () => {
    const tokens = tokenizeShellArgs(
      `claude mcp add demo -e "GREETING=hello world" -e 'SINGLE=a b' -- node -e "console.log('hi')"`
    );
    assert.deepEqual(tokens, [
      'claude',
      'mcp',
      'add',
      'demo',
      '-e',
      'GREETING=hello world',
      '-e',
      'SINGLE=a b',
      '--',
      'node',
      '-e',
      "console.log('hi')",
    ]);
  });

  it('converts a claude mcp add CLI string with env vars and resolves command', () => {
    const out = parseClaudeCliString(
      'claude mcp add demo -e API_KEY=YOUR_KEY -e "MSG=hello world" --transport stdio -- node /tmp/server.mjs --port 3000'
    );
    assert.ok(out.mcpServers.demo);
    assert.ok(path.isAbsolute(out.mcpServers.demo.command));
    assert.deepEqual(out.mcpServers.demo.args, ['/tmp/server.mjs', '--port', '3000']);
    assert.deepEqual(out.mcpServers.demo.env, {
      API_KEY: 'YOUR_KEY',
      MSG: 'hello world',
    });
  });

  it('converts a claude_desktop_config.json file and merges into --out', () => {
    const tmp = makeTempDir();
    const srcFile = path.join(tmp, 'claude_desktop_config.json');
    const outFile = path.join(tmp, 'nested', 'antigravity', 'mcp_config.json');

    fs.writeFileSync(
      srcFile,
      JSON.stringify({
        mcpServers: {
          starter: {
            command: 'node',
            args: [TEMPLATE_SERVER],
          },
        },
      })
    );

    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(
      outFile,
      JSON.stringify({
        mcpServers: {
          existing: { command: '/usr/bin/true', args: [] },
        },
      })
    );

    const merged = convertInput(srcFile, { outFile });
    assert.ok(merged.mcpServers.existing, 'existing server should be preserved');
    assert.ok(merged.mcpServers.starter, 'converted server should be added');
    assert.ok(path.isAbsolute(merged.mcpServers.starter.command), 'command should be absolute path');

    const onDisk = JSON.parse(fs.readFileSync(outFile, 'utf8'));
    assert.deepEqual(onDisk, merged);

    fs.rmSync(tmp, { recursive: true, force: true });
  });
});

describe('import', () => {
  it('computes platform-specific Claude Desktop paths', () => {
    const darwin = getImportSources({ from: 'claude', homeDir: '/Users/alice', platform: 'darwin' });
    assert.equal(
      darwin[0].path,
      path.join('/Users/alice', 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')
    );

    const linux = getImportSources({ from: 'claude', homeDir: '/home/alice', platform: 'linux' });
    assert.equal(
      linux[0].path,
      path.join('/home/alice', '.config', 'Claude', 'claude_desktop_config.json')
    );

    const win = getImportSources({
      from: 'claude',
      homeDir: 'C:\\Users\\alice',
      appData: 'C:\\Users\\alice\\AppData\\Roaming',
      platform: 'win32',
    });
    assert.equal(
      win[0].path,
      path.join('C:\\Users\\alice\\AppData\\Roaming', 'Claude', 'claude_desktop_config.json')
    );
  });

  it('normalizes VS Code `servers` key, supports --dry-run, and respects --force', () => {
    const tmp = makeTempDir();
    const cwd = path.join(tmp, 'proj');
    const home = path.join(tmp, 'home');
    const outFile = path.join(tmp, 'target', 'mcp_config.json');

    fs.mkdirSync(path.join(cwd, '.vscode'), { recursive: true });
    fs.mkdirSync(path.join(home, '.cursor'), { recursive: true });
    fs.mkdirSync(path.dirname(outFile), { recursive: true });

    // VS Code uses `servers`
    fs.writeFileSync(
      path.join(cwd, '.vscode', 'mcp.json'),
      JSON.stringify({
        servers: {
          vscodeStarter: { command: 'node', args: [TEMPLATE_SERVER] },
          sharedName: { command: 'node', args: ['new.mjs'] },
        },
      })
    );

    // Existing target already has `sharedName`
    fs.writeFileSync(
      outFile,
      JSON.stringify({
        mcpServers: {
          sharedName: { command: '/usr/bin/true', args: ['original.mjs'] },
        },
      })
    );

    // Dry run should not modify outFile
    const dryRes = runImport({
      from: 'vscode',
      outFile,
      dryRun: true,
      cwd,
      homeDir: home,
      log: () => {},
    });
    assert.deepEqual(dryRes.imported, ['vscodeStarter']);
    assert.deepEqual(dryRes.skipped, ['sharedName']);
    const afterDry = JSON.parse(fs.readFileSync(outFile, 'utf8'));
    assert.equal(afterDry.mcpServers.vscodeStarter, undefined);

    // Real import without --force preserves sharedName
    const realRes = runImport({
      from: 'vscode',
      outFile,
      cwd,
      homeDir: home,
      log: () => {},
    });
    assert.deepEqual(realRes.imported, ['vscodeStarter']);
    assert.deepEqual(realRes.skipped, ['sharedName']);
    const afterImport = JSON.parse(fs.readFileSync(outFile, 'utf8'));
    assert.ok(path.isAbsolute(afterImport.mcpServers.vscodeStarter.command));
    assert.deepEqual(afterImport.mcpServers.sharedName.args, ['original.mjs']);

    // Import with --force overwrites sharedName
    const forceRes = runImport({
      from: 'vscode',
      outFile,
      force: true,
      cwd,
      homeDir: home,
      log: () => {},
    });
    assert.deepEqual(forceRes.overwritten, ['vscodeStarter', 'sharedName']);
    const afterForce = JSON.parse(fs.readFileSync(outFile, 'utf8'));
    assert.deepEqual(afterForce.mcpServers.sharedName.args, ['new.mjs']);

    fs.rmSync(tmp, { recursive: true, force: true });
  });
});

describe('check, remote HTTP, --fix, and --json', () => {
  it('flags empty and placeholder env vars', () => {
    const warnings = findPlaceholderEnvVars({
      A: '',
      B: 'YOUR_API_KEY',
      C: 'REPLACE_ME',
      D: '<TOKEN>',
      E: 'sk-xxx',
      F: 'real-secret-value-123',
    });
    assert.deepEqual(
      warnings.map((w) => w.key),
      ['A', 'B', 'C', 'D', 'E']
    );
  });

  it('passes against templates/stdio-server/index.mjs, checks remote HTTP servers, and applies --fix', async () => {
    const server = http.createServer((req, res) => {
      if (req.url === '/ok') {
        res.writeHead(200);
        res.end('ok');
      } else if (req.url === '/head-405') {
        if (req.method === 'HEAD') {
          res.writeHead(405);
          res.end();
        } else {
          res.writeHead(200);
          res.end('ok-via-get');
        }
      } else if (req.url === '/auth') {
        res.writeHead(401);
        res.end('unauthorized');
      } else {
        res.writeHead(500);
        res.end('err');
      }
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const baseUrl = `http://127.0.0.1:${port}`;

    const tmp = makeTempDir();
    const cfgPath = path.join(tmp, '.mcp.json');
    fs.writeFileSync(
      cfgPath,
      JSON.stringify({
        mcpServers: {
          starter: {
            command: 'node',
            args: [TEMPLATE_SERVER],
            env: { DEMO_KEY: 'YOUR_KEY' },
          },
          remoteOk: { url: `${baseUrl}/ok` },
          remoteFallback: { httpUrl: `${baseUrl}/head-405` },
          remoteAuth: { url: `${baseUrl}/auth` },
        },
      })
    );

    try {
      const logs = [];
      const report = await runCheck({
        configPath: cfgPath,
        timeoutMs: 4000,
        fix: true,
        log: (line) => logs.push(line),
        errorLog: (line) => logs.push(line),
      });

      assert.equal(report.exitCode, 0);
      assert.equal(report.fixes.length, 1);
      assert.equal(report.fixes[0].from, 'node');
      assert.ok(path.isAbsolute(report.fixes[0].to));

      const output = logs.join('\n');
      assert.match(output, /🔧 Fixed "starter": node ->/);
      assert.match(output, /⚠️\s+starter: env var DEMO_KEY/);
      assert.match(output, /✅ starter: antigravity-stdio-starter/);
      assert.match(output, /✅ remoteOk: reachable \(HTTP 200/);
      assert.match(output, /✅ remoteFallback: reachable \(HTTP 200/);
      assert.match(output, /⚠️\s+remoteAuth: HTTP 401 — check auth header/);
    } finally {
      server.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('outputs structured --json report and returns exitCode 1 on failure', async () => {
    const tmp = makeTempDir();
    const cfgPath = path.join(tmp, '.mcp.json');
    fs.writeFileSync(
      cfgPath,
      JSON.stringify({
        mcpServers: {
          starter: {
            command: 'node',
            args: [TEMPLATE_SERVER],
          },
          broken: {
            command: 'node',
            args: ['-e', 'console.error("boom"); process.exit(2);'],
          },
          missing: {
            command: 'nonexistent-mcp-bin-9999',
            args: [],
          },
          emptyEntry: {},
        },
      })
    );

    const report = await runCheck({
      configPath: cfgPath,
      timeoutMs: 3000,
      json: true,
    });

    assert.equal(report.exitCode, 1);
    assert.equal(report.jsonReport.configPath, cfgPath);
    assert.equal(report.jsonReport.passed, 1);
    assert.equal(report.jsonReport.failed, 2);
    assert.equal(report.jsonReport.skipped, 1);
    assert.equal(report.jsonReport.servers.length, 4);

    // Verify CLI --json outputs valid JSON to stdout with exit code 1
    let cliStdout = '';
    let cliStatus = 0;
    try {
      cliStdout = execFileSync(process.execPath, [CLI_BIN, 'check', cfgPath, '--json'], {
        encoding: 'utf8',
      });
    } catch (err) {
      cliStatus = err.status;
      cliStdout = err.stdout;
    }
    assert.equal(cliStatus, 1);
    const parsedCli = JSON.parse(cliStdout);
    assert.equal(parsedCli.passed, 1);
    assert.equal(parsedCli.failed, 2);
    assert.equal(parsedCli.skipped, 1);

    fs.rmSync(tmp, { recursive: true, force: true });
  });
});

describe('CLI binary & init-rule', () => {
  it('copies antigravity-mcp.md via init-rule --dir', () => {
    const tmp = makeTempDir();
    const rulesDir = path.join(tmp, '.agents', 'rules');
    const out = execFileSync(process.execPath, [CLI_BIN, 'init-rule', '--dir', rulesDir], {
      encoding: 'utf8',
    });
    assert.match(out, /✅ Copied Antigravity MCP rule/);
    const copied = path.join(rulesDir, 'antigravity-mcp.md');
    assert.equal(fs.existsSync(copied), true);

    fs.rmSync(tmp, { recursive: true, force: true });
  });
});

describe('MCP server (serve)', () => {
  it('handles MCP lifecycle, tools/list, and tool calls via handleJsonRpcMessage', async () => {
    const initRes = await handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2024-11-05' },
    });
    assert.equal(initRes.result.protocolVersion, '2024-11-05');
    assert.equal(initRes.result.serverInfo.name, 'antigravity-mcp-setup');
    assert.equal(initRes.result.serverInfo.version, '0.3.0');

    const notifRes = await handleJsonRpcMessage({
      jsonrpc: '2.0',
      method: 'notifications/initialized',
    });
    assert.equal(notifRes, null);

    const pingRes = await handleJsonRpcMessage({ jsonrpc: '2.0', id: 2, method: 'ping' });
    assert.deepEqual(pingRes.result, {});

    const listRes = await handleJsonRpcMessage({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
    assert.deepEqual(
      listRes.result.tools.map((t) => t.name),
      ['mcp_check', 'mcp_fix_paths', 'mcp_convert', 'mcp_import']
    );

    // mcp_convert success & error
    const convRes = await handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'mcp_convert',
        arguments: { input: 'claude mcp add demo -- node /tmp/s.mjs' },
      },
    });
    const convParsed = JSON.parse(convRes.result.content[0].text);
    assert.ok(path.isAbsolute(convParsed.mcpServers.demo.command));

    const convErr = await handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'mcp_convert', arguments: {} },
    });
    assert.equal(convErr.result.isError, true);

    // mcp_fix_paths + mcp_check
    const tmp = makeTempDir();
    const cfgPath = path.join(tmp, '.mcp.json');
    fs.writeFileSync(
      cfgPath,
      JSON.stringify({
        mcpServers: { starter: { command: 'node', args: [TEMPLATE_SERVER] } },
      })
    );

    const fixRes = await handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'mcp_fix_paths', arguments: { configPath: cfgPath } },
    });
    const fixParsed = JSON.parse(fixRes.result.content[0].text);
    assert.equal(fixParsed.fixes.length, 1);
    assert.equal(fixParsed.passed, 1);

    const checkRes = await handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: { name: 'mcp_check', arguments: { configPath: cfgPath } },
    });
    const checkParsed = JSON.parse(checkRes.result.content[0].text);
    assert.equal(checkParsed.passed, 1);

    // mcp_import defaults dryRun=true
    const importRes = await handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 8,
      method: 'tools/call',
      params: { name: 'mcp_import', arguments: { from: 'vscode', outPath: cfgPath } },
    });
    const importParsed = JSON.parse(importRes.result.content[0].text);
    assert.equal(importParsed.dryRun, true);

    // Unknown method / tool
    const unknownMethod = await handleJsonRpcMessage({ jsonrpc: '2.0', id: 9, method: 'nope' });
    assert.equal(unknownMethod.error.code, -32601);

    const unknownTool = await handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: { name: 'unknown_tool', arguments: {} },
    });
    assert.equal(unknownTool.error.code, -32601);

    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('runs `agy-mcp-setup serve` over stdio with clean JSON-RPC', async () => {
    const child = spawn(process.execPath, [CLI_BIN, 'serve'], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const lines = [];
    let buf = '';
    child.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let idx;
      while ((idx = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (line) lines.push(JSON.parse(line));
      }
    });

    child.stdin.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } })}\n`
    );
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })}\n`);
    child.stdin.end();

    const exitCode = await new Promise((resolve) => child.on('exit', resolve));
    assert.equal(exitCode, 0);
    assert.equal(lines.length, 2);
    assert.equal(lines[0].id, 1);
    assert.equal(lines[0].result.serverInfo.name, 'antigravity-mcp-setup');
    assert.equal(lines[1].id, 2);
    assert.equal(lines[1].result.tools.length, 4);
  });
});
