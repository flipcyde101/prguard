# prguard

Zero-dependency Node.js CLI for pre-PR hygiene checks and local CI verification.

## Requirements

- Node.js >= 24
- `git` on `PATH`

## Install

```sh
npm install -g @drod915/prguard
```

Run without a global install:

```sh
npx --yes @drod915/prguard --help
```

## Usage

### `prguard check [repoDir] [options]`

Inspects `base...HEAD` plus staged and unstaged changes for common PR hygiene issues:

1. **CRLF drift**: Introduced `\r\n` in added/modified lines where the base file or repo uses LF.
2. **Machine-local path leaks**: Hardcoded `D:\Codex`, `C:\Users\`, `/Users/`, or `/home/` in added lines.
3. **Unintended lockfile churn**: `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `Cargo.lock`, or `bun.lock` modified without a corresponding manifest change (`package.json` or `Cargo.toml`).
4. **Leftover scratch/debug artifacts**: `.tmp` / `.bak` files or `console.log(` in added lines (reported as warnings).
5. **Diff scope summary**: Files changed, insertions, and deletions.

Options:
- `--base <ref>`: Base git ref to diff against (auto-detects `upstream/main`, `origin/main`, `main`, or `master` if omitted).
- `--allow-lockfile`: Allow lockfile changes without a manifest change.
- `--json`: Output structured JSON.

Exit codes:
- `0`: Clean pass (warnings do not fail).
- `1`: Usage or git error.
- `2`: Hard failure (CRLF drift, path leak, or unintended lockfile churn).

### `prguard run-ci [repoDir] [options]`

Discovers and runs local verification commands from `package.json` (`typecheck`, `lint`, `test`, `build`), `pyproject.toml`, `Cargo.toml`, `go.mod`, and `.github/workflows/*.yml`.

Options:
- `--dry-run`: Print discovered commands without executing them.
- `--json`: Output structured JSON.

### General

- `prguard --help`, `-h`: Show help.
- `prguard --version`, `-v`: Show version.

## Development

```sh
node --test
```
