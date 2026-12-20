# OpenCADStudio in WebOS

The CAD launcher opens the browser editor with its Rust drawing engine and the local drawing worker. Use **Open** to choose a DXF or DWG from My files. Save updates that drawing at its opened revision. Save As asks for a folder and creates a new drawing. If a drawing changed in Files while you were editing, use Save As to keep both versions.

The launcher uses the ordinary editor toolbar and command line. Each drawing tab keeps its own Files revision. Drawing sizes are subject to the WebOS Files limit. Desktop-only workflows are described in the [main readme](../README.md#desktop-or-web).

## Millimetres and DXF

A new drawing made from the toolbar normally starts in metres. To change
the insertion units to millimetres, enter `INSUNITS`, press Enter, enter
`4` and press Enter again. Set this before drawing. Changing insertion
units does not resize existing shapes. To save as DXF on a wide screen,
use **Save DXF** below the drawing. The editor’s normal Save and Save As
controls still support DWG.

If Ctrl+Z, Ctrl+Y or Ctrl+S also leaves a letter in the command line, press
Esc to clear it before entering another command. You can also use the
toolbar’s Undo and Redo buttons.

## Working with QCodex

The [browser QCodex 0.179 review](../docs/browser-qcodex-179.md) describes
the isolated integration and its release status. In that build, a signed-in
browser session can ask QCodex to start a separate drawing in
millimetres or open a specific DXF in My files. The OpenCADStudio tools
can inspect a drawing, create a rectangle from opposite XY corners or a
circle from a centre and radius, and zoom to fit. For example, ask for
a rectangle from (10, 10) to (90, 60) and a circle of radius 10 at
(50, 35). Both shapes share the editor’s normal history.

A person can edit the same drawing. Have QCodex inspect the drawing
again after a manual change. QCodex can undo and redo only its own
uninterrupted steps. Saving to a new name creates a DXF without replacing
an existing file. After a confirmed save, reopen the drawing to continue
using QCodex.

The five browser operations use the `mcp__opencadstudio` namespace.
The canonical definitions are in `web/workspace-tools.json`. For example,
`mcp__opencadstudio__inspect_drawing` returns the count, insertion units
and a sample of up to eight entities. The standalone OCS session tools
are a separate desktop interface. The embedded tools operate on the
linked DXF or new drawing only. Edit DWG files by hand.

## Drawing in a narrow window

Use **New Drawing** and the **Draw** ribbon to start a drawing. The panel
icons at the side open and close their panels. To enter a command or
coordinates with a phone keyboard, tap **Command or coordinates** below
the drawing. For a line, enter `LINE`, `#10,20`, and `#60,42` separately.
Tap **Esc** to finish the line and enter `ZOOMEXTENTS` to fit the drawing.

Tap the **Save** button beside the command field to save a new drawing as
DXF. Choose a folder in My files and enter a name. WebOS adds the suffix
when needed. Save again to update the existing file in its current format.
To select DXF or DWG explicitly, use **Save As** in the editor. Use
**Open With… → OpenCADStudio** in Files to return to the drawing.

## Build

Install Rust with the `wasm32-unknown-unknown` target, Trunk, Python 3, and the `wasm-bindgen-cli` version pinned by `Cargo.lock`. From the source root run:

```sh
trunk build --config WebOS.Trunk.toml --release --locked
```

For the WebOS package, put the output of `dist/webos` in `native/`. Use
`web/workspace.mjs` as `index.mjs`. Include `web/workspace.css`,
`web/workspace-editor.mjs` and the matching WebOS
`assembly/viewer/craft-chat.mjs` together beside the entry. Keep the
source offer and notices accessible at the existing legal URLs.

The iframe and the parent Desktop share an origin. The bundled editor and worker load their integrity-checked gzip WASM assets through the browser's DecompressionStream API. The parent handles Files access and sends a save acknowledgement once the revision is confirmed. The embedded profile leaves the standalone build settings in `Trunk.toml` available.
