# Launch post draft (not sent)

Status: DRAFT. Nothing here has been posted. Posting needs the owner's approval.
Do not post until prguard has a tagged release and a working one-line install.

## Channel 1: r/opensource or dev.to (primary; this is a small utility, so a Show HN is optional)

**Title:** prguard: a pre-push check that catches the small things that get outside PRs closed

**Body:**

I send a lot of pull requests to projects I do not maintain, often with a coding agent doing the typing. The code is usually fine. What gets a PR a cold reception is the noise around it: a path from my machine left in a test, a lockfile rewritten for no reason, a whole file flipped to CRLF, a forgotten `console.log`.

prguard checks for exactly those before I push. It diffs the branch against its merge base (the same diff the maintainer will see) and fails on:

- line-ending drift in changed lines,
- machine-local paths such as `/home/...`, `/Users/...` or `C:\Users\...`,
- lockfile changes with no matching manifest change,

and warns on scratch files and debug logging. A second command, `prguard run-ci`, lists the checks a project defines (npm scripts, pyproject, Cargo, Go, GitHub workflows) so you know what to run locally; it only runs them if you pass `--execute`.

It is read-only, has no dependencies beyond Node 24 and git, and exits non-zero on failure so it drops into a pre-push hook.

Limits: these are simple text rules on the diff, not a linter, and it will not catch logic problems. It is a courtesy check for maintainers' time.

Repo: https://github.com/flipcyde101/prguard (MIT)

## Channel 2: LinkedIn (portfolio angle)

Respecting a maintainer's time starts before the pull request is opened. prguard is the pre-push check I run on every outside contribution, human or AI written. Open source, MIT: https://github.com/flipcyde101/prguard

## Before posting

- Tag a release and decide on npm publishing so install is one line.
- Consider making the path-leak patterns configurable; one built-in pattern is specific to the author's machine.
