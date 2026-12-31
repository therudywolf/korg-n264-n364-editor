# Contributing

## Setup

```bash
npm ci             # Node 24.15+ within 24.x (see .nvmrc)
npm run setup:electron  # prepare the desktop runtime after npm ci
npm run build
npm run preview:offline  # file mode without MIDI
# npm run dev            # development mode with MIDI support
```

## Checks (run before every commit)

```bash
npm run check:build-tools  # node-gyp and tar compatibility
npm run typecheck  # tsc --noEmit
npm test           # protocol, files, catalog, IPC and window doubles
npm run lint
npm run build
```

The file and stream extraction checks cover the tar interfaces used by
electron-builder and node-gyp. They use LICENSE and NOTICE from this repository
and run without starting a compiler or downloading headers.

Check formatting on the files you changed. CI runs typecheck, lint and tests
on Linux, compiles on macOS and Windows, and checks the Windows file-only
package. See [additional offline checks](SYSEXDB.md#standalone-build-and-checks)
for the optional browser driver and native test requirements.

## Conventions

- **Keep `src/shared/**` pure** — no `electron`/`node:*` imports. All protocol
  logic and parsing goes here so it stays unit-testable.
- **Parameter offsets are data, not code** — extend
  [`paramMap.ts`](../src/shared/korg/paramMap.ts); never hard-code offsets in
  components or parsers.
- **Tag confidence** on every protocol fact: `confirmed` / `x3-crossref` / `todo`
  (see [SYSEX.md](SYSEX.md)). Do not silently promote a guess to `confirmed`
  without a fixture or hardware check.
- **Tests for core changes** — anything touching packing/checksum/framing/parsing
  needs an original synthetic regression test. Keep factory banks, user files,
  device captures, client credentials and third-party reference sources out of Git.
- Commit style: short imperative subject (`feat:`, `fix:`, `docs:`, `test:`),
  English.

## Adding a confirmed parameter (example workflow)

1. Capture a dump where you change exactly one parameter on the synth.
2. Diff the decoded (`unpackKorg`) payload to find the byte that changed.
3. Add/adjust the entry in `PROGRAM_PARAMS` with the offset, range, and (if it
   responds to realtime edits) its `change` number; set `confidence: 'confirmed'`.
4. Add a synthetic test with the same structure and document the evidence
   without including the capture.

## Licensing

PolyForm Noncommercial License 1.0.0 (see [LICENSE](../LICENSE) and [NOTICE](../NOTICE)).
By sending a contribution you agree that it is provided under the same licence.
Use third-party projects (JSynthLib, etc.) only as **protocol references** —
do not copy GPL/other-licensed code into this repository.
