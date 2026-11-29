import assert from 'node:assert/strict';
import test from 'node:test';
import { parseDiffAddedLines, runCheck } from '../src/check.js';
import { createTempGitRepo, gitSync, writeRepoFile } from './helpers.js';

test('parseDiffAddedLines detects CRLF and tracks line numbers', () => {
  const rawDiff = Buffer.from(
    'diff --git a/a.js b/a.js\n' +
      'index 111..222 100644\n' +
      '--- a/a.js\n' +
      '+++ b/a.js\n' +
      '@@ -1,0 +2,2 @@\n' +
      '+const x = 1;\n' +
      '+const y = 2;\r\n',
    'utf8',
  );

  const parsed = parseDiffAddedLines(rawDiff);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].file, 'a.js');
  assert.equal(parsed[0].addedLines.length, 2);
  assert.deepEqual(parsed[0].addedLines[0], {
    line: 2,
    text: 'const x = 1;',
    hasCrlf: false,
  });
  assert.deepEqual(parsed[0].addedLines[1], {
    line: 3,
    text: 'const y = 2;',
    hasCrlf: true,
  });
});

test('parseDiffAddedLines retains additions that look like file headers', () => {
  const diff = Buffer.from(
    'diff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n' +
      '@@ -0,0 +1,2 @@\n+++ Example\n+Next line\n',
  );
  assert.deepEqual(parseDiffAddedLines(diff), [{
    file: 'README.md',
    addedLines: [
      { line: 1, text: '++ Example', hasCrlf: false },
      { line: 2, text: 'Next line', hasCrlf: false },
    ],
  }]);
});

test('runCheck passes on a clean PR branch with accurate scope summary', async () => {
  const repo = createTempGitRepo('main');
  try {
    writeRepoFile(repo.dir, 'src/app.js', 'export const a = 1;\n');
    gitSync(repo.dir, ['add', '.']);
    gitSync(repo.dir, ['commit', '-m', 'Add app.js']);

    gitSync(repo.dir, ['checkout', '-b', 'feat/clean']);
    writeRepoFile(repo.dir, 'src/app.js', 'export const a = 1;\nexport const b = 2;\n');
    writeRepoFile(repo.dir, 'src/util.js', 'export function ok() {\n  return true;\n}\n');
    gitSync(repo.dir, ['add', '.']);
    gitSync(repo.dir, ['commit', '-m', 'Clean changes']);

    const result = await runCheck(repo.dir);
    assert.equal(result.ok, true);
    assert.equal(result.exitCode, 0);
    assert.equal(result.baseRef, 'main');
    assert.equal(result.scope.filesChanged, 2);
    assert.equal(result.scope.insertions, 4);
    assert.equal(result.scope.deletions, 0);
    assert.equal(result.failures.crlfDrift.length, 0);
    assert.equal(result.failures.pathLeaks.length, 0);
    assert.equal(result.failures.lockfileChurn.length, 0);
    assert.equal(result.warnings.length, 0);
  } finally {
    repo.cleanup();
  }
});

test('runCheck detects CRLF drift when base file is LF', async () => {
  const repo = createTempGitRepo('main');
  try {
    writeRepoFile(repo.dir, 'index.js', 'line1\nline2\n');
    gitSync(repo.dir, ['add', '.']);
    gitSync(repo.dir, ['commit', '-m', 'Add LF file']);

    gitSync(repo.dir, ['checkout', '-b', 'feat/crlf']);
    writeRepoFile(repo.dir, 'index.js', 'line1\nline2\r\nline3\r\n');
    gitSync(repo.dir, ['add', '.']);
    gitSync(repo.dir, ['commit', '-m', 'Introduce CRLF']);

    const result = await runCheck(repo.dir);
    assert.equal(result.ok, false);
    assert.equal(result.exitCode, 2);
    assert.equal(result.failures.crlfDrift.length, 1);
    assert.equal(result.failures.crlfDrift[0].file, 'index.js');
    assert.equal(result.failures.crlfDrift[0].count, 2);
  } finally {
    repo.cleanup();
  }
});

test('runCheck does not flag CRLF when base file already used CRLF', async () => {
  const repo = createTempGitRepo('main');
  try {
    writeRepoFile(repo.dir, 'win.txt', 'a\r\nb\r\n');
    gitSync(repo.dir, ['add', '.']);
    gitSync(repo.dir, ['commit', '-m', 'Add CRLF file']);

    gitSync(repo.dir, ['checkout', '-b', 'feat/crlf-existing']);
    writeRepoFile(repo.dir, 'win.txt', 'a\r\nb\r\nc\r\n');

    const result = await runCheck(repo.dir);
    assert.equal(result.ok, true);
    assert.equal(result.exitCode, 0);
    assert.equal(result.failures.crlfDrift.length, 0);
  } finally {
    repo.cleanup();
  }
});

