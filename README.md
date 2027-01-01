# planegcs-sketch-editor

English · [简体中文](README.zh-CN.md)

**A browser-based 2D parametric sketch editor powered by PlaneGCS WebAssembly.** Draw a sketch, tell the editor which relationships to keep, and change dimensions without redrawing the geometry.

Use the editor to explore parametric sketching, prototype a 2D profile, or see how geometric constraints and named dimensions work together. Solving runs in the browser; no backend service or account is required.

**Live demo:** open <https://changyunhai.github.io/planegcs-sketch-editor/dist/index.html> directly in your browser to try the editor — no installation required.

## Features

- **Sketch geometry:** Draw points, connected line segments, rectangles, circles, and circular arcs. Create an arc from three points or from its center and endpoints.
- **Geometric constraints:** Keep points coincident, align points or segments horizontally or vertically, and constrain geometry to be parallel, perpendicular, tangent, concentric, or equal in length or radius. Reference the fixed sketch origin when positioning geometry.
- **Driving dimensions:** Control length, distance, angle, and radius with numbers or expressions such as `W / 2`. Editing a named parameter updates the dimensions that depend on it.
- **Direct editing:** Drag geometry while the solver respects its constraints. With endpoint snapping enabled, dropping a point onto another point can create a persistent coincidence constraint.
- **Readable sketches:** Move dimension labels without changing their values. Show or hide constraint markers and dimensions independently, and inspect relations and solve issues in the sidebar.
- **Local sketch files:** Save and reopen a sketch as JSON, including constraints, expressions, and dimension label positions. Undo and redo edits, and switch between English and Simplified Chinese.

## Run locally

Install **Node.js 24** and **pnpm 10**. Clone or download the repository, then run these commands from its root:

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open the address printed by Vite, normally [http://localhost:5173](http://localhost:5173).

## Try a parametric rectangle

1. Choose **Rectangle** and click two opposite corners on the canvas.
2. In **User Expressions**, create `W` with the formula `120`, then `H` with the formula `W / 2`.
3. Choose **Driving Dimension → Length**, select a horizontal edge, and apply `W`. Repeat on a vertical edge with `H`.
4. Change `W` in **User Expressions**. Both the width and height update, and the rectangle stays rectangular.
5. In **Select** mode, drag a dimension label to a clear spot. Use **Save JSON** to export the sketch and **Open** to restore it later.

Use the mouse wheel to zoom and right-drag to pan. A right-click or **Esc** cancels the current drawing step or tool. While drawing connected lines, the first right-click ends the chain; another exits the Line tool.

## File format and scope

The editor works on one 2D sketch at a time. Lengths use millimetres, and angle dimensions take degrees. The editor reads and writes its own [Sketch JSON v2 format](src/sketch.schema.json); it does not import CAD exchange formats or support 3D modelling or assemblies.

## Develop and contribute

The app uses React and TypeScript with Vite, Konva for the canvas, and [PlaneGCS](https://www.npmjs.com/package/@salusoft89/planegcs) for constraint solving.

```sh
pnpm test          # Run the tests against the PlaneGCS WebAssembly solver
pnpm build         # Type-check and build the app into dist
pnpm format:check  # Check formatting
```

To deploy the build, serve `dist/` from a static web server over HTTP(S). Configure the server to serve `.wasm` files as `application/wasm`.

For questions, bug reports, or feature ideas, open a GitHub issue. For a bug report, include the steps, the expected result, and a minimal sketch JSON file if you can share it. Pull requests are welcome.

- [Detailed editing and development reference (Chinese)](docs/editor-reference.zh-CN.md)
- [Architecture and data model (Chinese)](docs/architecture.md)

## License

The editor is licensed under the [MIT License](LICENSE). The `@salusoft89/planegcs` dependency remains under **LGPL-2.0-or-later**. Review the applicable third-party license requirements before distributing a build.
