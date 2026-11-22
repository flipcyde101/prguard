import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { discoverCiCommands, extractWorkflowRunCommands, runCi } from '../src/run-ci.js';
import { writeRepoFile } from './helpers.js';

test('extractWorkflowRunCommands parses inline and multiline run blocks', () => {
  const yml = [
    'jobs:',
    '  test:',
    '    steps:',
    '      - uses: actions/checkout@v4',
    '      - run: npm test',
    '      - name: Multi',
    '        run: |',
    '          # comment ignored',
    '          npm run lint',
    '          npm run build',
  ].join('\n');

  assert.deepEqual(extractWorkflowRunCommands(yml), [
    'npm test',
    'npm run lint',
    'npm run build',
  ]);
});

test('discoverCiCommands finds package.json, pyproject.toml, Cargo.toml, go.mod, and workflows', () => {
  const dir = mkdtempSync(join(tmpdir(), 'prguard-ci-'));
  try {
    writeRepoFile(
      dir,
      'package.json',
      JSON.stringify({
        name: 'polyglot',
        scripts: {
          typecheck: 'tsc --noEmit',
          lint: 'eslint .',
          test: 'node --test',
          build: 'tsc',
          dev: 'vite',
        },
      }),
    );
    writeRepoFile(dir, 'pnpm-lock.yaml', 'lockfileVersion: 9.0\n');
    writeRepoFile(dir, 'pyproject.toml', '[tool.ruff]\n[tool.pytest.ini_options]\n');
    writeRepoFile(dir, 'Cargo.toml', '[package]\nname = "demo"\n');
    writeRepoFile(dir, 'go.mod', 'module example.com/demo\n');
    writeRepoFile(
      dir,
      '.github/workflows/ci.yml',
      'jobs:\n  verify:\n    steps:\n      - run: pnpm test\n      - run: node scripts/check.js\n',
    );

    const commands = discoverCiCommands(dir);
    assert.deepEqual(
      commands.map((c) => c.command),
      [
        'pnpm run typecheck',
        'pnpm run lint',
        'pnpm test',
        'pnpm run build',
        'ruff check .',
        'pytest',
        'cargo test',
        'go vet ./...',
        'go test ./...',
        'node scripts/check.js',
      ],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('runCi executes discovered commands and reports pass/fail', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'prguard-exec-'));
  try {
    writeRepoFile(
      dir,
      'package.json',
      JSON.stringify({
        name: 'exec-test',
        scripts: {
          test: 'node -e "process.exit(0)"',
        },
      }),
    );

    const dry = await runCi(dir);
    assert.equal(dry.ok, true);
    assert.equal(dry.dryRun, true);
    assert.equal(dry.commands.length, 1);
    assert.equal(dry.results.length, 0);

    const pass = await runCi(dir, { dryRun: false });
    assert.equal(pass.ok, true);
    assert.equal(pass.exitCode, 0);
    assert.equal(pass.results.length, 1);
    assert.equal(pass.results[0].passed, true);

    writeRepoFile(
      dir,
      'package.json',
      JSON.stringify({
        name: 'exec-test',
        scripts: {
          test: 'node -e "process.exit(1)"',
        },
      }),
    );

    const fail = await runCi(dir, { dryRun: false });
    assert.equal(fail.ok, false);
    assert.equal(fail.exitCode, 1);
    assert.equal(fail.results[0].passed, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('workflow commands are visible in a preview and ineligible for local execution', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'prguard-workflow-'));
  try {
    writeRepoFile(
      dir,
      '.github/workflows/ci.yml',
      'jobs:\n  verify:\n    steps:\n      - if: false\n        run: node -e "process.exit(0)"\n',
    );
    const preview = await runCi(dir);
    assert.equal(preview.commands.length, 1);
    assert.equal(preview.results.length, 0);

    const execution = await runCi(dir, { dryRun: false });
    assert.equal(execution.status, 'not_run');
    assert.equal(execution.ok, false);
    assert.equal(execution.exitCode, 1);
    assert.equal(execution.results.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
