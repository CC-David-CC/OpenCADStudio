# OpenCADStudio in WebOS and browser QCodex 0.179

**21 December 2026 · Available on [ksu.codes](https://ksu.codes/).** Ask browser QCodex for OpenCADStudio by name. The browser provides five OpenCADStudio functions. A request that names a DXF can also offer the other editor’s tools. Each editor keeps its own connection. Choose **Open With… → OpenCADStudio** in Files. The default DXF editor is CADCraft.

## Signed test with a saved DXF

ARM64 QCodex 0.179.0 used Qwen4 on R730 and viewer `68b3a3382c01`. One ordinary-language request created a metric drawing, fitted the view and saved it to Files. Inspections showed two objects, one after undo, then two after redo. This took 253 seconds and 8,620 CC across 12 requests, including the chat title.

We downloaded the 111,261-byte file, checked the DXF independently and opened it from Files in a fresh browser without a model call. The drawing used millimetres. It contained one closed 80 × 50 rectangle and a circle of radius 10 centred at (50, 35). The downloaded bytes matched after close.

A separate chat used `mcp__opencadstudio__open` and `mcp__opencadstudio__inspect_drawing`. The model chose the two tools from a request in ordinary language. QCodex reported both shapes and their dimensions correctly. The file was byte-identical after inspection. The turn took 125 seconds and 6,704 CC across 4 requests. Times describe individual browser turns.

## Draw a panel in millimetres

In Files, a DXF normally opens in CADCraft. Choose **Open With… → OpenCADStudio** to work here. To start from scratch, use **New Drawing** in OpenCADStudio.

1. In the command field, enter `INSUNITS`, then `4`. Confirm each entry with **Enter**. Set millimetres before drawing. Changing insertion units leaves existing geometry at its original size.
2. Enter `RECTANG`, `#10,10` and `#90,60` separately. Enter `CIRCLE`, `#50,35` and `10`. Use `ZOOMEXTENTS` to fit the drawing.
3. Try **Ctrl+Z** and **Ctrl+Y**. On a narrow screen, tap **Command or coordinates** and enter `U`, then `REDO`. Use **Esc** to leave an unfinished command.
4. Use **Save DXF** below a wide drawing or **Save** beside the compact command field for a new DXF. Choose a fresh filename. Close the drawing and reopen it from Files with **Open With…**. Check for millimetres, one closed 80 × 50 polyline and one circle of radius 10.

If another window has changed the file, use **Save As** to preserve both versions. DWG editing uses the manual controls.

## Check the same task with QCodex

> In OpenCADStudio, create a drawing in millimetres. Draw a rectangle from (10, 10) to (90, 60) and a radius 10 circle at (50, 35). Undo and redo the circle. Fit the view and save a new Documents/StudioPanel.dxf. Reopen it in OpenCADStudio and check the units and both shapes.

The [five MCP definitions](../web/workspace-tools.json) use `mcp__opencadstudio`. CADCraft has separate tools and links even where the short names match.

| Function | Scope |
| --- | --- |
| `new_drawing` | Start a separate drawing in millimetres. The optional `metric` value can only be true. |
| `open` | Supply an exact DXF path relative to Files. |
| `inspect_drawing` | Read insertion units, object count and up to eight entities. Inspect again after manual edits. |
| `execute` | Use `rectang` with opposite absolute corners, `circle` with center and radius, `zoom` with mode `extents`, or `u` and `redo` for uninterrupted agent edits. |
| `save` | Give a fresh relative path for a new DXF or copy. Omit the path to update the linked file. |

Finish active commands and return to model space first. A confirmed save ends the link. Check Files after an uncertain save. If the link has expired, start a fresh request for the intended drawing.

## Build and checks

At `54dc67f8`, follow the [WebOS build](../web/WEBOS.md#build) with Rust, the wasm32 target, Trunk, Python and matching wasm-bindgen. Package the editor and worker together with [the workspace host](../web/workspace.mjs), [drawing adapter](../web/workspace-editor.mjs), stylesheet, [shared editor bridge](https://github.com/CC-David-CC/WebOS/blob/12f69a08059add02c2d55c896c86af15d8858b2f/assembly/viewer/craft-chat.mjs), source archive and notices. Keep [QCodex’s descriptor copy](https://github.com/CC-David-CC/webos-qcodex/blob/1e02122944d0be52568eac90230e95078f833d7c6c116ea99db30b36ea5e180b/opencadstudio-tools.json) identical to the app definitions. Desktop and Files supply the window and storage context.

[Isolated checks](https://github.com/CC-David-CC/WebOS/blob/12f69a08059add02c2d55c896c86af15d8858b2f/docs/browser-qcodex-179-review.md#opencadstudio-measured-dxf-workflow) exercised the measured DXF with Intel UHD 620 hardware and SwiftShader software rendering. Independent DXF inspection confirmed both entities. A separate user circle survived in a copy. A stale save was refused after a replacement with identical bytes.

The [keyboard](https://github.com/CC-David-CC/WebOS/blob/12f69a08059add02c2d55c896c86af15d8858b2f/docs/browser-qcodex-179-review.md#opencadstudio-keyboard-and-save-checks) and [first-launch checks](https://github.com/CC-David-CC/WebOS/blob/12f69a08059add02c2d55c896c86af15d8858b2f/docs/browser-qcodex-179-review.md#first-launch-in-opencadstudio) covered save focus, immediate typing after shortcuts, reopening and 390 px touch emulation at 3× scale. On software rendering, use the status indicator for details. In short landscape windows, recent commands and the navigation cube can obscure the drawing. Wait for history to fade or toggle `NAVVCUBE`.

The isolated tests used scripted calls and temporary storage. The signed checks above cover a real model, persistent storage and billing. Physical phone input and DWG automation remain outside those checks. Compare measurements between independent saves because timestamps and view settings can differ.
