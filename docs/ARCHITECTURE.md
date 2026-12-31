# Architecture

## Overview

The desktop editor uses an Electron main process, isolated renderer windows
and a pure protocol core. The diagram shows the main editor window. The
catalogs and bank documents have their own bridges, described below.

```
┌─────────────────────────────────────────────────────────────┐
│ Renderer (React, sandboxed)                                  │
│   App.tsx → DeviceBar / LibraryView / ProgramEditor /        │
│             SysExMonitor                                     │
│   imports the pure core directly (parsing is side-effect-free)│
└───────────────▲─────────────────────────────┬───────────────┘
                │ window.api (contextBridge)   │ IPC events
┌───────────────┴─────────────────────────────▼───────────────┐
│ Preload (allow-list bridge) — src/preload/index.ts           │
└───────────────▲──────────────────────────────────────────────┘
                │ ipcRenderer.invoke / on  (fixed channels)
┌───────────────┴──────────────────────────────────────────────┐
│ Main (Node) — src/main                                        │
│   ipc.ts        typed handlers + file dialogs                 │
│   midi/MidiService.ts  @julusian/midi (optional native addon) │
│   midi/sysexAssembler.ts  stitch F0..F7 frames                │
└───────────────────────────────────────────────────────────────┘

         shared, pure, unit-tested core — src/shared
         ├─ korg/   constants, packing, checksum, sysex, parsers, paramMap
         └─ library/ syxFile, pcgFile
```

## Why the core is pure

`src/shared/**` imports nothing from Electron or Node. That means:

- **It is unit-testable anywhere** (Vitest runs it in plain Node), so CI verifies
  protocol correctness even when the native MIDI addon or a display is absent.
- The **renderer can parse SysEx directly** (no IPC round-trip for parsing), and
  the **main process** can use the same code for files.
- Porting the core to another shell (CLI, web, JUCE-via-WASM) stays possible.

Keep it that way: no `electron`/`node:*` imports under `src/shared`.

## Process responsibilities

- **Main** owns all OS access: MIDI ports (`@julusian/midi`), file dialogs, disk
  I/O. It is the only place allowed to touch the native addon.
- **Preload** selects a fixed set of methods for each window. Only the main
  editor uses `window.api` (see [shared/ipc.ts](../src/shared/ipc.ts)).
- **Renderer** is sandboxed (`sandbox: true`, `contextIsolation: true`,
  `nodeIntegration: false`) and holds UI + parsing.

## Catalogs and bank documents

| Window | Bridge | Responsibility |
|---|---|---|
| Editor | [api](../src/preload/index.ts) | Current library, file dialogs and explicit device controls when enabled |
| Offline catalog | [catalogHost](../src/preload/catalog.ts) | Synthetic list, selection, validation and preview |
| Optional mock | [sysexDemo](../src/preload/service.ts) | Simulated device flow and retrieval, available only with `--sysexdb-mock` |
| Bank document | [bankDocument](../src/preload/document.ts) | Edit an isolated copy, save a copy or request a transfer |

The [main process](../src/main/sysexdb) owns the source bytes and checks the
sender and selection. The [validator](../src/shared/sysexdb) checks the entire
file before the user can open a document. All-Data is preview-only. A document
has its own history. The main editor checks proposed changes and requires
replacement consent before applying a batch as one undoable edit.

The [transfer broker](../src/main/sysexdb/transferBroker.ts) accepts the
checked patches and the exact set of additional source Programs referenced
by their eight timbres. It validates source slots, lengths, byte ranges
and uniqueness against the document. The source receives a result code or a
count. It never receives the destination library.

The [link planner](../src/shared/sysexdb/programLinks.ts) reserves exact
matches, assigns free slots and remaps copies of incoming Combis. The
[transfer preview](../src/shared/sysexdb/transfer.ts) compares the projected
patches with the current library. Changing a target clears consent. The
destination rejects a stale snapshot and applies both sections in one history
entry. No file or device operation is part of that transaction.

[File and transfer rules](SYSEXDB.md#copy-selected-patches-to-the-current-library)

`--no-midi`, the file-only package and the mock flag disable the native MIDI
service. Catalog windows have no MIDI bridge. The mock transport lives in
memory and has no network client.

## Security posture

- Renderer sandbox + context isolation + no Node integration.
- IPC is an allow-list; the renderer cannot invoke arbitrary main code.
- `setWindowOpenHandler` denies popups; `will-navigate` blocks navigation away
  from the app; external links go to the system browser.
- A restrictive CSP is set in [`index.html`](../src/renderer/index.html).
- The optional native module is loaded only for MIDI support. A missing
  addon leaves file editing available.
- Original code only — third-party GPL projects (JSynthLib) are used as _protocol
  references_, never copied.

## Data flow: receiving a dump

1. Synth sends `F0 42 3n 35 4C …` → `MidiService` (SysEx enabled via
   `ignoreTypes(false, …)`) → `SysExAssembler` yields a complete frame.
2. Main forwards bytes to the renderer over `midi:message`.
3. Renderer `parseSyx` → `parseFrame` → `unpackKorg` → `parsePrograms` → patches.
4. `LibraryView` lists patches; selecting one drives `ProgramEditor`.

## Build pipeline

`npm run build` embeds the two standalone catalog pages, runs `electron-vite`
for main, preloads and renderer, and collects license texts in `out/licenses/`.
`electron-builder` packages `out/` into `.dmg`/`.zip` (mac) and NSIS `.exe`
(win), unpacking the native addon from the asar. See
[ADR-0001](adr/0001-stack-choice.md). The separate
[Windows portable build](SYSEXDB.md#windows-offline-package) uses the same
source with a compile-time file-only flag and a fixed runtime inventory.
