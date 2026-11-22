import { exec } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { PrguardError } from './errors.js';

const PACKAGE_SCRIPTS = ['typecheck', 'lint', 'test', 'build'];
const MAX_OUTPUT_BYTES = 1024 * 1024;
const CHECK_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * Detect the Node package manager from lockfiles in repoDir.
 * @param {string} repoDir
 * @returns {'pnpm' | 'yarn' | 'bun' | 'npm'}
 */
function detectPackageManager(repoDir) {
  if (existsSync(join(repoDir, 'pnpm-lock.yaml'))) return 'pnpm';
  if (existsSync(join(repoDir, 'yarn.lock'))) return 'yarn';
  if (existsSync(join(repoDir, 'bun.lock')) || existsSync(join(repoDir, 'bun.lockb'))) return 'bun';
  return 'npm';
}

/**
 * Format a package manager script invocation.
 * @param {'pnpm' | 'yarn' | 'bun' | 'npm'} pm
 * @param {string} script
 * @returns {string}
 */
function formatPmCommand(pm, script) {
  if (script === 'test') {
    return `${pm} test`;
  }
  if (pm === 'yarn') {
    return `yarn ${script}`;
  }
  return `${pm} run ${script}`;
}

/**
 * Extract `run:` commands from a GitHub Actions workflow YAML file without external deps.
 * @param {string} content
 * @returns {string[]}
 */
