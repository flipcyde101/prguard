#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { PrguardError } from '../src/errors.js';
import { leakPatternsFromEnv, runCheck } from '../src/check.js';
import { runCi } from '../src/run-ci.js';
import { formatCheckResult, formatRunCiResult } from '../src/format.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8'));

const HELP_TEXT = `prguard v${pkg.version} - Pre-PR hygiene checker and local CI runner

Usage:
  prguard check [repoDir] [options]    Inspect diff for PR hygiene issues
  prguard run-ci [repoDir] [options]   Preview local CI commands
  prguard --help, -h                   Show this help message
  prguard --version, -v                Show version

Options for check:
  --base <ref>         Base ref to diff against (default: upstream/main, origin/main, main, master)
  --allow-lockfile     Allow lockfile changes without a manifest change
  --leak-pattern <re>  Extra path-leak regular expression (repeatable; case-insensitive)
  --allow-leak <re>    Skip path-leak checks on added lines matching this expression (repeatable)
  --json               Output structured JSON

  PRGUARD_LEAK_PATTERNS, if set, is a JSON array of extra leak patterns, for example
  ["D:[\\\\/]Work\\\\b"]. Built-in patterns: C:\\Users\\, /Users/, /home/.

Options for run-ci:
  --dry-run            Print discovered commands (default)
  --execute            Run manifest checks in a trusted checkout
  --json               Output structured JSON

Exit codes:
  0  Clean pass
  1  Usage, configuration, or execution error
  2  Hard hygiene failure (CRLF drift, path leak, or unintended lockfile churn)`;

async function main() {
  let parsed;
  try {
    parsed = parseArgs({
      args: process.argv.slice(2),
      allowPositionals: true,
      strict: true,
      options: {
        help: { type: 'boolean', short: 'h', default: false },
        version: { type: 'boolean', short: 'v', default: false },
        base: { type: 'string' },
        'allow-lockfile': { type: 'boolean', default: false },
        'leak-pattern': { type: 'string', multiple: true, default: [] },
        'allow-leak': { type: 'string', multiple: true, default: [] },
        'dry-run': { type: 'boolean', default: false },
        execute: { type: 'boolean', default: false },
        json: { type: 'boolean', default: false },
      },
    });
  } catch (err) {
    process.stderr.write(`Error: ${err.message}\n\n${HELP_TEXT}\n`);
    process.exitCode = 1;
    return;
  }

  const { values, positionals } = parsed;

  if (values.version) {
    process.stdout.write(`${pkg.version}\n`);
    return;
  }

  if (values.help || positionals.length === 0) {
    process.stdout.write(`${HELP_TEXT}\n`);
    return;
  }

  const [command, repoDir = '.'] = positionals;

  if (positionals.length > 2) {
    process.stderr.write(`Error: Unexpected extra arguments: ${positionals.slice(2).join(' ')}\n`);
    process.exitCode = 1;
    return;
  }

  try {
    if (command === 'check') {
      const result = await runCheck(repoDir, {
        base: values.base,
        allowLockfile: values['allow-lockfile'],
        leakPatterns: [...leakPatternsFromEnv(), ...values['leak-pattern']],
        allowLeaks: values['allow-leak'],
      });
      if (values.json) {
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        process.stdout.write(`${formatCheckResult(result)}\n`);
      }
      process.exitCode = result.exitCode;
      return;
    }

    if (command === 'run-ci') {
      if (values['dry-run'] && values.execute) {
        throw new PrguardError('Use either --dry-run or --execute.', 1);
      }
      const result = await runCi(repoDir, {
        dryRun: !values.execute,
      });
      if (values.json) {
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        process.stdout.write(`${formatRunCiResult(result)}\n`);
      }
      process.exitCode = result.exitCode;
      return;
    }

    process.stderr.write(`Error: Unknown command "${command}". Run "prguard --help" for usage.\n`);
    process.exitCode = 1;
  } catch (err) {
    if (err instanceof PrguardError) {
      if (values.json) {
        process.stdout.write(
          `${JSON.stringify({ ok: false, exitCode: err.exitCode, error: err.message }, null, 2)}\n`,
        );
      } else {
        process.stderr.write(`Error: ${err.message}\n`);
      }
      process.exitCode = err.exitCode;
      return;
    }
    process.stderr.write(`Unexpected error: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  }
}

main();
