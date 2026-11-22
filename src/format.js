/**
 * Format `prguard check` result for human-readable terminal output.
 * @param {Awaited<ReturnType<import('./check.js').runCheck>>} result
 * @returns {string}
 */
export function formatCheckResult(result) {
  const lines = [];
  const { scope, failures, warnings, baseRef, mergeBase } = result;

  lines.push(`prguard check (base: ${baseRef}, merge-base: ${mergeBase.slice(0, 7)})`);
  lines.push(
    `Scope: ${scope.filesChanged} file(s) changed, +${scope.insertions} -${scope.deletions}`,
  );

  if (failures.crlfDrift.length > 0) {
    lines.push('');
    lines.push('FAIL [crlf-drift]:');
    for (const item of failures.crlfDrift) {
      lines.push(
        `  - ${item.file}:${item.firstLine} (${item.count} added line(s) with CRLF in LF file/repo)`,
      );
    }
  }

  if (failures.pathLeaks.length > 0) {
    lines.push('');
    lines.push('FAIL [path-leak]:');
    for (const item of failures.pathLeaks) {
      lines.push(`  - ${item.file}:${item.line} [${item.pattern}] ${item.snippet}`);
    }
  }

  if (failures.lockfileChurn.length > 0) {
    lines.push('');
    lines.push('FAIL [lockfile-churn]:');
    for (const item of failures.lockfileChurn) {
      lines.push(
        `  - ${item.file} modified without ${item.expectedManifests.join(' or ')} (use --allow-lockfile to override)`,
      );
    }
  }

  if (warnings.length > 0) {
    lines.push('');
    lines.push('WARN:');
    for (const w of warnings) {
      lines.push(`  - [${w.kind}] ${w.message}`);
    }
  }

  lines.push('');
  lines.push(result.ok ? 'PASS: No blocking PR hygiene issues found.' : 'FAIL: Blocking PR hygiene issues detected.');
  return lines.join('\n');
}

/**
 * Format `prguard run-ci` result for human-readable terminal output.
 * @param {Awaited<ReturnType<import('./run-ci.js').runCi>>} result
 * @returns {string}
 */
export function formatRunCiResult(result) {
  const lines = [];

  if (result.status === 'not_run') {
    return `prguard run-ci: No executable manifest checks found in ${result.repoDir}`;
  }

  if (result.commands.length === 0) {
    lines.push(`prguard run-ci: No CI commands discovered in ${result.repoDir}`);
    return lines.join('\n');
  }

  if (result.dryRun) {
    lines.push(`prguard run-ci --dry-run (${result.commands.length} command(s) discovered):`);
    for (const cmd of result.commands) {
      lines.push(`  - [${cmd.source}] ${cmd.command}`);
    }
    return lines.join('\n');
  }

  const manifestCount = result.commands.filter(({ source }) => !source.startsWith('.github/workflows/')).length;
  const workflowCount = result.commands.length - manifestCount;
  lines.push(`prguard run-ci (${result.results.length}/${manifestCount} local manifest checks executed):`);
  if (workflowCount > 0) lines.push(`  ${workflowCount} workflow command(s) shown only in previews.`);
  for (const r of result.results) {
    const status = r.passed ? 'PASS' : `FAIL (exit ${r.exitCode})`;
    lines.push(`  - [${status}] ${r.command} (${r.durationMs}ms, from ${r.source})`);
    if (!r.passed) {
      const output = [r.stdout, r.stderr].filter(Boolean).join('\n').trim();
      if (output) {
        lines.push(
          output
            .split(/\r?\n/)
            .slice(0, 20)
            .map((l) => `      ${l}`)
            .join('\n'),
        );
      }
    }
  }

  lines.push('');
  lines.push(result.ok ? 'PASS: Local manifest checks passed.' : 'FAIL: Local manifest check failed.');
  return lines.join('\n');
}
