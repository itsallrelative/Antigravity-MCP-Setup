import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { findPlaceholderEnvVars, runCheck } from '../src/check.mjs';
import { detectConfigPath, getDefaultConfigPaths } from '../src/config-path.mjs';
import { convertInput, parseClaudeCliString, tokenizeShellArgs } from '../src/convert.mjs';
import { isExecutable, resolveBinary } from '../src/resolve.mjs';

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

    // 3rd priority
    fs.writeFileSync(paths[2], '{}');
    assert.equal(detectConfigPath({ cwd, homeDir: home }), paths[2]);

    // 2nd priority overrides 3rd
    fs.writeFileSync(paths[1], '{}');
    assert.equal(detectConfigPath({ cwd, homeDir: home }), paths[1]);

    // 1st priority overrides 2nd
    fs.writeFileSync(paths[0], '{}');
    assert.equal(detectConfigPath({ cwd, homeDir: home }), paths[0]);

    fs.rmSync(tmp, { recursive: true, force: true });
  });
});

describe('convert', () => {
  it('tokenizes quoted shell arguments cleanly', () => {
    const tokens = tokenizeShellArgs(`claude mcp add demo -e "GREETING=hello world" -e 'SINGLE=a b' -- node -e "console.log('hi')"`);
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

describe('check & --fix', () => {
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

  it('passes against templates/stdio-server/index.mjs, skips remote servers, and applies --fix', async () => {
    const tmp = makeTempDir();
    const cfgPath = path.join(tmp, '.mcp.json');
    fs.writeFileSync(
      cfgPath,
      JSON.stringify({
        mcpServers: {
          starter: {
            command: 'node',
            args: [TEMPLATE_SERVER],
            env: {
              DEMO_KEY: 'YOUR_KEY',
            },
          },
          remote: {
            url: 'https://example.com/mcp',
          },
        },
      })
    );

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

    const updated = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    assert.equal(updated.mcpServers.starter.command, report.fixes[0].to);

    const output = logs.join('\n');
    assert.match(output, /🔧 Fixed "starter": node ->/);
    assert.match(output, /⚠️\s+starter: env var DEMO_KEY/);
    assert.match(output, /✅ starter: antigravity-stdio-starter/);
    assert.match(output, /⏭\s+remote: skipped remote server/);

    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('returns exitCode 1 when a stdio server exits early or binary is missing', async () => {
    const tmp = makeTempDir();
    const cfgPath = path.join(tmp, '.mcp.json');
    fs.writeFileSync(
      cfgPath,
      JSON.stringify({
        mcpServers: {
          broken: {
            command: 'node',
            args: ['-e', 'console.error("boom"); process.exit(2);'],
          },
          missing: {
            command: 'nonexistent-mcp-bin-9999',
            args: [],
          },
        },
      })
    );

    const logs = [];
    const report = await runCheck({
      configPath: cfgPath,
      timeoutMs: 3000,
      log: (line) => logs.push(line),
      errorLog: (line) => logs.push(line),
    });

    assert.equal(report.exitCode, 1);
    const output = logs.join('\n');
    assert.match(output, /❌ broken:/);
    assert.match(output, /stderr: boom/);
    assert.match(output, /❌ missing: Binary not found/);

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
