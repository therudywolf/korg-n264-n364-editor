# Korg N264/N364 Editor & Librarian

**English** · [Русский](README.ru.md) · [Status](docs/STATUS.md) · [Changes](CHANGELOG.md)

[![CI](https://github.com/therudywolf/korg-n264-n364-editor/actions/workflows/ci.yml/badge.svg)](https://github.com/therudywolf/korg-n264-n364-editor/actions/workflows/ci.yml)
[![PolyForm Noncommercial 1.0.0](https://img.shields.io/badge/license-PolyForm%20Noncommercial%201.0.0-435baf)](LICENSE)

Edit Korg N264 and N364 banks, compare patches and move a Combi with the
Programs its eight timbres use. Work offline from files or enable MIDI in
the standard desktop editor. **Alpha · available from source.**

[Try it without hardware](#try-it-without-hardware) · [Transfer a Combi](#transfer-a-combi) · [File formats](docs/SYSEXDB.md#editing-an-existing-pcg)

![Program editor with library, envelopes and parameter controls](docs/img/editor.png)

## What you can edit

- Browse up to 200 Programs and 200 Combinations in banks A and B. Search,
  rename, reorder, copy, revert and compare edits against the loaded version.
- Edit parameters, envelopes, timbres and 47 effect types. Unverified controls
  marked `todo` are locked. New patches start with zeroed parameters.
- Read and write `.syx`, supported KORG5 `.PCG` and `.EXL` files. Export patch
  names as CSV. Use `.syx` for a complete Program and Combi pair.
- In the standard editor, receive dumps, inspect SysEx messages and use MIDI
  learn or live edits for mapped parameters. `npm run preview` opens the built
  editor with MIDI support. `npm run dev` runs the development version.

![Combinations and the bank librarian](docs/img/librarian.png)

**Keep the original file.** For a supported 69,416-byte PCG, open one file at
a time and export to a new name. The editor preserves Global and both Drum
sections and verifies the copy. A new container without those sections
requires confirmation. All-Data in the catalog is preview-only.

## Try it without hardware

Use npm and Node.js 24.x (24.15 or later). Node 22.x from 22.22.2 is
also supported. The first command downloads the source.
Run `npm ci` to install the locked packages, then `npm run setup:electron`
to download the matching desktop runtime. Both steps need network access
on a fresh machine. Repeat the runtime step after a new `npm ci`.

```sh
git clone https://github.com/therudywolf/korg-n264-n364-editor.git
cd korg-n264-n364-editor
npm ci
npm run setup:electron
npm run build
npm run preview:offline
```

1. Choose **SysexDB Offline** beside **Import**, then **Polar Drift**.
   The 13 examples are generated locally. No account or network is needed.
2. Select **Открыть в редакторе** (open in editor), then **Открыть документ**
   (open document). Edit the new document without changing your library.
3. In **Combis**, check a patch and click **Review transfer**. Compare the
   incoming patch and its Programs with your library in the main window.
4. Use **Save copy…** for the separate document or **Export Library** for
   the main library. A transfer alone does not save a file or send MIDI.

For a browser-only preview, open `out/catalog/index.html` after building.
For the optional simulated sign-in, run `npm run preview:mock`. This adds
**SysexDB Mock** for one launch and forces file mode. The service is simulated
in memory. There is no live SysexDB connection. [Catalog guide](docs/SYSEXDB.md)

## Transfer a Combi

| Mode | What happens in the main library |
|---|---|
| **Keep numbers** (default) | Copies the checked patches as they are. Flags missing or different Programs at the original addresses. |
| **Include linked Programs** | Checks all eight timbres. Reuses identical Programs, proposes free slots and updates references in the incoming Combis. Requires the source Programs. |

Click a timbre in linked mode to jump to its Program. Review the slot, name,
changed bytes and any other Combis that use that slot. A loaded patch counts
as occupied even if it is unnamed. If a section is full, choose replacements
yourself or cancel.

**Add** appends patches. **Replace** requires a separate checkbox. Changing a
target clears consent. Close the catalog and use **Undo** or **Redo** once in
the main window for the whole transfer. [Worked example and limits](docs/SYSEXDB.md#copy-selected-patches-to-the-current-library)

## Checks and development

```sh
npm run check:build-tools
npm run typecheck
npm test
npm run lint
npm run build
```

The [test suite](test) has 452 tests across 32 files. It uses synthetic data
and window doubles. No hardware, real banks or accounts are required.
[Additional offline checks](docs/SYSEXDB.md#standalone-build-and-checks)
exercise the built editor. On Windows x64, `npm run package:offline` builds
a portable folder locally. No signed installer is offered here.

| Area | Source and notes |
|---|---|
| Protocol and file formats | [Core](src/shared/korg) · [Files](src/shared/library) · [SysEx reference](docs/SYSEX.md) |
| Desktop | [Main](src/main) · [Preloads](src/preload) · [Interface](src/renderer) · [Architecture](docs/ARCHITECTURE.md) |
| Catalog | [Validation](src/shared/sysexdb) · [Window isolation](src/main/sysexdb) · [Mock walkthrough](docs/SYSEXDB-SERVICE-MOCK.md) |
| Project | [Roadmap](docs/ROADMAP.md) · [Contributing](docs/CONTRIBUTING.md) · [Security](SECURITY.md) |

### What stays out of Git

Keep factory and personal banks, device captures, third-party manuals, `pcg.h`,
`.env` files and logs out of the repository. Tests generate examples in memory.
Dependencies and build output stay under `node_modules/`, `out/` and `dist/`.

## License and credits

Copyright © 2026 [Rudy Wolf](https://github.com/therudywolf).
Source available under [PolyForm Noncommercial 1.0.0](LICENSE).
Keep the license and [required notice](NOTICE) with copies. Contact the author
for commercial use. [Third-party notices](THIRD_PARTY_NOTICES.md).

The parameter map uses protocol facts from the Korg documentation, Peter
Lazarus' `pcg.h`, the JSynthLib X3 driver and the author's measurements.
See [research notes](docs/research) for sources. The current tree contains
no factory banks, hardware captures or manuals. Korg, N264 and N364 are
trademarks of Korg Inc. This project is independent of Korg and SysexDB.
