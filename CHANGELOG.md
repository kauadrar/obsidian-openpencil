# Changelog

## [0.6.2-beta.9](https://github.com/kauadrar/obsidian-openpencil/compare/0.6.2-beta.8...0.6.2-beta.9) (2026-12-31)

Beta prerelease. Not the stable release; 0.6.1 remains the stable version.

### Features

* **performance:** the `.fig` parse worker and the ELK Arrange worker run off the main thread in Obsidian, with safe deadlines and fallbacks. Fixed an ELK worker crash when `exports` is undefined.
* **fonts:** CJK font fallback, including macOS `.ttc` files (Heiti, Hiragino Sans, Apple SD Gothic Neo), in the editor, Present and PNG export. The stored `fontName` is not changed.
* **export:** exporting SVG or JSX over an existing file now requires explicit `overwrite` confirmation. **Behavior change.**

### Bug Fixes

* **layout:** unconnected Flow and Tree layouts follow the TB or LR direction.
* **variables:** CONDITIONAL deleted-variable checks in propagate work for both scope forms.
* **connectors:** an empty-source propagate no longer wipes target links.
* **styles:** empty-style create and apply are protected.
* **undo:** fixed the O(n²) selection-panel recopy on undo and redo. A 500-layer undo went from about 18s to about 0.14s–0.6s. A 2,000-layer undo went from about 286s to about 2s.
* **tests:** connector roundtrip coverage added (connectors stay connectors through `.fig` save and reopen).

### Known limits for this beta

* 2,000-layer Arrange final write still blocks for about 3s, and undo about 2s.
* `find_nodes` type filter rejects `CONNECTOR`. Use `get_node` by ID instead.
* GUI QA was run on macOS only.
* Obsidian mobile device mode and the DevTools console were not checked.

## [0.6.2-beta.8](https://github.com/kauadrar/obsidian-openpencil/compare/0.6.2-beta.7...0.6.2-beta.8) (2026-12-30)

Beta prerelease. Not the stable release; 0.6.1 remains the stable version.

### Features

* **prototype:** `prototype_audit` and wire/interaction tools for prototype flows (spec 58). Batch prototype edits, cross-page links, enum support, propagation and variable-mode support.
* **present:** Present view with live reload, device presets and variable mode support (spec 59). MCP can drive the player.
* **variables:** tokens, variables, modes and `batch_bind_variables` (spec 60).
* **components:** components, variants, cross-file libraries and `NODE_ID_REPLACED` tracking across core and stdio tools (spec 61).
* **layout:** frames, layout, typography, `query_nodes` XPath diagnostics, `find_nodes` glob and paging, `get_node` compact/fields with typo hints, `resize_reflow`, and `batch_update` with atomic validation and a glyph checker (spec 62).
* **export:** export paths and roots boundary, `export_image` scale metadata and key handling, `export_frames` batch export, and `verify_screens` wired to the deterministic glyph checker (spec 63).

### Bug Fixes

* **mcp:** `rollback_transaction` records steps for the active transaction.
* **mcp:** `save_document` accepts `path` on both the schema and the handler, over HTTP and stdio.
* **mcp:** a read `TIMEOUT` is retried once.
* **mcp:** `list_recent_documents` includes open tabs.
* **mcp:** an offline `save_document` returns a no-op note.
* **mcp:** `NODE_ID_REPLACED` is reported by `get_node` and `set_text`.
* **mcp:** `spec62_*` tools dispatch correctly over stdio.
* **export:** nested `update_settings` calls that change `exportRoots` are refused.
* **export:** `verify_screens` glyph checks are deterministic (glyph checker runs through `prepareForExport`).

### Known limits for this beta

* Live QA ran on the test vault. Obsidian mobile device mode and the DevTools console were not checked.


## [0.6.2-beta.7](https://github.com/kauadrar/obsidian-openpencil/compare/0.6.2-beta.6...0.6.2-beta.7) (2026-12-30)

Beta prerelease. Not the stable release; 0.6.1 remains the stable version.

### Changes

* Removed the desktop Preview mode: its button, floating pill, pane menu item, shortcut (Cmd+Alt+Enter) and styles are gone. The read-only mobile preview is unchanged.

### Bug Fixes

* **present:** Present now fills the window. The Pages/Layers sidebar and the Design panel are hidden, the frame and the bottom control pill are centred, and the backdrop matches the theme (dark or light) unless the design sets its own background.
* **present:** the control pill is frosted in both themes, a short toast appears when a flow target is missing, and the leftover "Present" tooltip no longer overlaps the view.
* **mobile:** read-only Present works on phones and small windows. It has a larger touch button and a compact control pill that clears the safe area at the bottom. Mobile stays read-only: no editing, no Prototype tab, no link opening.

### Known limits for this beta

* Tests: 305 of 309 pass. The 4 failures are existing Playwright tests that need Chromium, which is not installed here.
* Live QA ran on `test_vault` in dark and light themes and at 390x844. Obsidian mobile device mode and the DevTools console were not checked on desktop.

## [0.6.2-beta.6](https://github.com/kauadrar/obsidian-openpencil/compare/0.6.2-beta.5...0.6.2-beta.6) (2026-12-30)

Beta prerelease. Not the stable release; 0.6.1 remains the stable version.

### Features

* **mcp:** expose the Prototype control as 18 `prototype_*` tools on the live endpoint and the stdio bridge (spec 55).
* **agent-edit:** highlight the parts an MCP agent edits, in Claude terracotta (`#d97757` dark, `#c45d3a` light), with a plain 1px border, a subtle halo, a dual shimmer and a small pulsing sparkle that scales with zoom (spec 56). The highlight is removed when idle and respects reduced-motion settings.
* **settings:** add an `MCP agent edit animation` toggle and an `MCP agent highlight color` picker, with Reset. Changes apply without restarting Obsidian.

### Bug Fixes

* **prototype:** the Device dropdown in the Prototype inspector shows `Custom (W×H)` and clears stale dimensions when you switch back to a preset.

### Known limits for this beta

* Tests: 301 of 305 pass. The 4 failures are existing Playwright tests that need Chromium, which is not installed in this environment.
* Live QA ran on `test_vault`. The canvas fill can lag one edit behind in the test harness, and the DevTools console was not checked.

## [0.6.2-beta.5](https://github.com/kauadrar/obsidian-openpencil/compare/0.6.2-beta.4...0.6.2-beta.5) (2026-12-30)