export function extractWorkflowRunCommands(content) {
  const lines = content.split(/\r?\n/);
  /** @type {string[]} */
  const commands = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const match = /^(\s*)(?:-\s*)?run:\s*(.*)$/.exec(line);
    if (!match) {
      continue;
    }

    const baseIndent = match[1].length;
    const inlineValue = match[2].trim();

    if (inlineValue === '|' || inlineValue === '>') {
      const blockLines = [];
      let blockIndent = null;
      while (i + 1 < lines.length) {
        const nextLine = lines[i + 1];
        if (nextLine.trim() === '') {
          i += 1;
          continue;
        }
        const indentMatch = /^(\s*)/.exec(nextLine);
        const indent = indentMatch ? indentMatch[1].length : 0;
        if (indent <= baseIndent) {
          break;
        }
        if (blockIndent === null) {
          blockIndent = indent;
        }
        blockLines.push(nextLine.slice(blockIndent).trimEnd());
        i += 1;
      }
      for (const cmdLine of blockLines) {
        const trimmed = cmdLine.trim();
        if (trimmed && !trimmed.startsWith('#')) {
          commands.push(trimmed);
        }
      }
    } else if (inlineValue && !inlineValue.startsWith('#')) {
      const unquoted = inlineValue.replace(/^["']|["']$/g, '');
      commands.push(unquoted);
    }
  }

  return commands;
}

/**
 * Discover local CI verification commands in repoDir.
 * @param {string} repoDir
 * @returns {Array<{ source: string, name: string, command: string }>}
 */
export function discoverCiCommands(repoDir) {
  const absDir = resolve(repoDir);
  if (!existsSync(absDir) || !statSync(absDir).isDirectory()) {
    throw new PrguardError(`Directory does not exist: ${absDir}`, 1);
  }

  /** @type {Array<{ source: string, name: string, command: string }>} */
  const discovered = [];
  const seenCommands = new Set();

  const addCommand = (source, name, command) => {
    const normalized = command.trim();
    if (!normalized || seenCommands.has(normalized)) {
      return;
    }
    seenCommands.add(normalized);
    discovered.push({ source, name, command: normalized });
  };

  // 1. package.json
  const pkgPath = join(absDir, 'package.json');
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
      const scripts = pkg?.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {};
      const pm = detectPackageManager(absDir);
      for (const scriptName of PACKAGE_SCRIPTS) {
        if (typeof scripts[scriptName] === 'string' && scripts[scriptName].trim()) {
          addCommand('package.json', scriptName, formatPmCommand(pm, scriptName));
        }
      }
    } catch (err) {
      throw new PrguardError(`Failed to parse package.json: ${err.message}`, 1);
    }
  }

  // 2. pyproject.toml
  const pyprojectPath = join(absDir, 'pyproject.toml');
  if (existsSync(pyprojectPath)) {
    const pyproject = readFileSync(pyprojectPath, 'utf8');
    let matchedTool = false;
    if (/\[tool\.ruff/i.test(pyproject)) {
      addCommand('pyproject.toml', 'ruff', 'ruff check .');
      matchedTool = true;
    }
    if (/\[tool\.mypy/i.test(pyproject)) {
      addCommand('pyproject.toml', 'mypy', 'mypy .');
      matchedTool = true;
    }
    if (/\[tool\.pytest/i.test(pyproject) || !matchedTool) {
      addCommand('pyproject.toml', 'pytest', 'pytest');
    }
  }

  // 3. Cargo.toml
  if (existsSync(join(absDir, 'Cargo.toml'))) {
    addCommand('Cargo.toml', 'cargo-test', 'cargo test');
  }

  // 4. go.mod
  if (existsSync(join(absDir, 'go.mod'))) {
    addCommand('go.mod', 'go-vet', 'go vet ./...');
    addCommand('go.mod', 'go-test', 'go test ./...');
  }

  // 5. .github/workflows/*.yml
  const workflowsDir = join(absDir, '.github', 'workflows');
  if (existsSync(workflowsDir) && statSync(workflowsDir).isDirectory()) {
    const workflowFiles = readdirSync(workflowsDir)
      .filter((f) => /\.ya?ml$/i.test(f))
      .sort();

    for (const file of workflowFiles) {
      const content = readFileSync(join(workflowsDir, file), 'utf8');
      const runCmds = extractWorkflowRunCommands(content);
      runCmds.forEach((cmd, idx) => {
        addCommand(`.github/workflows/${file}`, `workflow-${idx + 1}`, cmd);
      });
    }
  }

  return discovered;
}

/**
 * Execute a shell command in repoDir and return its exit code and output.
 * @param {string} repoDir
 * @param {string} command
 * @returns {Promise<{ code: number, stdout: string, stderr: string }>}
 */
function executeShellCommand(repoDir, command) {
  return new Promise((resolvePromise) => {
    exec(command, {
      cwd: repoDir,
      windowsHide: true,
      timeout: CHECK_TIMEOUT_MS,
      maxBuffer: MAX_OUTPUT_BYTES,
    }, (error, stdout, stderr) => {
      const code = error ? (Number.isInteger(error.code) ? error.code : 1) : 0;
      const detail = error?.killed
        ? 'Local check timed out.'
        : error?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
          ? 'Local check exceeded its output limit.'
          : null;
      resolvePromise({ code, stdout, stderr: detail ? `${stderr}\n${detail}`.trim() : stderr });
    });
  });
}

/**
 * Discover and optionally execute local CI commands.
 * @param {string} repoDir
 * @param {{ dryRun?: boolean }} [options]
 */
export async function runCi(repoDir, options = {}) {
  const { dryRun = true } = options;
  const absDir = resolve(repoDir);
  const commands = discoverCiCommands(absDir);

  if (dryRun) {
    return {
      ok: true,
      exitCode: 0,
      dryRun: true,
      repoDir: absDir,
      commands,
      results: [],
    };
  }

  const runnableCommands = commands.filter(({ source }) => !source.startsWith('.github/workflows/'));
  if (runnableCommands.length === 0) {
    return {
      ok: false,
      exitCode: 1,
      status: 'not_run',
      dryRun: false,
      repoDir: absDir,
      commands,
      results: [],
    };
  }

  const results = [];
  let allPassed = true;

  for (const item of runnableCommands) {
    const start = Date.now();
    const res = await executeShellCommand(absDir, item.command);
    const durationMs = Date.now() - start;
    const passed = res.code === 0;
    if (!passed) {
      allPassed = false;
    }
    results.push({
      ...item,
      passed,
      exitCode: res.code,
      durationMs,
      stdout: res.stdout,
      stderr: res.stderr,
    });
    if (!passed) {
      break;
    }
  }

  return {
    ok: allPassed,
    exitCode: allPassed ? 0 : 1,
    dryRun: false,
    repoDir: absDir,
    commands,
    results,
  };
}