test('runCheck detects machine-local path leaks in committed and unstaged changes', async () => {
  const repo = createTempGitRepo('main');
  try {
    gitSync(repo.dir, ['checkout', '-b', 'feat/leak']);
    const codexLeak = ['D:', 'Codex', 'Projects', 'secret'].join('\\');
    const winUserLeak = ['C:', 'Users', 'alice', 'file.txt'].join('\\');
    const forwardSlashWindowsPath = ['D:', 'Codex', 'Projects', 'app'].join('/');
    const macUserLeak = ['/Users', 'alice', 'work'].join('/');
    const linuxHomeLeak = ['/home', 'bob', 'repo'].join('/');

    writeRepoFile(
      repo.dir,
      'config.js',
      `const a = "${codexLeak.replace(/\\/g, '\\\\')}";\n` +
        `const b = "${winUserLeak.replace(/\\/g, '\\\\')}";\n` +
        `const c = "${macUserLeak}";\n` +
        `const d = "${forwardSlashWindowsPath}";\n`,
    );
    gitSync(repo.dir, ['add', '.']);
    gitSync(repo.dir, ['commit', '-m', 'Commit leaks']);

    // Also add an unstaged leak
    writeRepoFile(repo.dir, 'README.md', `# Test Repo\nPath: ${linuxHomeLeak}\n`);

    const result = await runCheck(repo.dir, { leakPatterns: [String.raw`D:(?:\\{1,2}|/)Codex\b`] });
    assert.equal(result.ok, false);
    assert.equal(result.exitCode, 2);
    assert.equal(result.failures.pathLeaks.length, 5);

    // Without the custom pattern only the three built-in patterns match.
    const builtinOnly = await runCheck(repo.dir);
    assert.equal(builtinOnly.failures.pathLeaks.length, 3);
    assert.deepEqual(
      builtinOnly.failures.pathLeaks.map((leak) => leak.pattern).sort(),
      ['/Users/', '/home/', 'C:\\Users\\'].sort(),
    );

    // An allow pattern suppresses matching lines only.
    const allowed = await runCheck(repo.dir, { allowLeaks: ['/home/bob/'] });
    assert.equal(allowed.failures.pathLeaks.length, 2);
    assert.ok(allowed.failures.pathLeaks.every((leak) => leak.pattern !== '/home/'));
  } finally {
    repo.cleanup();
  }
});

test('runCheck detects unintended lockfile churn and respects --allow-lockfile and manifest updates', async () => {
  const repo = createTempGitRepo('main');
  try {
    writeRepoFile(repo.dir, 'package.json', '{"name":"demo","version":"1.0.0"}\n');
    writeRepoFile(repo.dir, 'package-lock.json', '{"name":"demo","lockfileVersion":3}\n');
    gitSync(repo.dir, ['add', '.']);
    gitSync(repo.dir, ['commit', '-m', 'Add manifest and lockfile']);

    gitSync(repo.dir, ['checkout', '-b', 'feat/lockchurn']);
    writeRepoFile(repo.dir, 'package-lock.json', '{"name":"demo","lockfileVersion":3,"x":1}\n');
    gitSync(repo.dir, ['add', '.']);
    gitSync(repo.dir, ['commit', '-m', 'Lockfile only']);

    const failed = await runCheck(repo.dir);
    assert.equal(failed.ok, false);
    assert.equal(failed.exitCode, 2);
    assert.equal(failed.failures.lockfileChurn.length, 1);
    assert.equal(failed.failures.lockfileChurn[0].file, 'package-lock.json');

    const allowed = await runCheck(repo.dir, { allowLockfile: true });
    assert.equal(allowed.ok, true);
    assert.equal(allowed.exitCode, 0);

    // Updating package.json resolves the churn error
    writeRepoFile(repo.dir, 'package.json', '{"name":"demo","version":"1.0.1"}\n');
    const withManifest = await runCheck(repo.dir);
    assert.equal(withManifest.ok, true);
    assert.equal(withManifest.exitCode, 0);
  } finally {
    repo.cleanup();
  }
});

test('runCheck emits warnings for scratch files and console.log without failing', async () => {
  const repo = createTempGitRepo('main');
  try {
    gitSync(repo.dir, ['checkout', '-b', 'feat/warnings']);
    writeRepoFile(repo.dir, 'src/debug.js', 'console.log("debug");\n');
    writeRepoFile(repo.dir, 'notes.tmp', 'scratch\n');
    writeRepoFile(repo.dir, 'old.bak', 'backup\n');
    gitSync(repo.dir, ['add', 'src/debug.js', 'old.bak']);
    gitSync(repo.dir, ['commit', '-m', 'Add debug and bak']);

    const result = await runCheck(repo.dir);
    assert.equal(result.ok, true);
    assert.equal(result.exitCode, 0);
    assert.equal(result.warnings.length, 3);
  } finally {
    repo.cleanup();
  }
});

test('runCheck supports auto-detecting master and explicit --base', async () => {
  const repo = createTempGitRepo('master');
  try {
    gitSync(repo.dir, ['checkout', '-b', 'topic']);
    writeRepoFile(repo.dir, 'a.txt', 'hello\n');
    gitSync(repo.dir, ['add', '.']);
    gitSync(repo.dir, ['commit', '-m', 'Topic commit']);

    const autoResult = await runCheck(repo.dir);
    assert.equal(autoResult.baseRef, 'master');
    assert.equal(autoResult.exitCode, 0);

    const explicitResult = await runCheck(repo.dir, { base: 'master' });
    assert.equal(explicitResult.baseRef, 'master');
    assert.equal(explicitResult.exitCode, 0);
  } finally {
    repo.cleanup();
  }
});
