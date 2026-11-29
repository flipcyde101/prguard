# Changelog

All notable changes to prguard are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.0] - 2026-11-29

First public release.

### Added
- `prguard check`: inspects the diff against the merge base for CRLF drift, machine-local path leaks and lockfile changes without a manifest change (failures), and for leftover `.tmp` / `.bak` files and `console.log(` (warnings), with a diff scope summary.
- Base ref auto-detection (`upstream/main`, `origin/main`, `main`, `master`) and `--base` to override.
- `prguard run-ci`: previews the verification commands a project defines (`package.json`, `pyproject.toml`, `Cargo.toml`, `go.mod`, GitHub workflows); `--execute` runs the manifest checks in a trusted checkout.
- `--json` output and stable exit codes (0 clean, 1 usage or git error, 2 hard failure).

### Since the first commit on main

#### Changed
- README leads with the problem and a quick start with recorded output.
- Install instructions now point at GitHub. The earlier `npm install -g @drod915/prguard` line described a package that has not been published.
- `package.json` now declares `repository`, `homepage`, `bugs` and a `files` list.
- The built-in path-leak patterns are now only `C:\Users\`, `/Users/` and `/home/`. The pattern for one specific development folder was removed; pass it with `--leak-pattern` if you need it.

#### Added
- This changelog and a launch post draft (`docs/launch-draft.md`).
- `--leak-pattern <regex>` (repeatable) and `PRGUARD_LEAK_PATTERNS` (JSON array) add your own path-leak patterns; `--allow-leak <regex>` skips lines such as documentation examples. Invalid patterns exit 1 with a clear message.

[Unreleased]: https://github.com/flipcyde101/prguard/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/flipcyde101/prguard/releases/tag/v0.1.0
