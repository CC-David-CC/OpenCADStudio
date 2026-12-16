# OpenCADStudio in WebOS

The CAD launcher opens the browser editor with its Rust drawing engine and the local drawing worker. Use **Open** to choose a DXF or DWG from My files. Save updates that drawing at its opened revision. Save As asks for a folder and creates a new drawing. If a drawing changed in Files while you were editing, use Save As to keep both versions.

The launcher uses the ordinary editor toolbar and command line. Each drawing tab keeps its own Files revision. Drawing sizes are subject to the WebOS Files limit. Desktop-only workflows are described in the [main readme](../README.md#desktop-or-web).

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

## Tiling and graphics

Use `ZOOMEXTENTS` to keep a single orthographic Model view fitted while
you resize or tile the window. Zooming or panning by hand keeps the view
you chose. After editing, enter `ZOOMEXTENTS` again to fit the new geometry.
A reopened drawing can recover this behavior when its saved view is
centered on the recorded drawing bounds with a small border. Paper layouts
and drawings with multiple viewports keep their own scales.

Select **Software rendering** in the status bar for graphics details and
troubleshooting. The command line also reports software rendering. If no
renderer is available, the editor shows an alert because it cannot draw.

## Build

Install Rust with the `wasm32-unknown-unknown` target, Trunk, Python 3, and the `wasm-bindgen-cli` version pinned by `Cargo.lock`. From the source root run:

```sh
trunk build --config WebOS.Trunk.toml --release --locked
```

Serve `dist/webos` alongside the WebOS mount and its stylesheet. The iframe and the parent Desktop share an origin. The bundled editor and worker load their integrity-checked gzip WASM assets through the browser's DecompressionStream API. The parent handles Files access and sends a save acknowledgement once the revision is confirmed. The embedded profile leaves the standalone build settings in `Trunk.toml` available.
