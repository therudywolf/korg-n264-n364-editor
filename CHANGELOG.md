# Changelog

All notable changes are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

Dates before December 2026 refer to private development; the public history starts in December 2026.

## [Unreleased]

### 2026-12-31 · Linked Combi transfer

- Added **Include linked Programs** to the transfer preview. Reuse matching
  patches, fill free slots and remap the eight incoming timbre references.
  The default **Keep numbers** mode flags missing or different Programs.
- Show other Combis that use a destination Program. Full sections require
  manual choices in linked mode. A changed target clears replacement consent.
  One Undo or Redo covers both sections.
- Tested synthetic transfers from isolated documents, including a full PCG,
  cancellation, window failure and byte-for-byte recovery. Updated both
  quick starts and the portable guide. Private reports now use GitHub's
  reporting form without direct contact details.
- To keep the previous behavior, use **Keep numbers**. The previous source
  revision is [dff8439](https://github.com/therudywolf/korg-n264-n364-editor/commit/dff8439f06a431832192eccfb8e922d75762c566).
  Native file dialogs on a clean Windows x64 machine remain to be checked.

### 2026-12-31 · Offline bank editing

- Added an offline catalog with 13 synthetic examples, strict whole-file
  validation, isolated preview and editable bank documents. All-Data remains
  preview-only. A second catalog simulates service access only when explicitly
  enabled with `--sysexdb-mock`.
- Added selected-patch transfer with a destination preview, replacement
  consent and a single Undo/Redo step. Opening a document leaves the library
  untouched. Import and file export do not transmit data to an instrument.
- Fixed KORG5 PCG export. A supported source retains all 5,328 Global and
  Drum bytes. Saving requires a new file, a consistent layout and readback
  verification. Both editor windows distinguish write failure from cancellation.
- Replaced factory-derived initializers with blank parameters and removed the
  factory fixture downloader. Both visual tools now share a synthetic demo
  generator. Added synthetic regression coverage.
- Integrated the documentation and attribution updates from #1. Updated
  build dependencies in #3 and #4. Both desktop and portable builds carry
  license texts. Windows CI verifies the file-only package. Version tags
  build unsigned artifacts for review without publishing a release.
- Fixed setup on fresh checkouts. Run `npm run setup:electron` after
  `npm ci` to obtain the locked Electron runtime. Offline preview and packaging
  still avoid automatic downloads. CI prepares the runtime explicitly on
  Windows and uses pinned actions with a Node 24 runtime.
- Merged #5 for `minimatch` and `js-yaml`. Updated the build overrides to
  `tar` 8.2.3 and `node-gyp` 13.2.0 so the header installer supports the
  new stream interface. Added `npm run check:build-tools` to test both file
  and stream extraction. Use Node 24.x from 24.15 or 22.x from 22.22.2.
  Runtime packages and their licenses are unchanged.
- To disable the simulation, restart without its flag. For a source rollback,
  use the previous main revision in a separate checkout and retain your
  originals. Older PCG export can discard Global and Drum data.
- Next release check is a clean Windows x64 run with native file dialogs and
  synthetic banks. See [status and limits](docs/STATUS.md).

### Earlier changes

- Licence: PolyForm Noncommercial 1.0.0 (source-available) replaces the MIT licence of the early development copies (`LICENSE`, `NOTICE`, `THIRD_PARTY_NOTICES.md`). Nothing was released or tagged under MIT.
- README in English and Russian, rewritten against the code; `docs/STATUS.md` describes what works and what is verified.
- CI and release workflows install with `npm ci` (the lockfile is committed).
- Dependencies updated to clear the Dependabot alerts: Electron 31 to 45, electron-builder 24 to 26, electron-vite 2 to 3, Vite 5 to 6, Vitest 1 to 4. At that point the minimum was Node 22.12.
- Earlier lockfile updates covered `minimatch`, `tar`, `semver` and
  `http-cache-semantics`. The screenshot tool
  uses the declared `esbuild` development dependency.

### Fixed

- Envelope cards: the title and each stage value are on their own lines.
- Toolbar wraps onto a second row at 1280 px; no horizontal scrollbar, no truncated labels.
- Inspector lists a received All-Data dump instead of "No SysEx data loaded".
- No Learn button on locked (`todo` or read-only) parameters.

### Removed

- `scripts/init-git.sh` and `scripts/init-git.ps1` (one-time scaffolding scripts).
- Links to unofficial copies of the Korg service manual from the research index.

## Initial 0.1.0 development baseline

The first public source revision in December 2026 included the SysEx core,
program and combination editors, file librarian, All-Data send with ACK,
MIDI learn, the monitor and 64 unit tests. The package version identifies
a development build. No installer was published for this baseline.
