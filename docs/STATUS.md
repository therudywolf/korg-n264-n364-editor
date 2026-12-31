# Project status

**0.1.0 alpha · source available** · [Quick start](../README.md) · [Roadmap](ROADMAP.md)

The desktop editor and the file-only build share one codebase. There is no
published installer for this version. The license is
[PolyForm Noncommercial 1.0.0](../LICENSE). See the [required notice](../NOTICE)
and [third-party credits](../THIRD_PARTY_NOTICES.md).

## Working in the editor

- Browse up to 200 Programs and 200 Combinations. Search, rename, copy, reorder,
  edit mapped parameters, compare with the loaded state and undo or redo edits.
- Read and write SysEx, supported KORG5 PCG and EXL files. Export names as CSV.
  A PCG export from one supported source keeps the 5,328 Global and Drum bytes,
  verifies the result and requires a new filename. Read the
  [PCG limits](SYSEXDB.md#editing-an-existing-pcg) before combining banks.
- Open the [13 synthetic examples](SYSEXDB.md) without a network or account.
  Inspect first, open an independent document, then transfer selected patches
  with a preview and explicit replacement consent. [Keep Program numbers or
  bring linked Programs](SYSEXDB.md#copy-selected-patches-to-the-current-library).
  Check all eight timbres, reuse exact matches and undo the batch in one step.
- Try [simulated service access](SYSEXDB-SERVICE-MOCK.md) with
  `npm run preview:mock`. It is disabled by default. There is no live service
  client. Neither catalog sends patches to a MIDI device.
- The standard editor retains optional MIDI support for dumps, live edits,
  MIDI learn and the SysEx monitor. Launch with `npm run preview:offline`
  to skip the MIDI service.

## Evidence and limits

| Check | Scope |
|---|---|
| Local Vitest run | 452 passing tests in 32 files using synthetic inputs and test doubles |
| TypeScript, ESLint, production build | Passed on Windows x64 |
| `npm run check:guards` and `npm run check:service` | Built UI with isolated browser contexts and substitute Electron windows. Covers timeout boundaries, window loss, import, eight timbre references, full PCG banks, renewed consent and byte-for-byte Undo/Redo |
| [Continuous integration](https://github.com/therudywolf/korg-n264-n364-editor/actions/workflows/ci.yml) | Build tools on Node 22 (Linux) and 24 (macOS and Windows). Typecheck, lint and tests on Linux. Compile on macOS and Windows. Verify the file-only Windows package without launching it |
| [Protocol confidence](SYSEX.md) | Earlier author measurements on an N364 cover framing, packing, sizes, All-Data layout and selected parameters. No new hardware validation for this revision |

The Windows package still needs a clean-machine test with native open/save
dialogs, cancellation, write failure, readback and unchanged originals.
Signing, notarization and installer testing are separate release steps.

The map distinguishes measured parameters from X3 cross-references and
unknowns. Unresolved offsets remain locked. Global and Drum editing, single-bank
header details and host-initiated requests still need independent confirmation.
New patches use empty parameters. Keep backups before testing on hardware.

Factory banks, personal captures and third-party reference source files are
excluded from the current source tree. Use original synthetic fixtures in tests.