Beta prerelease. Not the stable release; 0.6.1 remains the stable version.

### Features

* **palette:** add an in-design Command Palette with fuzzy search across Pages, Edit, View, Object, Text and Arrange (spec 51). Open it with Mod+K (Cmd+K on Mac, Ctrl+K elsewhere). It stays closed while you type in a note or a text box.
* **preview:** add Preview mode (spec 52). Start it from the floating Preview button or Cmd+Alt+Enter (Ctrl+Alt+Enter on other systems). A floating pill shows play islands and Reset. Leave with Cmd+Alt+Enter, Escape or the close button.
* **prototype:** add Figma-style prototyping and presentation (spec 54). Switch between Design and Prototype with Shift+E. Create flow starting points, wires, triggers, actions and animations. Prototype links are saved with the design and survive a reopen. Present shows hotspot hints; R, backslash, Shift+0, Shift+1 and Esc control it.

### Bug Fixes

* **header:** align the play icons and fit the header at 1024 px and wider (spec 53).
* **menu:** fill the more-options menu with Obsidian file actions, a separator, Command palette, Preview or Leave preview, Save and Variables (spec 53).

### UI

* Custom styled dropdowns and checkboxes in the Prototype inspector and presentation controls, instead of raw system dropdowns.
* Hover and keyboard focus states on the new controls, in both dark and light themes.

### Dependencies

* Upgraded `@open-pencil/*` from 0.17.0 to 0.19.0, `obsidian` to 1.16.0, `vue`, `vite`, `@vitejs/plugin-vue`, `vue-tsc`, `ai`, `playwright`, `fflate` to 0.8.4, `@types/node` and the `@commitlint` packages. `typescript` stays at 6.0.3.

### Performance

* Keeps the 0.6.2-beta.4 scene and layout fixes.

### Known limits for this beta

* Known warning: a Worker SecurityError fallback message can appear when opening a .fig file. It existed before this beta.
* Not re-verified after the last change: the Back button in the Present toolbar, the 1366 and 1680 px layouts, and the Shift+0 and Shift+1 zoom steps.

## [0.6.2-beta.4](https://github.com/kauadrar/obsidian-openpencil/compare/0.6.2-beta.3...0.6.2-beta.4) (2026-12-29)

Beta prerelease. Not the stable release; 0.6.1 remains the stable version.

### Performance

* **canvas:** split the scene and overlay layers so the design is drawn in cached tiles (eee1801)
  * Large files open faster: the 16,827-node test file first paints in about 3.5 s (was 7.7 s); the 18,646-node file in about 4.8 s (was 10.6 s).
  * Panning and zooming are much smoother: zoom-to-fit pan drops to about 19 ms on the large test files (was 310 to 1,341 ms), and zoom updates are about 20 ms (was about 1.8 s).
  * Moving and undoing an edit takes about 17 to 24 ms (was about 90 to 120 ms).
  * Toggling rulers no longer redraws the whole design.
  * Measured on two real files with no visual or data loss.

### Bug Fixes

* **layout:** keep the layer tree inside the sidebar so scrolling to a layer cannot move the editor off screen (55396d2)
  * On large files, marquee selection, Shift+Right and layer scroll could push the whole editor thousands of pixels off screen. The layer list is now contained.

### Known limits for this beta

* Still slow on very large files: opening the full file parse takes about 1.3 s, the layer tree takes about 0.7 s to appear, and exporting takes about 1.2 s. These live in the shared SDK and are not changed in this beta.
* Occasional short stalls (tile flushes or shader compiles) can appear when zooming or selecting on the larger test file.

## [0.6.2-beta.3](https://github.com/kauadrar/obsidian-openpencil/compare/0.6.2-beta.2...0.6.2-beta.3) (2026-12-24)

Beta prerelease. Not the stable release; 0.6.1 remains the stable version.

### Bug Fixes

* **ui:** fit the icon popover, read the conflict in light theme, explain a refused replace (a9615c1)
  * Swap icon popover stays inside the Design panel in smaller windows and keeps its last result reachable above the status bar.
  * The variant conflict message is readable in light theme.
  * "Paste to replace" is disabled inside locked component instances, with a clear notice when its shortcut is used there. Main components and ordinary layers are unchanged.
* **ui:** align the colour opacity input, and guard the instance replace in Layers (7146d7e)
  * The colour opacity field matches the other fields in height, font size and corner radius.
  * The Layers panel guards the same instance replace.
  * The variant conflict message scrolls into view after Duplicate.
  * Faint X/Y/W/H labels are easier to read in light theme.
  * The plugin no longer logs a CORS error on reload.

### Known limits for this beta

* Deferred: W/H on a Hug frame undo step with snap-back; the generic "The editor did not apply this change" refusal text.
* Re-check on Windows: shared-style fill and stroke on a .fig file that has shared styles; the "Paste to replace" flow on a component instance child.

## [0.6.2-beta.2](https://github.com/kauadrar/obsidian-openpencil/compare/0.6.2-beta.1...0.6.2-beta.2) (2026-12-24)

Beta prerelease. Not the stable release; 0.6.1 remains the stable version.

### Bug Fixes

* **ui:** style the variables dialog fields and the style pickers, and polish the icon panel (e62a950)
  * Variables dialog: name, hex, mode, condition and Switch inputs match the dark theme; the hex field wraps above opacity; "+ Add mode" keeps its size.
  * Fill and Stroke shared style pickers: the select spans the full panel width; search appears only when there are more than 8 styles.
  * "Add min/max" select is readable in dark theme.
  * Icons: search is focused on open; Escape closes the panel and clears the query without clearing the selection; previews use the panel text colour; empty and no-match messages; long names wrap.
  * Text: "Truncate" and "Direction" selects take full-width rows.
  * Export: "Nothing to export" is muted grey; real failures stay red.
* **icons:** prompt while the swap search is empty, and name a variant conflict by its values (acd14c4)
  * Duplicate-variant conflict reads "2 variants share Size=Small" without repeating the name.

### Known limits for this beta

* Re-check on Windows: shared-style fill and stroke on a .fig file that has shared styles; the "The editor did not apply this change" scroll-into-view case; "Paste to replace" on a component instance child.

## [0.6.2-beta.1](https://github.com/kauadrar/obsidian-openpencil/compare/0.6.1...0.6.2-beta.1) (2026-12-24)


### Bug Fixes

