import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createTempGitRepo, gitSync, writeRepoFile } from './helpers.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, '..');
const BIN_PATH = join(PROJECT_ROOT, 'bin', 'prguard.js');

/**
 * Run prguard CLI via node.
 * @param {string[]} args
 * @returns {{ code: number, stdout: string, stderr: string }}
 */
function runCli(args) {
  try {
    const stdout = execFileSync(process.execPath, [BIN_PATH, ...args], {
      encoding: 'utf8',
      windowsHide: true,
    });
    return { code: 0, stdout, stderr: '' };
  } catch (err) {
    return {
      code: typeof err.status === 'number' ? err.status : 1,
      stdout: String(err.stdout || ''),
      stderr: String(err.stderr || ''),
    };
  }
}

/**
 * Run prguard CLI with extra environment variables.
 * @param {string[]} args
 * @param {Record<string, string>} env
 */
function runCliWithEnv(args, env) {
  try {
    const stdout = execFileSync(process.execPath, [BIN_PATH, ...args], {
      encoding: 'utf8',
      windowsHide: true,
      env: { ...process.env, ...env },
    });
    return { code: 0, stdout, stderr: '' };
  } catch (err) {
    return {
      code: typeof err.status === 'number' ? err.status : 1,
      stdout: String(err.stdout || ''),
      stderr: String(err.stderr || ''),
    };
  }
}

test('CLI --help and --version', () => {
  const help = runCli(['--help']);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /prguard check/);
  assert.match(help.stdout, /prguard run-ci/);

  const version = runCli(['--version']);
  assert.equal(version.code, 0);
  assert.equal(version.stdout.trim(), '0.1.0');
});

test('CLI check --json returns exit 0 on clean repo and exit 2 on path leak', () => {
  const repo = createTempGitRepo('main');
  try {
    gitSync(repo.dir, ['checkout', '-b', 'feat/cli']);
    writeRepoFile(repo.dir, 'ok.js', 'export const ok = 1;\n');
    gitSync(repo.dir, ['add', '.']);
    gitSync(repo.dir, ['commit', '-m', 'Clean']);

    const cleanRes = runCli(['check', repo.dir, '--json']);
    assert.equal(cleanRes.code, 0);
    const cleanJson = JSON.parse(cleanRes.stdout);
    assert.equal(cleanJson.ok, true);

    const leak = ['D:', 'Codex', 'leak'].join('\\');
    writeRepoFile(repo.dir, 'bad.js', `const p = "${leak.replace(/\\/g, '\\\\')}";\n`);
    gitSync(repo.dir, ['add', 'bad.js']);
    const builtinRes = runCli(['check', repo.dir, '--json']);
    assert.equal(builtinRes.code, 0, 'a D: path is not a built-in leak pattern');

    const envRes = runCliWithEnv(['check', repo.dir, '--json'], {
      PRGUARD_LEAK_PATTERNS: JSON.stringify([String.raw`D:(?:\\{1,2}|/)Codex\b`]),
    });
    assert.equal(envRes.code, 2);
    assert.equal(JSON.parse(envRes.stdout).failures.pathLeaks.length, 1);

    const badEnv = runCliWithEnv(['check', repo.dir, '--json'], { PRGUARD_LEAK_PATTERNS: 'not json' });
    assert.equal(badEnv.code, 1);
    assert.match(JSON.parse(badEnv.stdout).error, /PRGUARD_LEAK_PATTERNS must be a JSON array/);

    const badRegex = runCli(['check', repo.dir, '--json', '--leak-pattern', '(']);
    assert.equal(badRegex.code, 1);
    assert.match(JSON.parse(badRegex.stdout).error, /Invalid leak pattern/);

    const failRes = runCli(['check', repo.dir, '--json', '--leak-pattern', String.raw`D:(?:\\{1,2}|/)Codex\b`]);
    assert.equal(failRes.code, 2);
    const failJson = JSON.parse(failRes.stdout);
    assert.equal(failJson.ok, false);
    assert.equal(failJson.failures.pathLeaks.length, 1);
  } finally {
    repo.cleanup();
  }
});

test('CLI run-ci --dry-run --json outputs discovered commands', () => {
  const res = runCli(['run-ci', PROJECT_ROOT, '--dry-run', '--json']);
  assert.equal(res.code, 0);
  const data = JSON.parse(res.stdout);
  assert.equal(data.ok, true);
  assert.equal(data.dryRun, true);
  assert.ok(data.commands.some((c) => c.command === 'npm test'));
});

test('CLI run-ci previews by default and rejects conflicting flags', () => {
  const dir = mkdtempSync(join(tmpdir(), 'prguard-preview-'));
  try {
    writeRepoFile(dir, 'package.json', JSON.stringify({
      name: 'preview-test',
      scripts: { test: 'node -e "process.exit(3)"' },
    }));
    const result = runCli(['run-ci', dir, '--json']);
    assert.equal(result.code, 0);
    assert.deepEqual(JSON.parse(result.stdout).results, []);

    const conflicting = runCli(['run-ci', dir, '--dry-run', '--execute', '--json']);
    assert.equal(conflicting.code, 1);
    assert.match(JSON.parse(conflicting.stdout).error, /either --dry-run or --execute/);

    const explicitRun = runCli(['run-ci', dir, '--execute', '--json']);
    assert.equal(explicitRun.code, 1);
    assert.equal(JSON.parse(explicitRun.stdout).results[0].exitCode, 3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI run-ci reports when no manifest check can execute', () => {
  const dir = mkdtempSync(join(tmpdir(), 'prguard-no-checks-'));
  try {
    const result = runCli(['run-ci', dir, '--execute']);
    assert.equal(result.code, 1);
    assert.match(result.stdout, /No executable manifest checks found/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Repository contains zero em dashes (U+2014)', () => {
  function walk(dir) {
    for (const entry of readdirSync(dir)) {
      if (entry === '.git' || entry === 'node_modules') continue;
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) {
        walk(full);
      } else {
        const text = readFileSync(full, 'utf8');
        assert.equal(text.includes('\u2014'), false, `Found U+2014 in ${full}`);
      }
    }
  }
  walk(PROJECT_ROOT);
});
