import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

/**
 * Run git synchronously inside dir.
 * @param {string} dir
 * @param {string[]} args
 */
export function gitSync(dir, args) {
  return execFileSync('git', args, {
    cwd: dir,
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

/**
 * Write a file with exact bytes/encoding, creating parent directories.
 * @param {string} root
 * @param {string} relPath
 * @param {string | Buffer} content
 */
export function writeRepoFile(root, relPath, content) {
  const fullPath = join(root, relPath);
  mkdirSync(dirname(fullPath), { recursive: true });
  writeFileSync(fullPath, content);
}

/**
 * Create a temporary git repo initialized on `main` with an initial commit.
 * @param {string} [defaultBranch='main']
 * @returns {{ dir: string, cleanup: () => void }}
 */
export function createTempGitRepo(defaultBranch = 'main') {
  const dir = mkdtempSync(join(tmpdir(), 'prguard-test-'));
  gitSync(dir, ['init', '-b', defaultBranch]);
  gitSync(dir, ['config', 'user.email', 'test@example.com']);
  gitSync(dir, ['config', 'user.name', 'Test User']);
  gitSync(dir, ['config', 'core.autocrlf', 'false']);

  writeRepoFile(dir, 'README.md', '# Test Repo\n');
  gitSync(dir, ['add', 'README.md']);
  gitSync(dir, ['commit', '-m', 'Initial commit']);

  return {
    dir,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}