* **appearance:** show Pass through on every layer, and surface the shared style pickers (spec 42) ([275558c](https://github.com/kauadrar/obsidian-openpencil/commit/275558c19f48bd9c5b419f23cc9960e7f217dc57))
* **canvas:** select a layer the marquee partly covers (spec 50) ([97b9e04](https://github.com/kauadrar/obsidian-openpencil/commit/97b9e04e0843973ea20abc2bd5be86317bb6f69d))
* **ci:** assert the font picker on any platform, not just macOS ([2936185](https://github.com/kauadrar/obsidian-openpencil/commit/2936185ade9d163fc2568395f6075b492e102567))
* **components:** open the behaviour list, show new variant values and wrap conflicts (spec 40) ([92b5b5c](https://github.com/kauadrar/obsidian-openpencil/commit/92b5b5cc8fd8d10ca2a3316148d5b926774a6fe2))
* **export:** start a row at 2x, centre the preview and keep the empty case quiet (spec 43) ([2b9c5d1](https://github.com/kauadrar/obsidian-openpencil/commit/2b9c5d19de09c8106096c6b028a6a28ea834a90a))
* **fonts:** list the fonts installed on this computer, and say so when they cannot be read (spec 49) ([eb83eef](https://github.com/kauadrar/obsidian-openpencil/commit/eb83eef5c3dbd37f4f29c08431197a4755b1493a))
* **fonts:** read only font metadata and cache it, so opening a design is not held up (spec 49) ([baca495](https://github.com/kauadrar/obsidian-openpencil/commit/baca4951ce81c32560a760726564f781284ed26f))
* **icons:** anchor the swap panel, and style the icon section (spec 44) ([586c44b](https://github.com/kauadrar/obsidian-openpencil/commit/586c44bcc3bcd26ef6635f905d0f4c8ea09e4e3a))
* **layout:** keep the frame size on Grid, and lay out the guide and track fields (spec 41) ([56b1708](https://github.com/kauadrar/obsidian-openpencil/commit/56b17088d04998392d41323076db76471b83411c))
* **layout:** widen the grid track and spacing fields, and clear the status bar (spec 41) ([f92dc4b](https://github.com/kauadrar/obsidian-openpencil/commit/f92dc4ba754a1a50ab210cd835b5f2a8df2f3b13))
* **paste:** disable Paste to replace without a selection, and widen Optical size (spec 46) ([27ed65d](https://github.com/kauadrar/obsidian-openpencil/commit/27ed65dd4b712fbdb3734bd0cdf70a758232c9fc))
* **variables:** load the component styles and rebuild the dialog layout (spec 39) ([33a6aee](https://github.com/kauadrar/obsidian-openpencil/commit/33a6aee87bba00988177bb91d6f98dff89c048be))
* **variables:** show full hex, pin the Name column and stop the status jump (spec 39) ([b0caa9e](https://github.com/kauadrar/obsidian-openpencil/commit/b0caa9e6dad57b3593c6deb45543e600e62fc8f7))


### Chores

* prepare test release 0.6.2-beta.1 ([2390cfb](https://github.com/kauadrar/obsidian-openpencil/commit/2390cfb7ed5edfc6865ac977e1c82b8bb0330470))

## [0.6.1](https://github.com/kauadrar/obsidian-openpencil/compare/0.6.0...0.6.1) (2026-12-21)


### Bug Fixes

* **menu:** add paste and properties items to the context menu (spec 46) ([e7b87b6](https://github.com/kauadrar/obsidian-openpencil/commit/e7b87b6fb01791136a8ea56c09ed0d95a654dab2))
* **rename:** style the batch rename dialog for Obsidian themes (spec 47) ([362b313](https://github.com/kauadrar/obsidian-openpencil/commit/362b313dd1f9ba6b8d3b92d17a2e00b45478e5ba))

## [0.6.0](https://github.com/kauadrar/obsidian-openpencil/compare/0.5.5...0.6.0) (2026-12-21)


### Features

* **components:** add variants, slots and behaviour authoring (spec 40) ([9bdcbed](https://github.com/kauadrar/obsidian-openpencil/commit/9bdcbed1211354c59269b0f877b6b8f453c28cd6))
* **export:** zip several exports and add a collapsed preview (spec 43) ([c697b58](https://github.com/kauadrar/obsidian-openpencil/commit/c697b58cb198c2ceb03d11dbfcaf0dd96cae8ad5))
* **icon:** add the Icon section (spec 44) ([fffb749](https://github.com/kauadrar/obsidian-openpencil/commit/fffb7497327cd2f66896d683c55572a855015248))
* **layout:** add grid tracks and layout guides (spec 41) ([4c7bb37](https://github.com/kauadrar/obsidian-openpencil/commit/4c7bb3763f039c0777c78d94444aea940345d325))
* **paint:** add fill blend, shared style pickers and selection limit (spec 42) ([fc2e9f7](https://github.com/kauadrar/obsidian-openpencil/commit/fc2e9f7dd8f59e06fb95cb0a18b14c3ab19e0212))
* **panel:** add corner smoothing, shape counts and text details (spec 45) ([daff7c6](https://github.com/kauadrar/obsidian-openpencil/commit/daff7c67037782fffdea02b00143e3afc5096648))
* **rename:** add batch rename for several layers (spec 47) ([9ede1a9](https://github.com/kauadrar/obsidian-openpencil/commit/9ede1a98e9e418518dbf7d9064d2b293fb094d8a))
* **variables:** add the Variables dialog (spec 39) ([3801170](https://github.com/kauadrar/obsidian-openpencil/commit/3801170bcc11c2446a4f10f550e9bb8c257746d9))


### Bug Fixes

* **paste:** make paste here, replace and properties behave as specified (spec 46) ([2e3c729](https://github.com/kauadrar/obsidian-openpencil/commit/2e3c729911e4dad12ea54dbb4c225ccccd55430d))
* **stdio:** a core tool's error result is a failure ([4bbc294](https://github.com/kauadrar/obsidian-openpencil/commit/4bbc294da2392c659b7ea346abb56ec04f44ef72))

## [0.5.5](https://github.com/kauadrar/obsidian-openpencil/compare/0.5.4...0.5.5) (2026-12-19)


### Bug Fixes

* **ci:** a missing browser no longer hangs the test run ([e8a81ae](https://github.com/kauadrar/obsidian-openpencil/commit/e8a81aef53c7e0948bbe7eca69f2fbc87c2f5751))
* **stdio:** a new .pen starts from a blank pen.dev template ([eecac87](https://github.com/kauadrar/obsidian-openpencil/commit/eecac8778cabe979d8dafc94a57daa33699660e9))
* **stdio:** drop the blank .pen template and its path argument ([da5cf87](https://github.com/kauadrar/obsidian-openpencil/commit/da5cf87ca3f69349f5b9ddc54a92562ed469ee73))
* **stdio:** live core tools return their own output, not a wrapped reply ([7bf17ee](https://github.com/kauadrar/obsidian-openpencil/commit/7bf17ee77850a4397dcc417bada9ce249b476da7))
* **stdio:** refuse to create a .pen the core cannot write ([203c137](https://github.com/kauadrar/obsidian-openpencil/commit/203c13752e6413365ad2d0532c1144e19afa5b83))
* **stdio:** refuse to create a .pen, and say why an empty export has no image ([4fbdc5f](https://github.com/kauadrar/obsidian-openpencil/commit/4fbdc5f6b7d806b6e165c518cb1c3c7ef0f4c8a2))

## [0.5.4](https://github.com/kauadrar/obsidian-openpencil/compare/0.5.3...0.5.4) (2026-12-19)


### Bug Fixes

* **mcp:** list_recent_documents returns the declared files key ([d786152](https://github.com/kauadrar/obsidian-openpencil/commit/d786152dbdd76c881b8ec2bb624e5f0342982605))
* **plugin:** create_document strips the vault folder from absolute paths ([d5f710d](https://github.com/kauadrar/obsidian-openpencil/commit/d5f710d40cc69390de96d35ce3386a130683a781))
* **stdio:** export_image rasterises closed files with the core renderer ([d16d426](https://github.com/kauadrar/obsidian-openpencil/commit/d16d4269be687e081a487d0d4ead7d9137dccdba))
* **stdio:** export_image works on the open editor and the headless path ([62dc31c](https://github.com/kauadrar/obsidian-openpencil/commit/62dc31c0e13de40a2e551d90ca77104126e19466))
* **stdio:** open_document opens the tab, and never reports success closed ([1864bb9](https://github.com/kauadrar/obsidian-openpencil/commit/1864bb952a71a17ca65d4c17cf9f37f58a86c49c))

## [0.5.3](https://github.com/kauadrar/obsidian-openpencil/compare/0.5.2...0.5.3) (2026-11-29)


### Bug Fixes

* **stdio:** document files work anywhere in the vault, on disk ([69099ef](https://github.com/kauadrar/obsidian-openpencil/commit/69099ef774b53a4e1e765d61d992814ab91538a0))
* **stdio:** run requests in arrival order ([cbaee8c](https://github.com/kauadrar/obsidian-openpencil/commit/cbaee8c612efae9baeb3885b4366d6e4a7d8b0ec))

## [0.5.2](https://github.com/kauadrar/obsidian-openpencil/compare/0.5.1...0.5.2) (2026-11-29)


### Bug Fixes

* **stdio:** send the document with live calls, so the plugin can find it ([5963106](https://github.com/kauadrar/obsidian-openpencil/commit/5963106b0163714f0fb556e5a75d9d1c62c720a1))

## [0.5.1](https://github.com/kauadrar/obsidian-openpencil/compare/0.5.0...0.5.1) (2026-11-29)


### Bug Fixes

* **install:** ship the stdio MCP files inside main.js so BRAT installs get bin/ ([9968966](https://github.com/kauadrar/obsidian-openpencil/commit/996896625ef34ee26afc6f8d691d87f768a3c192))

## [0.5.0](https://github.com/kauadrar/obsidian-openpencil/compare/0.4.1...0.5.0) (2026-11-29)


### Features

* **mcp:** build the client config for the stdio bridge ([35a29b8](https://github.com/kauadrar/obsidian-openpencil/commit/35a29b8fafa8976f661c5eea600c7c1e664a9e5c))
* **mcp:** remove the auth token from the server, settings and snippet ([602a6ac](https://github.com/kauadrar/obsidian-openpencil/commit/602a6ac585c0a69c0ef99d4ec10b441e3e662c77))
* **mcp:** the client config needs only the bin path; README covers connecting ([efb6416](https://github.com/kauadrar/obsidian-openpencil/commit/efb6416699c9c8e9c25a89dd59009ed93313430e))
* **settings:** selectable client config for the stdio bridge ([ff0b73c](https://github.com/kauadrar/obsidian-openpencil/commit/ff0b73c427061ac19fbcb3d278e3bc6bf54e3319))
* **settings:** update port description to include --port option for MCP server ([480f2a3](https://github.com/kauadrar/obsidian-openpencil/commit/480f2a36a9cd68a18f0a31f8db40eb414c68a3d0))
* **stdio:** find the vault and port from the plugin folder; --port optional ([7c40bcc](https://github.com/kauadrar/obsidian-openpencil/commit/7c40bcce7059d7bc20d763e21727dfb1d716ff53))
* **stdio:** routing and disk helpers for the stdio MCP bridge ([b3e20c7](https://github.com/kauadrar/obsidian-openpencil/commit/b3e20c70b48155a5d9bf797da9c25873184f7653))
* **stdio:** the stdio MCP bin, live or from disk, with no auth header ([d847a30](https://github.com/kauadrar/obsidian-openpencil/commit/d847a303ebbce31524e27c428513e5d0200ee6cf))


### Bug Fixes

* **settings:** copy the config snippet inside the click gesture ([9b53cbe](https://github.com/kauadrar/obsidian-openpencil/commit/9b53cbe06cad4a767471b0f5dcce1ab1cd825b6c))
* **settings:** let a drag select part of the client config snippet ([efa7093](https://github.com/kauadrar/obsidian-openpencil/commit/efa7093b83eac43fc30c026f43d7a296dd411036))
* **stdio:** find design files from the vault, and make Copy reliable ([21c4f8f](https://github.com/kauadrar/obsidian-openpencil/commit/21c4f8f091d09d8ba0c6abc0d2af6931be9803b5))
* **stdio:** open a real MCP session to the plugin for live calls ([85491f3](https://github.com/kauadrar/obsidian-openpencil/commit/85491f3f2a81de72d938b48c26bbd37e82484c1b))
* **stdio:** ship css-tree's runtime data beside the bin, so it runs with no node_modules ([0024545](https://github.com/kauadrar/obsidian-openpencil/commit/0024545ad9646cae50721534d9d7efc134b25192))

## [0.4.1](https://github.com/kauadrar/obsidian-openpencil/compare/0.4.0...0.4.1) (2026-11-24)


### Features

* **android:** load editor chunks as blob URLs in dependency order ([5482a46](https://github.com/kauadrar/obsidian-openpencil/commit/5482a464f8cb66e37984ba87340f80ca8e99bdbe))
* **android:** load the editor through blob URLs on Android ([4fe0bae](https://github.com/kauadrar/obsidian-openpencil/commit/4fe0bae21b071f24a2de888cbc52f22f9970f7b6))


### Bug Fixes

* **android:** report an Android editor load failure with its detail ([89bac62](https://github.com/kauadrar/obsidian-openpencil/commit/89bac62763589e8940f07358ca5b4a3734c63a9f))
* **android:** stop the blank editor view by running the editor without workers ([3c1b1bd](https://github.com/kauadrar/obsidian-openpencil/commit/3c1b1bd302e43824bc2383862e023a382a83cc69))
* **mobile:** block new design, place and the other edit commands ([c9229a2](https://github.com/kauadrar/obsidian-openpencil/commit/c9229a26c59a5265da36e9dff959513d9e851c2d))
* **mobile:** block save as .fig on mobile ([04365c4](https://github.com/kauadrar/obsidian-openpencil/commit/04365c4a7cfc831d7e0c13fdec22f02e98d54d4f))
* **mobile:** make the mobile editor read-only so no edit action can run ([751a66a](https://github.com/kauadrar/obsidian-openpencil/commit/751a66a439085edd1f6e71bb5618110252dc86bc))


### Chores

* release 0.4.1 ([b8a81bb](https://github.com/kauadrar/obsidian-openpencil/commit/b8a81bb9e87c0d64ec03c5420604fff7d7b15c30))

## 0.4.0 highlights

* **Android: the editor doesn't open designs yet.** Android's WebView blocks the editor's files, so the plugin now shows a clear notice instead of failing silently. Desktop and iOS work. A fix is planned for a later release.
* **Colour picker:** stays open when a fill changes tab, so the gradient controls and "Add gradient stop" work.
* **Known limitations:** Insert icon needs an internet connection; offline, it shows a note instead of results.

## [0.4.0](https://github.com/kauadrar/obsidian-openpencil/compare/0.3.0...0.4.0) (2026-11-23)


### Features

* **android:** tell Android users the editor can't open designs yet ([750982c](https://github.com/kauadrar/obsidian-openpencil/commit/750982c2e5000c7ef1f967ad734f370c5ad9db1b))


### Bug Fixes

* **fills:** keep the colour picker mounted when a fill changes tab ([3f1c2be](https://github.com/kauadrar/obsidian-openpencil/commit/3f1c2be4be3e45ed64002f126b9b8ba267065bab))

## 0.3.0 highlights

* **iOS (beta):** a read-only preview on iPhone and iPad. Pan with one finger, pinch to zoom, double-tap to fit, and switch pages from the top-left button. It never changes your file. Android is not verified yet.
* **Variables:** bind number and colour fields to variables; the page's Variables section manages them, with modes.
* **Assets tab:** components grouped by page with real thumbnails; drag or insert them with **+**.
* **Layers:** Shift-click to select a range; click a selected layer to rename it.
* **Components:** Properties on main components (Text, Boolean, Instance swap), plus instance overrides and variants. Cmd/Ctrl+Z now undoes a Boolean override tick.
* **Frame presets:** pick a preset for a selected frame, or from the list while the Frame tool is active.
* **Effects:** drop, inner, layer and background blur; blend mode; show-behind; bindable shadow values.
* **Insert icon:** search Iconify icons from the toolbar and detach icons. **Iconify needs a connection**; offline, the search shows no results. Turn it off under **Iconify import**.
* **Export scale:** type any scale, or pick a preset. A scale of 0 clamps to 0.01.
* **Fonts:** the picker shows BUNDLED and system fonts. Google Fonts and Fontsource listings are not available yet.
* **In-plugin MCP server** for desktop Obsidian, loaded only when needed.

Fixes found while testing this release: the colour picker stays open when a fill changes tab.

## [0.3.0](https://github.com/kauadrar/obsidian-openpencil/compare/0.2.0...0.3.0) (2026-11-23)


### Features

* add in-plugin MCP server for desktop Obsidian ([7ce2576](https://github.com/kauadrar/obsidian-openpencil/commit/7ce25760ab50506d67b5520945d8a091ccb6b49e))
* add in-plugin MCP server for desktop Obsidian ([dd5e516](https://github.com/kauadrar/obsidian-openpencil/commit/dd5e516b3fe6fe9b2d7d5812210d1c1e662b68e1))
* add mobile diagnostics Notice and touch layer-tools fallback ([92f9532](https://github.com/kauadrar/obsidian-openpencil/commit/92f953239d61c7f89b548b60c9bdabd23ee04bf4))
* add mobile preview page switcher sheet ([ce86eac](https://github.com/kauadrar/obsidian-openpencil/commit/ce86eac86ac84df065a44b31110deac63482c90c))
* **assets:** add an Assets tab with drag and + insert ([7cabaf3](https://github.com/kauadrar/obsidian-openpencil/commit/7cabaf3ac572dc1c5a14c58fc8a9229e4a179452))
* **assets:** collect and group local components by page ([ca8b26a](https://github.com/kauadrar/obsidian-openpencil/commit/ca8b26a03d86148195ddf4438c0c9daa1f3a0085))
* **assets:** render component thumbnails through the PNG export path ([cc478ad](https://github.com/kauadrar/obsidian-openpencil/commit/cc478adf3192fa94bb338e3ce8ce50774b5d3057))
* **assets:** show real component thumbnails in Assets rows ([ce5b909](https://github.com/kauadrar/obsidian-openpencil/commit/ce5b909e73593550653a8c44dfe86fc8f96edb66))
* **components:** add a properties section to main components and sets ([55b7277](https://github.com/kauadrar/obsidian-openpencil/commit/55b7277a1e040d4af3c0c817736aeb48b083f71f))
* **components:** pure helpers for property authoring and overrides ([c6908d9](https://github.com/kauadrar/obsidian-openpencil/commit/c6908d9439525bc21811c477f1bf4c85c7126dd1))
* **components:** show overrides and variants on component instances ([bb75d9a](https://github.com/kauadrar/obsidian-openpencil/commit/bb75d9a173abc60bd6877cef2f12bddd84155325))
* **design-panel:** bind number and colour fields to variables ([55d4d14](https://github.com/kauadrar/obsidian-openpencil/commit/55d4d1463cbbd9aed185457eec637eb9ffc7d183))
* **effects:** add blend mode, show-behind and bindable shadow values ([8ce7ef7](https://github.com/kauadrar/obsidian-openpencil/commit/8ce7ef76e0b170c5963635dd54c0a6723c46a988))
* **effects:** pure helpers for shadow and blur effect controls ([af77a26](https://github.com/kauadrar/obsidian-openpencil/commit/af77a26d9c6e0b6650ff0b607cb73c017e57a3e6))
* **export:** free-text export scale with presets ([d6a9e1f](https://github.com/kauadrar/obsidian-openpencil/commit/d6a9e1fbe751640015b4a0954b566c2cd3526252))
* **frames:** add a frame preset select for a selected frame ([9642d83](https://github.com/kauadrar/obsidian-openpencil/commit/9642d83f280c6b108ac856a60f35d480e2fcab4d))
* **frames:** add frame preset table and resize matching ([88d6e90](https://github.com/kauadrar/obsidian-openpencil/commit/88d6e90fba5881e433e90afa56dd2be638fd3540))
* **frames:** show a frame presets list while the Frame tool is active ([96f5385](https://github.com/kauadrar/obsidian-openpencil/commit/96f538590c7d6af3fbeb1bfdff4a4b7f4ffe25d5))
* **icons:** add an Insert icon popover and a Detach icon menu entry ([0ba08c9](https://github.com/kauadrar/obsidian-openpencil/commit/0ba08c9ff87fa807303e3e2b68f4fca20c9b6d50))
* **icons:** hide emoji sets from Insert icon results and the set filter ([69242e3](https://github.com/kauadrar/obsidian-openpencil/commit/69242e3872079587aaa6667cfa26fd1698161ec8))
* **layers:** shift-click selects a range; click a selected row to rename ([8f411ca](https://github.com/kauadrar/obsidian-openpencil/commit/8f411ca7d5a6424cf9af21c0bfe61d36a58c9256))
* lazy-load MCP server and enable mobile manifest (Phase 1) ([a57b8e0](https://github.com/kauadrar/obsidian-openpencil/commit/a57b8e0ce8afacecfd32af8be49c56d50be19383))
* mobile read-only preview & lazy-loaded MCP (Phase 1) ([5e0e807](https://github.com/kauadrar/obsidian-openpencil/commit/5e0e807031627b28ce3328f24da93c2ed75857c1))
* mobile read-only preview mode with touch pan/pinch/double-tap ([b5fb7cb](https://github.com/kauadrar/obsidian-openpencil/commit/b5fb7cb9ba9f85acea6aa30ede5ec073e5bdb766))
* **settings:** add an Iconify import setting, on by default ([5235a02](https://github.com/kauadrar/obsidian-openpencil/commit/5235a021a674f84a69db7ae6e323d80196dc96ca))
* **toolbar:** mark the current tool in flyouts and show shortcuts ([03c3add](https://github.com/kauadrar/obsidian-openpencil/commit/03c3add9ceca5dedb9e81bcf4645bdb55eb0ed13))
* **typography:** font picker source badges (BUNDLED, system) ([25ed344](https://github.com/kauadrar/obsidian-openpencil/commit/25ed34406889468645cebf4813ea39fdce9078bc))
* **variables:** group local variables by collection for pickers ([1b1b25b](https://github.com/kauadrar/obsidian-openpencil/commit/1b1b25b820c9523e1d801ce4a517a8f668be876e))


### Bug Fixes

* clear dirty state and autosave timer on close_document discard ([adef99e](https://github.com/kauadrar/obsidian-openpencil/commit/adef99e0df2f5e3f4cd6f25d41a8b9893be7623d))
* collapse grid to 1-column full-bleed canvas in mobile preview and refit on resize ([6573408](https://github.com/kauadrar/obsidian-openpencil/commit/657340821fce23b09bde4b438ee9ef6e37722652))
* **components:** add instance swap properties on the first other component ([bc2cf53](https://github.com/kauadrar/obsidian-openpencil/commit/bc2cf5343c65d3d2830be3dc54ffdbd82b4e7a43))
* **components:** pick a component default for instance swap properties ([3201be6](https://github.com/kauadrar/obsidian-openpencil/commit/3201be6107b421604a941c9b0b75200ba48ba2f1))
* **components:** undo a boolean override tick with Cmd/Ctrl+Z ([122cb37](https://github.com/kauadrar/obsidian-openpencil/commit/122cb37c0d04f2ca6c4bf0b32a86298608568e0f))
* **design-panel:** anchor the Apply variable list to its field ([876339c](https://github.com/kauadrar/obsidian-openpencil/commit/876339c98d711cf7522ceb4edd4e503f3d9c44e6))
* **effects:** show a reopened layer blur as Layer blur ([89a7982](https://github.com/kauadrar/obsidian-openpencil/commit/89a7982f5744169d0800f5bf5da1ccbbf3dbb7e8))
* explicit headless undo error, close_document unsaved guard, and headless write log ([d2bbb1e](https://github.com/kauadrar/obsidian-openpencil/commit/d2bbb1ee3c62ce22a18ba7f4445b8a01cefcaf46))
* **export:** clamp an export scale of 0 to 0.01 ([62908fa](https://github.com/kauadrar/obsidian-openpencil/commit/62908fa93dd72bd19d9836ab42c5fb93b25b4ac0))
* **export:** show the scale presets as a select that applies at once ([981b273](https://github.com/kauadrar/obsidian-openpencil/commit/981b2738294a49b8d14458801bdefe85a8662f5d))
* **icons:** decide Iconify reachability by probing it, not the set list ([fe1d555](https://github.com/kauadrar/obsidian-openpencil/commit/fe1d55556f10b663c758a7e330e5ca082ccd950d))
* **icons:** hide icon results when Iconify is unreachable ([21671ee](https://github.com/kauadrar/obsidian-openpencil/commit/21671eef99352eb1838106501644d92f3ae3654d))
* import MCP registration directly to avoid node:os in editor bundle ([70adae8](https://github.com/kauadrar/obsidian-openpencil/commit/70adae8ce90d4785819358080cdb26869b07e3a0))
* register 3 vault doc tools without mcpRoot and add live MCP smoke script ([0ff4b48](https://github.com/kauadrar/obsidian-openpencil/commit/0ff4b48ff4b64bf848a06718c29dc439f715e901))
* replace mobile page bottom sheet with top-left dropdown popover ([d6faa2e](https://github.com/kauadrar/obsidian-openpencil/commit/d6faa2e587fbc05bf94d82602733675273d8035b))
* resolve B6 undo/redo, B7 http type, B8 guards, and vault doc behaviors ([eb16d17](https://github.com/kauadrar/obsidian-openpencil/commit/eb16d170cb777f4ace38632606d7ecb9f286627f))
* resolve MCP tool dispatch, Buffer shim, and 12 document tools ([a0eb6bc](https://github.com/kauadrar/obsidian-openpencil/commit/a0eb6bc2f0f4ba7c2d2109b5b14d26e8c53801e2))
* **smoke:** pass settings wrapper to update_settings in smoke-mcp.mjs ([bf9d3f2](https://github.com/kauadrar/obsidian-openpencil/commit/bf9d3f27489be95a181e65fec8760eb6b7b8a672))
* **smoke:** run all MCP smoke steps before reporting failures ([c965f8b](https://github.com/kauadrar/obsidian-openpencil/commit/c965f8ba46dddcf004a1843259769692dbea27ab))
* **smoke:** run undo-reverts-edit while document is open ([05ad7a6](https://github.com/kauadrar/obsidian-openpencil/commit/05ad7a6bc82248d66797b99601d6e8685385f10e))
* **typography:** give the font picker its local font access and keep bundled fonts ([6562bcc](https://github.com/kauadrar/obsidian-openpencil/commit/6562bccfe5ce9832faa96db11bb665112535d8c0))
* **typography:** remove GOOGLE and FONTSOURCE font badges ([bf87ec7](https://github.com/kauadrar/obsidian-openpencil/commit/bf87ec7d9446bd66291dd1ae2646076eb828f04d))
* uniform swatch ring and auto-width icon-btn for text labels ([bb79a9c](https://github.com/kauadrar/obsidian-openpencil/commit/bb79a9c07a8818ef21b85c809eec44fd3cd4abf4))

## 0.2.0 highlights

* **Design panel** on the right of the editor: position and size with min/max and aspect lock, constraints, auto layout, fills, strokes, blend mode, corner radii, typography, effects, export.
* **Context menus** on the canvas and layers, and **keyboard shortcuts**, including a zoom menu with presets.
* **Obsidian commands** in the command palette, including **Place…** for images and SVGs from your vault.
* **Drop to place** images, SVGs and `.fig` files on the canvas.
* **Pages** can be renamed, deleted, reordered and divided.
* **Export to vault** with stable filenames; re-exporting overwrites the file.
* **Embeds** show `.fig` thumbnails in Reading view and Live Preview.
* **New design** from a folder's right-click menu, and a **settings tab** for snapping and zoom speed.
* Unchanged: `.pen` is still saved only through **Save as .fig** unless OpenPencil can write `.pen`. Keep backups of Figma files.

## [0.2.0](https://github.com/kauadrar/obsidian-openpencil/compare/0.1.0...0.2.0) (2026-11-23)


### Features

* add a Design panel on the right of the editor ([31f6e27](https://github.com/kauadrar/obsidian-openpencil/commit/31f6e27417a4d8afd3af70e56b6864ccea421b2c))
* add an Auto layout section to the Design panel ([0ff4d14](https://github.com/kauadrar/obsidian-openpencil/commit/0ff4d142358cd09f55e915e4e4a45734c142cbd9))
* add an Effects section to the Design panel ([2a58cd1](https://github.com/kauadrar/obsidian-openpencil/commit/2a58cd114f201efeeff2d56502a821e397384dba))
* add an Export section to the Design panel ([665207b](https://github.com/kauadrar/obsidian-openpencil/commit/665207b447340cd100b83049fa836c49f2bf3cc6))
* **appearance:** add 19-mode blend dropdown and independent corner radii ([7ef5723](https://github.com/kauadrar/obsidian-openpencil/commit/7ef5723f9c8f6b8cafebc7315c56b7cbc2187fbf))
* **color-picker:** add 240px popover with SV, sliders, eyedropper, and RGB/HSL/HSB/OkHCL ([a5b97a5](https://github.com/kauadrar/obsidian-openpencil/commit/a5b97a5f85ca3b28efe17ecdeb767e4a39765885))
* **commands:** register editor and app commands in Obsidian command palette ([6fbff7c](https://github.com/kauadrar/obsidian-openpencil/commit/6fbff7caf194e62637bd8214e7e80c2e6a5056a3))
* **constraints:** add constraints pin diagram and axis selects ([8464a58](https://github.com/kauadrar/obsidian-openpencil/commit/8464a589dd05495d3e45e10b4ea8c2f0ff9b6c7a))
* **constraints:** apply child constraints on panel W/H edits ([975fb5c](https://github.com/kauadrar/obsidian-openpencil/commit/975fb5cffb8a06a300a80e6270285c8b2dc055b0))
* **editor:** add canvas and layer context menu ([cba6b3f](https://github.com/kauadrar/obsidian-openpencil/commit/cba6b3f7a6eaf09724f1a3c41133df8f6d06819f))
* **editor:** add canvas file drop and Place… command ([7725b3f](https://github.com/kauadrar/obsidian-openpencil/commit/7725b3f97c10339e0644bea9d87f1ca7ce296313))
* **editor:** add Copy as SVG and Copy as PNG to context menu ([b434d98](https://github.com/kauadrar/obsidian-openpencil/commit/b434d985b9bf52bc23da92469553d9816241fc7e))
* **editor:** add missing canvas keyboard shortcuts ([006e6f8](https://github.com/kauadrar/obsidian-openpencil/commit/006e6f8cce62c2e9d996ca3aa5f94998c700a23c))
* **editor:** add page rename, delete, reorder, and dividers ([1f90690](https://github.com/kauadrar/obsidian-openpencil/commit/1f90690bb9a4ee48fa433507d8fb23f2b8c3814c))
* **editor:** add zoom menu popover with presets, input, and view toggles ([d594c8c](https://github.com/kauadrar/obsidian-openpencil/commit/d594c8ce51f7432b1247706e742872e8d6325331))
* **embeds:** render .fig thumbnails in reading view and live preview ([c36100f](https://github.com/kauadrar/obsidian-openpencil/commit/c36100fe1278381b9d9e84290aeea15035125f1b))
* **explorer:** add New design to folder context menu ([13e828d](https://github.com/kauadrar/obsidian-openpencil/commit/13e828d17b779f4e8eca58749b9f5aff3d6a72ba))
* **export:** write stable vault filenames and overwrite on re-export ([f260250](https://github.com/kauadrar/obsidian-openpencil/commit/f260250de712ed999a4d70214e93b76ffae22d85))
* **fills:** add Solid, Gradient, and Image fill tabs with canvas handles and adjustments ([214c445](https://github.com/kauadrar/obsidian-openpencil/commit/214c44524e171c1901753df7580e05055cc163c0))
* follow OpenPencil's own write support instead of hardcoding .pen as read-only ([6fa2f5b](https://github.com/kauadrar/obsidian-openpencil/commit/6fa2f5b6922646d81e5e44de7a0897b4a83859fb))
* give the editor shell OpenPencil's layout and look ([0b0cc79](https://github.com/kauadrar/obsidian-openpencil/commit/0b0cc79674066f14d69637526e864e18a087d66c))
* **header,mask:** add editable layer name, type switcher, component/mask actions, and mask section ([0dd9887](https://github.com/kauadrar/obsidian-openpencil/commit/0dd98874f459e7bb1b1306d3151f29e842f1ed89))
* hide the Comment tool from the toolbar ([0bf3ffd](https://github.com/kauadrar/obsidian-openpencil/commit/0bf3ffda90f50f029f5532d2ed6921474cdfb315))
* **layout:** add dimensions, min/max, aspect lock, text resizing, and auto-layout extras ([33cac0f](https://github.com/kauadrar/obsidian-openpencil/commit/33cac0fa222092d2992ad65054d450eeb2413477))
* **panel:** add flips, clip content, booleans, arrange menu, and multi-selection ([f738215](https://github.com/kauadrar/obsidian-openpencil/commit/f738215586f3a047be74ed9becb60ea0bc742cb0))
* **settings:** add PluginSettingTab for snapping and zoom speed ([ab072be](https://github.com/kauadrar/obsidian-openpencil/commit/ab072beb8abd34fcd3f96ba4a3d2dab9faf74a4a))
* **stroke:** support non-solid paints, stroke settings popover, and per-side weights ([b8f4799](https://github.com/kauadrar/obsidian-openpencil/commit/b8f4799e759b55340b2a8828a1f2668d9da292f4))
* **typography:** add searchable font picker, vertical align, B/I/U/S, and text case ([39233d9](https://github.com/kauadrar/obsidian-openpencil/commit/39233d9f7a0338d0d26219b06a76220d3c5b667a))


### Bug Fixes

* **color-picker:** bind OkHCL Chroma and Lightness gradient styles directly ([f14c41a](https://github.com/kauadrar/obsidian-openpencil/commit/f14c41a471932b41d5f42956821ee33ed4213810))
* **color-picker:** fix SV/hue/alpha updates, gradients, Esc eyedropper, OkHCL sync, and layout ([2d1ab3d](https://github.com/kauadrar/obsidian-openpencil/commit/2d1ab3d83bc0e5e46e62adf9703a204f989feba6))
* **constraints:** enlarge pin hit areas for reliable clicking ([ebca1a3](https://github.com/kauadrar/obsidian-openpencil/commit/ebca1a382097a1eee882e7996a2b76eaae3f9113))
* **constraints:** reset obsidian button min-size and z-index on pins ([8973631](https://github.com/kauadrar/obsidian-openpencil/commit/8973631e43abf70e20507925345703907f575051))
* **constraints:** use div role=button for pins to avoid obsidian button styles ([da8ef49](https://github.com/kauadrar/obsidian-openpencil/commit/da8ef498dd1b471727025329ac0a18b3db264b60))
* disable the Comment tool and its C key, not only its toolbar button ([ee082d9](https://github.com/kauadrar/obsidian-openpencil/commit/ee082d9bcd45ad4b1843a1c2209e53371aae80a7))
* **editor:** fix Cut execution, live Hide/Lock labels, and menu shortcut spacing ([7434280](https://github.com/kauadrar/obsidian-openpencil/commit/74342804a17a987065c776ffdf717b420dcf7713))
* **editor:** use selectionLabelMenu for Hide/Show and Lock/Unlock labels ([2f3cd83](https://github.com/kauadrar/obsidian-openpencil/commit/2f3cd8306846275a5d1f5e0a0666074578b33d6c))
* **embeds:** replace async Obsidian file-embed cards in Reading View and Live Preview ([361f979](https://github.com/kauadrar/obsidian-openpencil/commit/361f979675bba91ef30bdaee5d61962a2b820aad))
* **fills:** keep popover open on gradient handle drag and fix stop position/opacity scale ([09028d6](https://github.com/kauadrar/obsidian-openpencil/commit/09028d67d65bff9c72cf25b8aa9f397dfd285e9d))
* **fills:** unwrap PointerDownOutsideEvent in keepOpen for gradient handles ([aa620c2](https://github.com/kauadrar/obsidian-openpencil/commit/aa620c28a37d3a257bed8f8801ee08b7ba28ddb6))
* keep the toolbar inside narrow canvases and the panel header above host overlays ([d083eed](https://github.com/kauadrar/obsidian-openpencil/commit/d083eed6b97024c71f8519412a745aec1cb2a03f))
* keep the zoom pill clear of the vertical ruler ([273ec0a](https://github.com/kauadrar/obsidian-openpencil/commit/273ec0aa1f15fea3d195eec39e7f39fed2a1d5e9))
* let ruler guides be dragged out of the rulers ([09b7ba3](https://github.com/kauadrar/obsidian-openpencil/commit/09b7ba331c9602ce08591074bb5679cbde3252b6))
* move the zoom percentage to the canvas bottom-left, away from other plugins' status overlays ([5899574](https://github.com/kauadrar/obsidian-openpencil/commit/58995747993ddac6b684cf75607c65abb508741b))
* save .fig files inside Obsidian, and stop squashing the page color field ([ed351a2](https://github.com/kauadrar/obsidian-openpencil/commit/ed351a2d317c4dca3c2842f87265b5e8c063d5ae))
* **stroke:** treat Dash 0 as solid stroke ([c9626d9](https://github.com/kauadrar/obsidian-openpencil/commit/c9626d9075169a5d4995c18d1dd5111f9486679c))
* **typography:** only list bundled Inter when local fonts are not loaded ([bcfc32e](https://github.com/kauadrar/obsidian-openpencil/commit/bcfc32e5d38bea300bf0d4fe9909e1363f914794))
