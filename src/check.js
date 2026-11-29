import { posix } from 'node:path';
import {
  ensureGitRepo,
  getDiffBuffer,
  getFileBufferAtRef,
  getMergeBase,
  getNameStatus,
  getNumstat,
  getUntrackedFiles,
  resolveBaseRef,
} from './git.js';
import { PrguardError } from './errors.js';

const LOCKFILE_MANIFESTS = {
  'package-lock.json': ['package.json'],
  'pnpm-lock.yaml': ['package.json', 'pnpm-workspace.yaml'],
  'yarn.lock': ['package.json'],
  'bun.lock': ['package.json'],
  'Cargo.lock': ['Cargo.toml'],
};

export const BUILTIN_PATH_LEAK_PATTERNS = [
  { label: 'C:\\Users\\', regex: /C:(?:\\{1,2}|\/)Users(?:\\{1,2}|\/)/i },
  { label: '/Users/', regex: /\/Users\// },
  { label: '/home/', regex: /\/home\// },
];

const MAX_CUSTOM_PATTERNS = 32;
const MAX_PATTERN_LENGTH = 200;

function compileUserRegex(source, kind) {
  if (typeof source !== 'string' || source.length === 0 || source.length > MAX_PATTERN_LENGTH) {
    throw new PrguardError(`Each ${kind} must be a non-empty regular expression of at most ${MAX_PATTERN_LENGTH} characters.`, 1);
  }
  try {
    return new RegExp(source, 'i');
  } catch (err) {
    throw new PrguardError(`Invalid ${kind} ${JSON.stringify(source)}: ${err.message}`, 1);
  }
}

/**
 * Read extra leak patterns from PRGUARD_LEAK_PATTERNS (a JSON array of regular expression strings).
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string[]}
 */
export function leakPatternsFromEnv(env = process.env) {
  const raw = env.PRGUARD_LEAK_PATTERNS;
  if (raw === undefined || raw.trim() === '') return [];
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new PrguardError('PRGUARD_LEAK_PATTERNS must be a JSON array of regular expression strings.', 1);
  }
  if (!Array.isArray(parsed) || !parsed.every((p) => typeof p === 'string')) {
    throw new PrguardError('PRGUARD_LEAK_PATTERNS must be a JSON array of regular expression strings.', 1);
  }
  return parsed;
}

/**
 * Build the path-leak matcher list: built-in patterns plus caller-supplied ones.
 * Added lines that match any allow pattern are not reported as leaks.
 * @param {{ leakPatterns?: string[], allowLeaks?: string[] }} [options]
 */
export function buildLeakRules({ leakPatterns = [], allowLeaks = [] } = {}) {
  if (leakPatterns.length + allowLeaks.length > MAX_CUSTOM_PATTERNS) {
    throw new PrguardError(`Use at most ${MAX_CUSTOM_PATTERNS} custom leak and allow patterns in total.`, 1);
  }
  return {
    patterns: [
      ...BUILTIN_PATH_LEAK_PATTERNS,
      ...leakPatterns.map((source) => ({ label: source, regex: compileUserRegex(source, 'leak pattern') })),
    ],
    allows: allowLeaks.map((source) => compileUserRegex(source, 'allow pattern')),
  };
}

const SCRATCH_EXT_REGEX = /\.(tmp|bak)$/i;

/**
 * Parse raw git diff buffer into per-file added lines with CRLF metadata.
 * @param {Buffer} diffBuffer
 * @returns {Array<{ file: string, addedLines: Array<{ line: number, text: string, hasCrlf: boolean }> }>}
 */
export function parseDiffAddedLines(diffBuffer) {
  /** @type {Array<{ file: string, addedLines: Array<{ line: number, text: string, hasCrlf: boolean }> }>} */
  const files = [];
  let currentFile = null;
  let inHunk = false;
  let newLineNum = 0;

  let start = 0;
  while (start < diffBuffer.length) {
    let end = diffBuffer.indexOf(0x0a, start);
    if (end === -1) {
      end = diffBuffer.length;
    }
    const lineBuf = diffBuffer.subarray(start, end);
    start = end + 1;

    const rawHasCr = lineBuf.length > 0 && lineBuf[lineBuf.length - 1] === 0x0d;
    const cleanBuf = rawHasCr ? lineBuf.subarray(0, lineBuf.length - 1) : lineBuf;
    const lineStr = cleanBuf.toString('utf8');

    if (lineStr.startsWith('diff --git ')) {
      inHunk = false;
      currentFile = null;
      continue;
    }

    if (!inHunk && lineStr.startsWith('+++ ')) {
      const target = lineStr.slice(4).trim();
      if (target === '/dev/null') {
        currentFile = null;
      } else {
        const filePath = target.startsWith('b/') ? target.slice(2) : target;
        currentFile = { file: filePath, addedLines: [] };
        files.push(currentFile);
      }
      inHunk = false;
      continue;
    }

    if (!inHunk && lineStr.startsWith('--- ')) {
      continue;
    }

    if (lineStr.startsWith('@@ ')) {
      const match = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(lineStr);
      if (match) {
        newLineNum = Number.parseInt(match[1], 10);
        inHunk = true;
      } else {
        inHunk = false;
      }
      continue;
    }

    if (!inHunk || !currentFile) {
      continue;
    }

    if (lineStr.startsWith('+')) {
      currentFile.addedLines.push({
        line: newLineNum,
        text: lineStr.slice(1),
        hasCrlf: rawHasCr,
      });
      newLineNum += 1;
    } else if (lineStr.startsWith(' ')) {
      newLineNum += 1;
    }
  }

  return files;
}

/**
 * Determine whether a file's base version used LF (or repo defaults to LF for new files).
 * @param {string} repoDir
 * @param {string} mergeBase
 * @param {string} filePath
 * @returns {Promise<boolean>}
 */
async function baseUsesLf(repoDir, mergeBase, filePath) {
  const baseBuf = await getFileBufferAtRef(repoDir, mergeBase, filePath);
  if (baseBuf === null) {
    // New file: assume LF unless it is a Windows batch script.
    return !/\.(bat|cmd)$/i.test(filePath);
  }
  const hasCrlf = baseBuf.includes(Buffer.from('\r\n'));
  return !hasCrlf;
}

/**
 * Run all PR hygiene checks on a git repository.
 * @param {string} repoDir
 * @param {{ base?: string, allowLockfile?: boolean }} [options]
 */
export async function runCheck(repoDir, options = {}) {
  const { base: explicitBase, allowLockfile = false } = options;
  const leakRules = buildLeakRules(options);
  const rootDir = await ensureGitRepo(repoDir);
  const baseRef = await resolveBaseRef(rootDir, explicitBase);
  const mergeBase = await getMergeBase(rootDir, baseRef);

  const [diffBuffer, nameStatus, scope, untracked] = await Promise.all([
    getDiffBuffer(rootDir, mergeBase),
    getNameStatus(rootDir, mergeBase),
    getNumstat(rootDir, mergeBase),
    getUntrackedFiles(rootDir),
  ]);

  const parsedFiles = parseDiffAddedLines(diffBuffer);

  /** @type {Array<{ file: string, count: number, firstLine: number }>} */
  const crlfDrift = [];
  /** @type {Array<{ file: string, line: number, pattern: string, snippet: string }>} */
  const pathLeaks = [];
  /** @type {Array<{ file: string, expectedManifests: string[] }>} */
  const lockfileChurn = [];
  /** @type {Array<{ kind: 'scratch-file' | 'console-log', file: string, line?: number, message: string }>} */
  const warnings = [];

  for (const entry of parsedFiles) {
    const crlfLines = entry.addedLines.filter((l) => l.hasCrlf);
    if (crlfLines.length > 0 && (await baseUsesLf(rootDir, mergeBase, entry.file))) {
      crlfDrift.push({
        file: entry.file,
        count: crlfLines.length,
        firstLine: crlfLines[0].line,
      });
    }

    for (const added of entry.addedLines) {
      const allowed = leakRules.allows.some((allow) => allow.test(added.text));
      for (const { label, regex } of leakRules.patterns) {
        if (!allowed && regex.test(added.text)) {
          pathLeaks.push({
            file: entry.file,
            line: added.line,
            pattern: label,
            snippet: added.text.trim().slice(0, 120),
          });
          break;
        }
      }

      if (added.text.includes('console.log(')) {
        warnings.push({
          kind: 'console-log',
          file: entry.file,
          line: added.line,
          message: `console.log( found at ${entry.file}:${added.line}`,
        });
      }
    }
  }

  const changedPaths = new Set(nameStatus.map((item) => item.path));
  for (const item of nameStatus) {
    if (item.status === 'D') {
      continue;
    }

    const baseName = posix.basename(item.path);
    if (SCRATCH_EXT_REGEX.test(baseName)) {
      warnings.push({
        kind: 'scratch-file',
        file: item.path,
        message: `Scratch/backup file in diff: ${item.path}`,
      });
    }

    const expectedManifests = LOCKFILE_MANIFESTS[baseName];
    if (expectedManifests && !allowLockfile) {
      const dir = posix.dirname(item.path);
      const hasManifestChange = expectedManifests.some((manifest) => {
        const sameDirManifest = dir === '.' ? manifest : `${dir}/${manifest}`;
        return changedPaths.has(sameDirManifest) || changedPaths.has(manifest);
      });
      if (!hasManifestChange) {
        lockfileChurn.push({
          file: item.path,
          expectedManifests,
        });
      }
    }
  }

  for (const untrackedPath of untracked) {
    const baseName = posix.basename(untrackedPath);
    if (SCRATCH_EXT_REGEX.test(baseName)) {
      warnings.push({
        kind: 'scratch-file',
        file: untrackedPath,
        message: `Untracked scratch/backup file: ${untrackedPath}`,
      });
    }
  }

  const hasFailures =
    crlfDrift.length > 0 || pathLeaks.length > 0 || lockfileChurn.length > 0;

  return {
    ok: !hasFailures,
    exitCode: hasFailures ? 2 : 0,
    repoDir: rootDir,
    baseRef,
    mergeBase,
    scope,
    failures: {
      crlfDrift,
      pathLeaks,
      lockfileChurn,
    },
    warnings,
  };
}
