# Third-party components

Korg N264/N364 Editor & Librarian (`n364-editor-librarian`) is distributed
under the PolyForm Noncommercial License 1.0.0 ([LICENSE](LICENSE), [NOTICE](NOTICE)).
The lockfile records dependency versions. Components installed by `npm ci`
retain their own licenses. The file-only distribution excludes the MIDI addon
and includes its runtime and React license texts alongside the project notice.

The standard build copies the project license and notice to the application's
resources/licenses directory. DEPENDENCIES.txt in that directory contains
the license texts of the bundled React packages, installed production dependencies
and the RtMidi notice from the bundled header when the MIDI addon is present.
Electron retains its own runtime notices. The optional module is never loaded
to collect its notices.

| Component | Used for | Licence |
|---|---|---|
| [Electron](https://www.electronjs.org/) 45 | app shell; carries Chromium, Node.js and their libraries | MIT; Chromium and the bundled libraries under their own licences, listed in `LICENSES.chromium.html` inside every Electron build |
| [React](https://react.dev/) and react-dom 18, scheduler | interface (bundled into the renderer by Vite) | MIT |
| [@julusian/midi](https://github.com/julusian/node-midi) | MIDI input and output (a node wrapper for RtMidi; optional) | MIT |
| [RtMidi](https://www.music.mcgill.ca/~gary/rtmidi/) (inside @julusian/midi) | the native MIDI layer | MIT-style, see the notice in its RtMidi.h header |
| node-addon-api, pkg-prebuilds (@julusian/midi) | loading the native addon | MIT |

Development tools such as Vitest, TypeScript, ESLint and electron-builder
are used during development and packaging. For a built application, consult
the notices distributed with that specific build.

## Korg

Korg, N264, N364, X2, X3 and X5 are trademarks of Korg Inc. This project is
independent of Korg and SysexDB. The current source tree does not bundle
manuals, factory banks or the former factory patch initializers. The offline
catalog is synthetic. References to licensing in the demonstration apply to
fictional metadata only. The project license grants no rights to third-party
banks or service content.

## Protocol references

The SysEx protocol facts come from the Korg manuals, real dumps, the Korg X3 documentation, Peter Lazarus' `pcg.h` (freeware, no licence text) and the JSynthLib `KorgX3` driver (GPL). The parameter tables (offsets, ranges, effect layouts) were transcribed by hand from `pcg.h` and cross-checked against that driver; only protocol facts were taken, and no file of these projects is in this repository. Links are in [docs/research/materials_index_RU.md](docs/research/materials_index_RU.md) and [docs/SYSEX.md](docs/SYSEX.md).
