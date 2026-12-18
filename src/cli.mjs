import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCheck } from './check.mjs';
import { convertInput } from './convert.mjs';
import { runImport } from './import.mjs';
import { startServer } from './server.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PACKAGE_ROOT = path.resolve(__dirname, '..');

function getVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8'));
    return pkg.version || '0.2.0';
  } catch {
    return '0.2.0';
  }
}

function printHelp() {
  console.log(`antigravity-mcp-setup v${getVersion()}
Convert, import, validate, and fix MCP server configurations for Antigravity and Gemini CLI.

Usage:
  agy-mcp-setup <command> [options]

Commands:
  convert <input> [--out <file>]
      Convert a \`claude mcp add ...\` CLI string or a Claude/Cursor JSON config
      file into Antigravity MCP JSON with resolved absolute binary paths.

  import [--from claude|cursor|vscode|all] [--out <file>] [--dry-run] [--force]
      Auto-detect existing Claude Desktop, Cursor, and VS Code MCP configs,
      resolve binary paths, and merge into your Antigravity config.

  check [config.json] [--timeout <ms>] [--fix] [--json]
      Pre-flight test stdio MCP servers (JSON-RPC initialize) and remote
      HTTP/SSE servers (HEAD/GET reachability), check executables, and flag
      placeholder env vars. Auto-detects ./.mcp.json,
      ~/.gemini/config/mcp_config.json, or ~/.gemini/antigravity/mcp_config.json.
      Use --fix to rewrite bare command names to absolute paths in-place.
      Use --json for machine-readable output.

  init-rule [--dir <path>]
      Copy the Antigravity MCP agent checklist rule into your workspace
      (default: .agents/rules).

  serve
      Start a zero-dependency stdio MCP server exposing mcp_check,
      mcp_fix_paths, mcp_convert, and mcp_import as MCP tools.

Options:
  -h, --help       Show this help message
  -v, --version    Show version number

Examples:
  agy-mcp-setup import --dry-run
  agy-mcp-setup convert "claude mcp add demo -e API_KEY=YOUR_KEY -- npx -y @modelcontextprotocol/server-everything"
  agy-mcp-setup check --fix
  agy-mcp-setup check --json
  agy-mcp-setup init-rule
`);
}

/**
 * Handle `convert <input> [--out <file>]`.
 * @param {string[]} args
 * @returns {number}
 */
function handleConvert(args) {
  let outFile;
  const positional = [];

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--out' || arg === '-o') {
      outFile = args[++i];
      if (!outFile) {
        console.error('❌ Missing file path after --out');
        return 1;
      }
    } else if (arg.startsWith('--out=')) {
      outFile = arg.slice('--out='.length);
    } else if (arg === '-h' || arg === '--help') {
      printHelp();
      return 0;
    } else {
      positional.push(arg);
    }
  }

  if (positional.length === 0) {
    console.error('❌ Missing <input>. Provide a `claude mcp add ...` string or a .json file path.');
    return 1;
  }

  const input = positional.join(' ');
  const result = convertInput(input, { outFile });

  if (outFile) {
    const count = Object.keys(result.mcpServers || {}).length;
    console.log(`✅ Wrote ${count} server(s) to ${path.resolve(outFile)}`);
  } else {
    console.log(JSON.stringify(result, null, 2));
  }
  return 0;
}

/**
 * Handle `import [--from claude|cursor|vscode|all] [--out <file>] [--dry-run] [--force]`.
 * @param {string[]} args
 * @returns {number}
 */
function handleImport(args) {
  let from = 'all';
  let outFile;
  let dryRun = false;
  let force = false;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--from' || arg === '-f') {
      from = args[++i];
      if (!from) {
        console.error('❌ Missing value after --from');
        return 1;
      }
    } else if (arg.startsWith('--from=')) {
      from = arg.slice('--from='.length);
    } else if (arg === '--out' || arg === '-o') {
      outFile = args[++i];
      if (!outFile) {
        console.error('❌ Missing file path after --out');
        return 1;
      }
    } else if (arg.startsWith('--out=')) {
      outFile = arg.slice('--out='.length);
    } else if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--force') {
      force = true;
    } else if (arg === '-h' || arg === '--help') {
      printHelp();
      return 0;
    } else {
      console.error(`❌ Unknown option: ${arg}`);
      return 1;
    }
  }

  runImport({ from, outFile, dryRun, force });
  return 0;
}

