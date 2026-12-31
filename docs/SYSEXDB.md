# SysexDB offline catalog

Click **SysexDB Offline** beside **Import** in the editor, or open
`out/catalog/index.html` directly in Chrome or Edge. Both views use the same local HTML
and 13 synthetic examples. Neither connects to SysexDB. The standalone file needs no
server, account, instrument, Electron runtime or network connection.

Start the editor with `--sysexdb-mock` for the separate [SysexDB Mock](SYSEXDB-SERVICE-MOCK.md)
button. It simulates catalog pages, device sign-in and file retrieval in memory.
The switch applies to one launch and forces file mode. The normal offline catalog
works without it. See [the original proposal](https://github.com/therudywolf/korg-n264-n364-editor/issues/2).

## Windows offline package

On Windows x64, run `npm ci` followed by `npm run setup:electron` while online.
Then run `npm run package:offline`. The script checks the local Electron version,
builds the editor in file mode, excludes the native MIDI module, checks the
runtime and license inventory and writes a SHA-256 manifest. It refuses to
replace an existing output folder. Keep your library and test files elsewhere.

For version 0.1.0, open `dist/Korg-N264-N364-Editor-0.1.0-offline-win-x64`
and run `N364 Offline.exe`. Leave the files together. See the bilingual
[quick start](OFFLINE.txt). This is a local build without an installer.
Keep the source license, required notice and dependency texts with the app.

`npm run check:offline` validates the folder and launches the native Electron
check below with automated dialogs. This is separate from tests of real
Windows file dialogs on a clean system.

## Editing an existing PCG

Use the current source build with `npm run build` and `npm run preview:offline`.
Open one .PCG through **Import**. The editor accepts the 69,416-byte KORG5 layout
with the known header, nine section addresses and lengths, two consistent name
directories and 200 slots per section. Unknown layouts, mismatched names and a
multi-file selection containing a PCG are rejected before changing the library.

**Export .PCG** creates a new file. Pick an unused .pcg name, even if Windows
offers to overwrite a file. The editor updates Program and Combi blocks and their
name directories in a copy of the input. It checks every patch before saving and
verifies that Global, Drum A and Drum B remain byte-identical. It then reads the
new file back and compares all bytes. A failed write or readback may leave an
unverified copy. Keep the original and choose another name when retrying.

Undo and Redo carry the source snapshot. Transferring selected catalog patches
keeps that snapshot. Replacing just one whole bank from another file makes the
source ambiguous and blocks PCG export. Reload a single supported PCG before
continuing. A complete new Program/Combi pair with no PCG source can be saved
as a fresh PCG only after confirming that Global and both Drum sections will
be empty. All-Data and incomplete banks cannot be converted through this path.

Run `npm run check:pcg` for the lightweight synthetic checks with mocked IPC.
The source build's `npm run catalog:check-electron` also tests actual file writes,
existing-name refusal, catalog transfer into a PCG, and Undo/Redo across templates
in a temporary profile with automated dialogs.

## Editor window

With the project's development dependencies and a local Electron runtime installed, run

```sh
npm run build
npm run preview:offline
```

The second command uses the existing Electron binary with `--no-midi`. It loads built
assets, skips the native MIDI service entirely and exits if the runtime is missing.
It never installs a runtime. Normal `dev` and `preview` retain the editor's MIDI support.
The standard dev, build and distribution scripts regenerate the catalog before use.
Development also builds the local renderer for documents. Restart dev after changing
that renderer to refresh the isolated copy.

- A single modal window opens from a fixed file. Closing it discards its temporary
  library and returns to the current editor selection. Opening a document leaves
  the parent library intact. Ready documents stay open independently.
- In the regular editor, finish transfers and dialogs, disable Live edit, cancel
  learning and select **Input → Receive off** before opening the catalog. A pending
  80 ms parameter timer must finish. The catalog never cancels or resumes work and
  never changes port selections. Turning off reception explicitly leaves output alone.
- The catalog uses a sandbox and a private in-memory partition. Its dedicated preload
  exposes only catalog requests. Its session denies permissions, downloads and requests
  outside the fixed HTML. Popups, webviews and navigation are blocked. The session is
  cleared when the child closes. The editor owns its IPC handlers and MIDI events.
  Only its main frame can request a preview, with no arguments. The only possible
  replies are `busy`, `closed` and `failed`. Normal handlers reject requests during preview.

## Open a bank as a separate document

1. In **SysexDB Offline**, select a bank from the catalog or its temporary library.
   Choose **Открыть в редакторе**, review the selected bank and click **Открыть документ**.
   **В библиотеку** is optional and only stores a temporary copy in the catalog.
2. The new offline editor starts at A00. Double-click a patch name to rename it,
   edit parameters, copy across A/B, use Undo/Redo or Revert to the imported patch.
   Each opening makes an independent document. Close the catalog to unlock the original
   editor. The document has its own selection and history, with no ports or live editing.
3. Use **Save copy…** or Ctrl+S to choose a `.syx` file. The editor warns before
   discarding unsaved changes. Saving updates the document's saved state, while Revert
   still uses its imported baseline. Saving and transferring are separate actions.

Program and Combi sections retain their original 200 slots and channel. Structural edits
are disabled to preserve those slots. A Combi-only file keeps numeric program references
and shows a warning. It never borrows Programs from the main editor. All-Data remains
preview-only. Invalid items and the standalone HTML have no editor action.

## Copy selected patches to the current library

In a separate document, check the patches you want. **All visible** follows
the current filter and bank half. Switching A/B or Programs/Combis keeps the
selection. **Clear** unchecks both sections. **Review transfer** captures the
current edits, including unsaved edits to linked Programs.

### Choose how to handle the Programs

- **Keep numbers** is the default. Only checked patches are copied. The Combi
  keeps its original Program numbers even if a checked Program moves. The
  preview compares those numbers with the Programs that would be there after
  the transfer. Missing, unknown and different links are labeled.
- **Include linked Programs** is available when the document supplies every
  referenced Program and all eight numbers are in A00-B99. It follows all
  eight timbres, including quiet ones. The fields use the editor's X3 reference
  map. The editor makes no assumptions about unverified mute or channel flags.
  A Combi-only file can use **Keep numbers**.

### Example with three Programs

Suppose the first and third timbres use A07 and B99, and the other six use
A00. The destination contains just one Program, a byte-for-byte copy of the
source A07 in slot A00. With no Programs explicitly checked, the linked
preview proposes the following.

| Timbres | Source Program | Destination | Action |
|---|---|---|---|
| 1 | A07 | A00 | Reuse the identical Program |
| 2, 4, 5, 6, 7, 8 | A00 | A01 | Add once for all six timbres |
| 3 | B99 | A02 | Add to the next free slot |

One new Combi and two new Programs make **three changes**. The reused
Program is untouched. Click a link to jump to its target. Swap A01 and A02
in the preview to see the eight references update. Until both entries are
valid, the editor blocks the transfer.

### Review and confirm

1. Compare names, local edits and actions. Open a byte count for raw values
   and decoded parameters. Expand a name for individual bytes. Expand the
   warning under a Program to see other destination Combis that use its slot,
   including a previously empty slot.
2. In linked mode the editor reserves identical patches at their original
   addresses first, then searches for identical bytes elsewhere. It checks
   Combis after remapping. The same source Program appears only once across
   selections and dependencies. Distinct slots stay independent.
3. Free slots start at the end of each loaded section. A zeroed or unnamed
   patch is occupied. No replacement is chosen automatically in linked mode.
   If a section is full and nothing matches, enter a target or cancel.
   In **Keep numbers**, occupied original addresses are proposed first.
4. Type A00-B99 or use the arrow keys. Targets must be unique within a section
   and additions cannot leave gaps. A Program edit recalculates automatic Combi
   suggestions and preserves manual Combi choices. **Reset targets** restores
   the current mode's defaults. Switching modes discards manual targets.
5. Click **Add** for additions. To replace patches, check the consent box
   and click **Replace**. Changing the mode or a target clears consent.
   **Cancel** or Escape leaves the library and history intact and keeps the
   document selection. An all-identical transfer creates no history entry.
6. Close the catalog if it reappears. Use **Undo** (Ctrl+Z) or **Redo** (Ctrl+Y)
   once in the main editor for the entire transfer. Save the main library
   explicitly with the editor's export commands.

Only incoming Combi references are rewritten. Existing Combis keep their
bytes, but changing a Program they reference may change their sound. The source
document keeps its own history. Replacements retain the destination's original
Revert baseline. Global and Drum data stay intact. The transfer writes no file
and sends no MIDI.

## What to try

- Choose Korg N264 (8 examples) or N364 (5). Search by title or synthetic ID, filter by
  type and change pages. Selecting a card generates that example locally and checks its
  structure and SHA-256. The first visible card is selected automatically.
- In **Polar Drift**, switch between Program and Combi. Search both A and B by name or
  address (for example `B07`). Click the validation report for metadata and limitations.
- Confirm **В библиотеку** to make a local copy. Only eight items support import.
  Confirmation is separate from preview. The in-memory library belongs to this page.
  Removing a copy leaves the synthetic catalog intact. Reloading clears all copies.
- **Deep Meridian** and **Solar Archive** are preview-only All-Data examples. Solar Archive
  also has an opaque companion. **Broken Compass** has a malformed second bank,
  **Quiet Fault** has an invalid first header and **Lost Echo** has the wrong digest.
  All three must be rejected without exposing any patch names.

## Standalone build and checks

For a browser-only checkout, install the locked packages without lifecycle
scripts. Skip the separate desktop runtime step. Only dependency installation
needs registry access. Building and opening the catalog are offline operations.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run catalog
npm test -- test/sysexdb/catalog.test.ts test/sysexdb/synthetic.test.ts test/sysexdb/validateFile.test.ts
```

The optional browser check uses an isolated Playwright dependency, an installed Chrome
and a fresh offline browser context. To use an installed Edge, set `CATALOG_BROWSER=msedge`.
Screenshots are local to `node_modules/.cache/catalog-ui/screenshots/`.

```sh
npm install --prefix node_modules/.cache/catalog-ui --ignore-scripts --no-save --no-audit --no-fund --package-lock=false playwright-core@1.66.1
npm run catalog:check
```

For editor integration, use the same optional browser dependency and run

```sh
npm run build
npm test -- test/sysexdb/catalogWindow.test.ts test/sysexdb/editorIpc.test.ts
npm test -- test/sysexdb/documentImport.test.ts test/sysexdb/documentExport.test.ts
npm test -- test/sysexdb/transfer.test.ts test/sysexdb/transferBroker.test.ts
npm test -- test/sysexdb/offlineExports.test.ts
npm run catalog:check-editor
```

Vitest uses Electron and MIDI doubles. The browser check runs the built editor renderer
and preload against a mock bridge, with the catalog in separate offline Chrome contexts.
It imports a synthetic pair and seeds a synthetic All-Data frame via the mock dump callback.
It compares all 74,764 bytes of the edited export across open, confirmation, close, reopen,
failure and Undo/Redo. It also checks that Live edit blocks transfer, a stale preview
preserves history, and a single replacement retains Global, the tail and all 399 other
slots. It never writes a bank. This does not exercise native window behavior.

### Offline guards and file regression

With the same local `playwright-core` and Chrome or Edge already installed, run
these checks from the project root. They require no application build, native
MIDI module, hardware, real banks, network service or screen capture.

```sh
npm run typecheck
npm run lint
npm test -- --maxWorkers=1 test/sysexdb/catalogWindow.test.ts -t "Offline guards with a simulated open output"
node scripts/check-offline-guards.mjs
```

The Vitest filter selects two integration tests. They exercise the actual IPC
handlers, catalog and transfer broker with Electron window doubles and service
spies. The headless check loads the current React entry points and preload code
from memory in three separate offline contexts. It replaces the patch generator,
file dialogs and device calls. Only synthetic data crosses the test bridges.

| ID | Pass condition |
|---|---|
| E1 | Preview waits for the manual queue, input, Live and learn. A second edit replaces the first timer. After Live is switched off, preview is still blocked at 79 ms. At 80 ms only the last manual value reaches the spy. |
| E2 | With a simulated output selected, model changes, preview, import, editing, cancellation, confirmed transfer, Undo/Redo, close and failure cause zero calls to `send`, `sendQueue`, `sendAllData`, `paramChange`, service `send` or `sendAndDrain`. No pending sends survive. A failed document cannot commit a withdrawn review. Cleanup holds the lock until completion. |
| G1 | Single and paired SYX exports match byte for byte. EXL reloads the single bank and refuses an oversized pair before saving. A PCG edit changes one expected byte and preserves Global and both Drum sections across Undo/Redo. Explicit manual commands still reach the stubs, including the All-Data queue and bridge. |

The UI check advances virtual clocks by 301 seconds to catch late work. The
window tests also inject `render-process-gone` before document readiness,
during review and on catalog exit. These checks cover source behavior only.
Keep packaged Windows acceptance and physical device testing separate.

### Native Electron check

After building the editor, use the same Playwright dependency and the local Electron
runtime in `node_modules/electron/dist`. The check never installs a binary.
After each `npm ci`, run `npm run setup:electron` while online to restore the
runtime and install the isolated browser driver again before native checks.

```sh
npm run catalog:check-electron
```

The test starts the built desktop application with `--no-midi`, a temporary profile
and sandboxing enabled. It directs the open and save dialogs to temporary files.
The actual editor imports a synthetic Program/Combi pair, renames a patch and exports
68,586 bytes. The check compares exports after two modal sessions and Undo/Redo.
It opens Program, Combi and paired documents, including two concurrent copies from
the temporary library. It checks private storage, restricted bridges, edits, undo,
revert, save cancellation, protection against accidental close, and exact decoded
export bytes. Dialog responses are automated. It also checks preview-only All-Data,
rejection of a damaged bank and the unloaded MIDI addon. The temporary profile and
banks are removed at the end. The transfer check covers an empty library, cancellation,
competing requests, a closed source, invalid targets, replacement consent and one mixed
batch. It compares all 400 output slots, then checks exact exports after Undo and Redo.
See `document-editor.png`, `transfer-selection.png`, `transfer-preview.png` and
`transfer-details.png` in the screenshot directory above.

The build embeds React, CSS, a worker script and licence notices. Script and style hashes
are pinned in the page policy. Connections are disabled. The builder rejects dependencies
on the standard desktop entry points, preload, hardware service and patch generators.
The artwork is generated independently of the patches. No audio is produced.

## Host boundary

The standalone page runs `SyntheticCatalog` in a worker. Electron instead runs one host
per catalog window in the main process. The catalog renderer receives summaries only.

1. The host derives `PublicSelection` from its own filtered synthetic catalog. Never accept
   an arbitrary item ID from a renderer. Call `validateDetails` before obtaining the body.
   It checks the public flag, selected file and device, model, original SYX format, status,
   size, message count and analysis. Transport code must also enforce the size while reading.
2. Keep one `OfflinePreview` in the host per session. Call `await preview(selection, details, bytes)`
   for an explicitly selected original. It rechecks metadata, hashes a bounded snapshot and
   runs `inspectSyx` on those same bytes. Only pass the preview result to the UI. The lower-level
   `validateFile` and `inspectSyx` results can contain decoded blocks and must stay in the host.
3. A rejected input returns a reason. All-Data returns a summary only. An eligible bank
   returns names, warnings, channel and a one-time ticket. On separate confirmation,
   `importOffline(ticket)` creates independent patch arrays with their own revert baselines.
   A missing bank stays empty. No original SysEx messages are kept in the document.
4. Tickets expire after five minutes. A new preview invalidates its predecessor, even on failure.
   Call `discard()` as soon as the selection changes, on cancellation, logout and window disposal.
   The host invalidates unfinished Web Crypto checks on selection changes. The UI also
   ignores superseded replies. The edit request contains only its action and ticket.
5. On explicit confirmation the desktop host copies the selected patches and baselines.
   Only the new document's main frame can load its snapshot, once. Its dedicated preload
   exposes load, ready, save and review. Save accepts patch bytes for the original sections only.
   The host validates the layout and values, rebuilds frames on the original channel,
   and rechecks every decoded block with `inspectSyx` before presenting a save dialog.
   Paths and source SysEx frames never come from the catalog.
6. Only a loaded document can propose a transfer to its original owner. The host checks
   the kind, index, length and byte values of every selected slot against that document's
   layout. The destination alone chooses targets, compares its snapshot again on approval
   and records one history entry. The document receives a changed count or a status.
   One review at a time locks ordinary editor IPC. Closing or reloading either window,
   or reaching the five-minute deadline, invalidates a pending preview.

The dataset in `src/shared/sysexdb/synthetic.ts` creates original ten-character names
in otherwise empty blocks. Reference digests live in `src/main/sysexdb/catalog.ts`.
If fixture bytes change intentionally, review the new digests separately and preserve
the negative case for 26408. These values do not demonstrate hardware compatibility.

## Accepted wire profiles

All bytes must belong to one or two complete Korg frames on one channel. There is no recovery
from malformed frames. The model byte is shared with other Korg devices. The checksum rule
remains unverified. SHA-256 checks agreement with metadata, not hardware compatibility.

| Functions | Bytes on wire | Outcome |
| --- | ---: | --- |
| 4C | 37,493 | 200 programs, 164 bytes each |
| 4D | 31,093 | 200 combinations, 136 bytes each |
| 4C + 4D or 4D + 4C | 68,586 | Both banks together |
| 50 | 74,764 | Inspect 200 combinations and 200 programs |
| 50 + 56 | 77,697 | Same inspection, opaque companion omitted |

The single zero header byte for 4C/4D is a conservative choice based on the editor's
serializer (x3-crossref). A headerless frame and a damaged frame can have identical lengths
and decode to 200 patches. The 50 profile is limited to the [observed N364 layout](SYSEX.md#13-captured-all-data-dump-0x50--confirmed-on-real-n364).
It includes 1,708 global bytes and 3,702 trailing bytes. The meaning of the tail and 56
remains unresolved. Whole-frame reconstruction must match the input exactly for 4C, 4D and 50.

The original inspector suite has 28 individually named cases. Its fixture encoder is independent of the
editor's encoders. Additional tests cover damaged second frames, decoder and serializer faults,
metadata, digest mismatches, preview isolation and ticket lifetime. No external banks are needed.
