import { execFile } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { PrguardError } from './errors.js';

const execFileAsync = promisify(execFile);
const MAX_BUFFER = 50 * 1024 * 1024;
const DEFAULT_BASE_REFS = ['upstream/main', 'origin/main', 'main', 'master'];

/**
 * Execute a git command in the given directory.
 * @param {string} repoDir
 * @param {string[]} args
 * @param {{ encoding?: 'utf8' | 'buffer', allowFailure?: boolean }} [options]
 * @returns {Promise<{ stdout: string | Buffer, stderr: string | Buffer, code: number }>}
 */
export async function execGit(repoDir, args, options = {}) {
  const { encoding = 'utf8', allowFailure = false } = options;
  try {
    const result = await execFileAsync('git', args, {
      cwd: repoDir,
      encoding,
      maxBuffer: MAX_BUFFER,
      windowsHide: true,
    });
    return { stdout: result.stdout, stderr: result.stderr, code: 0 };
  } catch (err) {
    if (err.code === 'ENOENT') {
      throw new PrguardError('git executable not found on PATH.', 1);
    }
    if (allowFailure) {
      return {
        stdout: err.stdout ?? (encoding === 'buffer' ? Buffer.alloc(0) : ''),
        stderr: err.stderr ?? (encoding === 'buffer' ? Buffer.alloc(0) : ''),
        code: typeof err.code === 'number' ? err.code : 1,
      };
    }
    const stderrText = Buffer.isBuffer(err.stderr)
      ? err.stderr.toString('utf8')
      : String(err.stderr || err.message || 'git command failed');
    throw new PrguardError(`git ${args[0]} failed: ${stderrText.trim()}`, 1);
  }
}

/**
 * Verify that repoDir is a valid directory inside a git repository.
 * @param {string} repoDir
 * @returns {Promise<string>} Resolved repository root directory
 */
export async function ensureGitRepo(repoDir) {
  const absDir = resolve(repoDir);
  if (!existsSync(absDir) || !statSync(absDir).isDirectory()) {
    throw new PrguardError(`Directory does not exist: ${absDir}`, 1);
  }
  const res = await execGit(absDir, ['rev-parse', '--show-toplevel'], { allowFailure: true });
  if (res.code !== 0) {
    throw new PrguardError(`Not a git repository: ${absDir}`, 1);
  }
  return resolve(String(res.stdout).trim());
}

/**
 * Resolve the base ref to diff against.
 * @param {string} repoDir
 * @param {string | undefined} explicitBase
 * @returns {Promise<string>}
 */
export async function resolveBaseRef(repoDir, explicitBase) {
  if (explicitBase) {
    const res = await execGit(
      repoDir,
      ['rev-parse', '--verify', '--quiet', `${explicitBase}^{commit}`],
      { allowFailure: true },
    );
    if (res.code !== 0) {
      throw new PrguardError(`Base ref not found: ${explicitBase}`, 1);
    }
    return explicitBase;
  }

  for (const candidate of DEFAULT_BASE_REFS) {
    const res = await execGit(
      repoDir,
      ['rev-parse', '--verify', '--quiet', `${candidate}^{commit}`],
      { allowFailure: true },
    );
    if (res.code === 0) {
      return candidate;
    }
  }

  throw new PrguardError(
    `Could not auto-detect base branch (tried ${DEFAULT_BASE_REFS.join(', ')}). Pass --base <ref>.`,
    1,
  );
}

/**
 * Compute merge-base between baseRef and HEAD (falling back to baseRef commit).
 * @param {string} repoDir
 * @param {string} baseRef
 * @returns {Promise<string>}
 */
export async function getMergeBase(repoDir, baseRef) {
  const headCheck = await execGit(
    repoDir,
    ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'],
    { allowFailure: true },
  );
  if (headCheck.code === 0) {
    const mb = await execGit(repoDir, ['merge-base', baseRef, 'HEAD'], { allowFailure: true });
    if (mb.code === 0) {
      return String(mb.stdout).trim();
    }
  }
  const baseCommit = await execGit(repoDir, ['rev-parse', '--verify', `${baseRef}^{commit}`]);
  return String(baseCommit.stdout).trim();
}

/**
 * Get raw unified diff buffer from mergeBase to the working tree.
 * @param {string} repoDir
 * @param {string} mergeBase
 * @returns {Promise<Buffer>}
 */
export async function getDiffBuffer(repoDir, mergeBase) {
  const res = await execGit(
    repoDir,
    [
      '-c', 'core.quotepath=false', 'diff', '--no-ext-diff', '--no-textconv',
      '--src-prefix=a/', '--dst-prefix=b/', '--no-color', '-U0', mergeBase,
    ],
    { encoding: 'buffer' },
  );
  return /** @type {Buffer} */ (res.stdout);
}

/**
 * Get changed file statuses from mergeBase to working tree.
 * @param {string} repoDir
 * @param {string} mergeBase
 * @returns {Promise<Array<{ status: string, path: string, oldPath?: string }>>}
 */
export async function getNameStatus(repoDir, mergeBase) {
  const res = await execGit(repoDir, [
    '-c',
    'core.quotepath=false',
    'diff',
    '--no-ext-diff',
    '--no-textconv',
    '--name-status',
    mergeBase,
  ]);
  const lines = String(res.stdout)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  return lines.map((line) => {
    const parts = line.split('\t');
    const status = parts[0];
    if (status.startsWith('R') || status.startsWith('C')) {
      return { status, oldPath: parts[1], path: parts[2] };
    }
    return { status, path: parts[1] };
  });
}

/**
 * Get diff scope summary (filesChanged, insertions, deletions).
 * @param {string} repoDir
 * @param {string} mergeBase
 * @returns {Promise<{ filesChanged: number, insertions: number, deletions: number }>}
 */
export async function getNumstat(repoDir, mergeBase) {
  const res = await execGit(repoDir, [
    '-c',
    'core.quotepath=false',
    'diff',
    '--no-ext-diff',
    '--no-textconv',
    '--numstat',
    mergeBase,
  ]);
  const lines = String(res.stdout)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  let filesChanged = 0;
  let insertions = 0;
  let deletions = 0;

  for (const line of lines) {
    const [insStr, delStr] = line.split('\t');
    filesChanged += 1;
    if (insStr !== '-') {
      insertions += Number.parseInt(insStr, 10) || 0;
    }
    if (delStr !== '-') {
      deletions += Number.parseInt(delStr, 10) || 0;
    }
  }

  return { filesChanged, insertions, deletions };
}

/**
 * List untracked, non-ignored files in the repository.
 * @param {string} repoDir
 * @returns {Promise<string[]>}
 */
export async function getUntrackedFiles(repoDir) {
  const res = await execGit(repoDir, [
    '-c',
    'core.quotepath=false',
    'ls-files',
    '--others',
    '--exclude-standard',
  ]);
  return String(res.stdout)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
}

/**
 * Read a file's raw contents at a given git ref, or null if absent.
 * @param {string} repoDir
 * @param {string} ref
 * @param {string} filePath
 * @returns {Promise<Buffer | null>}
 */
export async function getFileBufferAtRef(repoDir, ref, filePath) {
  const spec = `${ref}:${filePath}`;
  const exists = await execGit(repoDir, ['cat-file', '-e', spec], { allowFailure: true });
  if (exists.code !== 0) {
    return null;
  }
  const content = await execGit(repoDir, ['cat-file', '-p', spec], {
    encoding: 'buffer',
    allowFailure: true,
  });
  if (content.code !== 0) {
    return null;
  }
  return /** @type {Buffer} */ (content.stdout);
}