/**
 * Handle `check [config.json] [--timeout <ms>] [--fix] [--json]`.
 * @param {string[]} args
 * @returns {Promise<number>}
 */
async function handleCheck(args) {
  let configPath;
  let timeoutMs = 5000;
  let fix = false;
  let json = false;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--fix') {
      fix = true;
    } else if (arg === '--json') {
      json = true;
    } else if (arg === '--timeout' || arg === '-t') {
      const val = args[++i];
      const parsed = Number(val);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        console.error(`❌ Invalid --timeout value: "${val}"`);
        return 1;
      }
      timeoutMs = parsed;
    } else if (arg.startsWith('--timeout=')) {
      const val = arg.slice('--timeout='.length);
      const parsed = Number(val);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        console.error(`❌ Invalid --timeout value: "${val}"`);
        return 1;
      }
      timeoutMs = parsed;
    } else if (arg === '-h' || arg === '--help') {
      printHelp();
      return 0;
    } else if (arg.startsWith('-')) {
      console.error(`❌ Unknown option: ${arg}`);
      return 1;
    } else if (!configPath) {
      configPath = arg;
    } else {
      console.error(`❌ Unexpected argument: ${arg}`);
      return 1;
    }
  }

  const report = await runCheck({ configPath, timeoutMs, fix, json });
  if (json) {
    console.log(JSON.stringify(report.jsonReport, null, 2));
  }
  return report.exitCode;
}

/**
 * Handle `init-rule [--dir .agents/rules]`.
 * @param {string[]} args
 * @returns {number}
 */
function handleInitRule(args) {
  let targetDir = '.agents/rules';

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--dir' || arg === '-d') {
      targetDir = args[++i];
      if (!targetDir) {
        console.error('❌ Missing directory path after --dir');
        return 1;
      }
    } else if (arg.startsWith('--dir=')) {
      targetDir = arg.slice('--dir='.length);
    } else if (arg === '-h' || arg === '--help') {
      printHelp();
      return 0;
    } else {
      console.error(`❌ Unknown option: ${arg}`);
      return 1;
    }
  }

  const srcRule = path.join(PACKAGE_ROOT, 'rules', 'antigravity-mcp.md');
  if (!fs.existsSync(srcRule)) {
    console.error(`❌ Rule template not found at ${srcRule}`);
    return 1;
  }

  const destDir = path.resolve(targetDir);
  const destFile = path.join(destDir, 'antigravity-mcp.md');
  fs.mkdirSync(destDir, { recursive: true });
  fs.copyFileSync(srcRule, destFile);
  console.log(`✅ Copied Antigravity MCP rule to ${destFile}`);
  return 0;
}

/**
 * Run the CLI with the given argv slice (excluding `node` and script path).
 * @param {string[]} argv
 * @returns {Promise<number>}
 */
export async function runCli(argv = process.argv.slice(2)) {
  if (argv.length === 0 || argv[0] === '-h' || argv[0] === '--help' || argv[0] === 'help') {
    printHelp();
    return 0;
  }

  if (argv[0] === '-v' || argv[0] === '--version') {
    console.log(getVersion());
    return 0;
  }

  const [command, ...rest] = argv;

  try {
    switch (command) {
      case 'convert':
        return handleConvert(rest);
      case 'import':
        return handleImport(rest);
      case 'check':
      case 'doctor':
        return await handleCheck(rest);
      case 'init-rule':
        return handleInitRule(rest);
      case 'serve':
        return await startServer();
      default:
        console.error(`❌ Unknown command: "${command}"\n`);
        printHelp();
        return 1;
    }
  } catch (err) {
    console.error(`❌ ${err.message}`);
    return 1;
  }
}
