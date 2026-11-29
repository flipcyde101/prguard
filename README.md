# prguard

**A pre-push check for pull requests you send to other people's projects.** It reads the exact diff a maintainer will see and blocks the small mistakes that get outside PRs closed.

Zero-dependency Node.js CLI. Read-only: it inspects your diff and never changes files.

## The problem

When you open a pull request on someone else's project, the first impression is the diff. A path from your own machine in a test, a lockfile rewritten by a different npm version, Windows line endings across a whole file, a stray `console.log`: none of these are bugs, but each one tells a maintainer the change was not checked, and it costs them a review round to say so. AI coding agents make these slips often and do not notice them.

prguard compares your branch with its merge base and fails before you push if it finds one of them.

## 30-second quick start

Needs Node.js 24 or newer and `git`.

```sh
git clone https://github.com/flipcyde101/prguard
cd your-project            # the checkout with the branch you are about to push
node ../prguard/bin/prguard.js check . --base main
```

Real output from v0.1.0 (Windows 11, Node 24.19) on a throwaway demo repository whose feature branch added a debug line, a home-directory path, and a lockfile edit with no manifest change:

```text
prguard check (base: main, merge-base: 505af1a)
Scope: 2 file(s) changed, +3 -2

FAIL [path-leak]:
  - app.js:3 [/home/] return require("/home/alice/project/config.json");

FAIL [lockfile-churn]:
  - package-lock.json modified without package.json (use --allow-lockfile to override)

WARN:
  - [console-log] console.log( found at app.js:2

FAIL: Blocking PR hygiene issues detected.
```

The exit code was 2, so the same command works as a pre-push hook or CI step. The demo repository was made for this example; the check and its output are real.

To see which local verification commands a project defines, without running anything:

```text
$ node ../prguard/bin/prguard.js run-ci .
prguard run-ci --dry-run (1 command(s) discovered):
  - [package.json] npm test
```

## Requirements

- Node.js >= 24
- `git` on `PATH`

## Install

prguard is not on npm yet. Install it from GitHub:

| How | Command |
|---|---|
| Run from a clone | `git clone https://github.com/flipcyde101/prguard && node prguard/bin/prguard.js --help` |
| Install the `prguard` command globally from GitHub | `npm install -g github:flipcyde101/prguard` |

There is nothing to build and there are no dependencies to download.

## Usage

### `prguard check [repoDir] [options]`

Inspects the tracked working tree against its merge base for common PR hygiene issues. Run it from a clean checkout to check exactly what a push will send. Stage new files before checking an in-progress checkout.

1. **CRLF drift**: Introduced `\r\n` in added/modified lines where the base file or repo uses LF.
2. **Machine-local path leaks**: Hardcoded `C:\Users\`, `/Users/`, or `/home/` in added lines, plus any patterns you add (see below).
3. **Unintended lockfile churn**: `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `Cargo.lock`, or `bun.lock` modified without a corresponding manifest change (`package.json` or `Cargo.toml`).
4. **Leftover scratch/debug artifacts**: `.tmp` / `.bak` files or `console.log(` in added lines (reported as warnings).
5. **Diff scope summary**: Files changed, insertions, and deletions.

Options:
- `--base <ref>`: Base git ref to diff against (auto-detects `upstream/main`, `origin/main`, `main`, or `master` if omitted).
- `--allow-lockfile`: Allow lockfile changes without a manifest change.
- `--leak-pattern <regex>`: Also treat added lines matching this case-insensitive regular expression as a path leak. Repeatable. Use it for your own machine's folders, for example `--leak-pattern 'D:(\\{1,2}|/)Work\b'` to catch `D:\Work`, `D:\\Work` and `D:/Work`.
- `--allow-leak <regex>`: Do not report a path leak on added lines matching this expression, for example documentation that quotes an example path. Repeatable.
- `PRGUARD_LEAK_PATTERNS`: A JSON array of extra leak patterns, applied to every run. Combined with `--leak-pattern`.
- `--json`: Output structured JSON.

Exit codes:
- `0`: Clean pass (warnings do not fail).
- `1`: Usage or git error.
- `2`: Hard failure (CRLF drift, path leak, or unintended lockfile churn).

### `prguard run-ci [repoDir] [options]`

Previews local verification commands from `package.json` (`typecheck`, `lint`, `test`, `build`), `pyproject.toml`, `Cargo.toml`, `go.mod`, and `.github/workflows/*.yml`. Workflow commands are informational because local execution cannot reproduce CI conditions and runner settings.

Options:
- `--dry-run`: Print discovered commands (default).
- `--execute`: Run manifest checks from a trusted checkout after reviewing the plan. Scripts can execute code with your current account's access. Exit code 1 with status `not_run` means no manifest checks were found.
- `--json`: Output structured JSON.

### General

- `prguard --help`, `-h`: Show help.
- `prguard --version`, `-v`: Show version.

## Development

```sh
node --test
```

## Changelog

See [CHANGELOG.md](./CHANGELOG.md).

## License

[MIT](./LICENSE)
