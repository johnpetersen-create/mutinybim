---
name: feature-qc
description: "Use when finishing a feature. Live MCP, Showcase, UI QC."
version: 1.0.0
author: permitzip
license: Apache-2.0
metadata:
  hermes:
    tags: ["qc", "verification", "mcp", "showcase", "screenshots", "ui", "end-to-end"]
    related_skills: ["kernel-lens", "three-apples", "bedrock", "mutinybim-engine-dev"]
---

# End-to-End Feature QC (`/feature-qc`)

## When to Use

Invoke `/feature-qc` once implementation and unit tests pass and the local dev server is ready, **before** asking the user to review on localhost or opening a PR. Never fake or simulate any step below.

## Mandatory QC Gates

### 1. Branch & Live Server Freshness Check
- Verify `git log HEAD..origin/main` so you know if the worktree is behind `main` before handing off for localhost review.
- When running QC alongside another active agent or host server, start `bim-devserver` on a non-standard port using `BIM_DEV_PORT=<port>` (e.g. `BIM_DEV_PORT=3099 node scripts/devserver.mjs showcase` — `PORT` is ignored and silently binds `3095`) so default port `3095` and other sessions stay untouched.
- Confirm the running dev server actually serves **this branch's build**: `bim-devserver` does not hot-reload, and lazily imported panels/viewer modules are code-split into `/dist/chunks/*.js` (referenced via `import("./chunks/...")` in `/dist/app.js`), so check newly added symbols/testids across both `/dist/app.js` and `/dist/chunks/*.js` (or `/opt/tmp/mutinybim-editor-demo/`).

### 2. Real Live MCP & Script-API End-to-End Proof (No Simulation)
- Connect a dedicated real `mutinybim-mcp` server (`--http --port <mcp-port> --approve auto --model-server ws://127.0.0.1:<port>/sync --model showcase-demo`) to the live running dev server — never substitute an in-memory mock, and pass `--approve auto` for headless JSON-RPC clients that lack MCP elicitation (otherwise `bim_apply_output` returns `not_approved`). Keep any other running MCP server untouched on its own port.
- Confirm default core MCP tools stay within budget (`<= 10`).
- **Future-agent discoverability sweep:** call `bim_script_reference({ search })` with 8–12 natural queries a future agent would write to discover every new capability (materials, assets, commands, calcs, views, options). Declare every new type referenced in `packages/bim-script/src/reference-entries.ts` verbatim in `packages/bim-script/src/reference.ts` (field names must match kernel types exactly), re-run `npm run docs`, and verify `packages/bim-script/__tests__/reference-declarations*.test.ts`.
- **Full script round-trip:** execute real `@permitzip/bim-script` code through `bim_run_script` -> `bim_apply_output` -> fresh `bim_query_elements` / `bim_model_summary` read-back covering every new API method. Remember `packages/bim-script-runner/src/addons.ts` loads `FIRST_PARTY_ADDONS` via `installFirstPartyPacks()` without calling `installFirstPartyAddOns()`, so any first-party default registry must also be wired there (or contributed via a pack extension point) or isolated script child processes will see an empty registry.

### 3. Showcase & Sheets Visibility Proof
- Confirm the feature is seeded and clearly evident in the Showcase project (3D elements, saved views, schedules, and sheets wherever applicable).
- Check that default and saved 3D views, phases, and 3D crop boxes actually show the full feature rather than hiding or slicing it off: after seeding later-phase buildings outside the initial footprint, refit or disable `cropBox3d` (`set_3d_crop_box` with `fit: "model", enabled: false, show: false`) so earlier crop cages do not clip new buildings or blank their dedicated 3D views.
- Audit 3D site layering and Showcase unification (single source of truth): never stack a flat turf slab above a graded `proposed` TIN that already carries a turf PBR material (embed paving, sidewalks, and mulch beds into the graded TIN via downward thickness instead), keep off-site surrounding massing outlines strictly outside the developed parcel bounds so context blocks never overlap project buildings, snap site-placed structures (manholes, trees, pads) to `querySurfaceElevation` rather than hardcoded offsets, and attach new 3D visuals/materials onto the real scheduled parts and continuous runs instead of layering parallel decorative copies beside them.
- Open affected Showcase sheets in the browser and inspect them visually to confirm clean rendering with zero regressions.

### 4. Real Browser Visual & Interactive QC (1440x900)
- Open the live dev server in a real headless or local browser at standard laptop width (`1440x900`) and record all `pageerror` and `console.error` events (target: zero).
- **UI unification & chrome budget:** measure bounding boxes of top and bottom bar controls at `1440x900` — verify zero horizontal overflow or off-screen clipping (cap long-label status-bar `SelectTrigger` widths such as `max-w-36` so trailing triggers stay inside `1440px`), zero duplicate controls, and clean unification with existing popovers/panels/dialogs rather than tacking on extra pills. Keep bottom-bar popovers height-capped with `overflow-hidden` on `PopoverContent` (`sideOffset` + `collisionPadding`) and an explicit `max-h-[min(60vh,480px)] overflow-y-auto` inner scroll container — an unbounded `ScrollArea` bleeds past the popover border over the status bar on 900px-tall screens. For scrollable modals (especially tabbed dialogs), give `DialogContent` an explicit bounded height (e.g. `h-[min(85vh,760px)]`, not just `max-h-[...]`), propagate `flex min-h-0 flex-1 flex-col overflow-hidden` through every wrapper and `<TabsContent>`, and use a native `min-h-0 flex-1 overflow-y-auto` scroll container instead of Radix `<ScrollArea>` so overflow scrolls cleanly. Verify zero raw HTML form controls (`<button>`, `<input>`, `<select>`, `<textarea>`) in `packages/bim-editor`.
- **Exercise every interactive path and prove real visual/state deltas (no dead controls):** wait for `"Connected. All changes saved"` before clicking model-gated triggers or capturing initial 3D screenshots — clicking earlier silently no-ops while `model` is still syncing and screenshots catch the loading splash. Click every new trigger, tab, filter, select preset, switch, slider, popover, dialog, and camera/walk mode, and verify each control produces an actual rendered or state delta (test lighting/time-of-day inside enclosed windowless rooms as well as exteriors) — a click that merely avoids throwing misses silent URI/key mismatches rejected by allowlists, dropped UI-to-viewer props, and async loaders constructed without their asset manager (permanently stuck on fallback primitives). When touching schedules or `DataGrid`, open a real schedule tab and assert `.mutiny-grid-scroller` bounding height (`>= 200px`) and rendered `.mutiny-grid-cell` count — never feed `ResizeObserver`-measured `clientHeight` back into a scroll container's outer `style.height`, because horizontal scrollbars shrink `clientHeight` every tick until the grid collapses blank. On every scrollable dialog, panel, or tab, launch the browser context with `reducedMotion: "reduce"` (so slow SwiftShader CSS `zoom-in-95` transitions do not swallow initial wheel input), move the pointer over an inner card/content area, and dispatch real `page.mouse.wheel(...)` events — verify `scrollHeight > clientHeight` and that `scrollTop` actually increases (a static screenshot of the top fold never proves a panel scrolls). When indexing or raycasting batched `THREE.InstancedMesh` solids for collision/picking, call `computeBoundingBox()` + `computeBoundingSphere()` and index each instance's transformed world AABB rather than `geometry.boundingBox` (a unit box at the origin).
- **Inspect every screenshot with vision (`vision_analyze`) and include inline proof:** save verified QC screenshots to a host-mounted workspace folder (e.g. `/workspace/.qc-shots/` -> `MEDIA:/Users/kenny/PermitZIP/.qc-shots/<file>.png`), capture close-up 3D views of new elements, open UI panels/dialogs, interactive before/after states, and affected sheets, and inspect every image with `vision_analyze` to catch clipping, bleed, placeholder previews, or overlapping geometry before finishing. Fix any defects found and re-screenshot.
- **No placeholder icon swatches for 3D visual-asset libraries:** when a catalog/library displays `.glb` or 3D assets without static `thumbnailUri` images, render real 3D mesh previews through a single shared offscreen `WebGLRenderer` + LRU cache (e.g. `renderVisualAssetThumbnail` in `@permitzip/bim-viewer-3d`), guarding `typeof globalThis.WebGLRenderingContext === "undefined"` before constructing `THREE.WebGLRenderer` so jsdom tests fall back cleanly without `getContext` errors. Confirm in QC screenshots that zero fallback swatches remain.

### 5. Docker Sandbox Environment Notes
- Never run `npm install` into shared macOS `node_modules`. For Linux ARM64 native addons needed by `bim-devserver` / `mutinybim-mcp` / Jest inside Docker, install exact matching versions into `/opt/esbuild-linux` (`@esbuild/linux-arm64@<ver>`, `@resvg/resvg-js-linux-arm64-gnu`, `lightningcss-linux-arm64-gnu`, `@tailwindcss/oxide-linux-arm64-gnu`) in one `npm install --no-save` command (a single-package reinstall prunes the others) with `ESBUILD_BINARY_PATH` and `NODE_PATH=/opt/esbuild-linux/node_modules`. If merging `origin/main` introduces new `@permitzip/*` workspace packages missing from shared `node_modules`, symlink them into `/opt/esbuild-linux/node_modules/@permitzip/<pkg>` so `NODE_PATH` resolves them without touching host `node_modules`.
- Run full-monorepo typecheck with `NODE_OPTIONS="--max-old-space-size=4608" npx tsc -p packages/tsconfig.bim.json --noEmit` — root `tsconfig.json` is for `tsx` only, and `6144` MB OOMs a 5 GB container.
- Drive `/opt/playwright/chromium-*` with `--use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader --ignore-gpu-blocklist --no-sandbox` for WebGL2 screenshots of localhost servers. When `page.screenshot()` stalls waiting on continuous SwiftShader WebGL2 repaints behind an open modal, capture via a CDP session (`cdp.send("Page.captureScreenshot", { format: "png" })`) instead.
- Stop all temporary dev/MCP processes started for QC before finishing: inspect `ps -ef` and kill lingering child `node`/`chrome` PIDs directly (`ps -ef | grep -E 'bim-devserver|mutinybim-mcp|chrome-linux-arm64' | grep -v grep | awk '{print $2}' | xargs -r kill`) — avoid `pkill -f` with matching strings, which kills the calling shell itself with exit 143, and note stopping a shell wrapper alone can leave child node servers holding ports.

## Required QC Report Block

- **What's new in this run vs. before:** plain-language summary of what visibly changed compared to `main` (concrete UI/3D behaviors the user will see on localhost — avoid relying on internal phase numbers) and an explicit note on any persistence boundary (e.g. code-registered vs. in-memory vs. Postgres-backed across projects)
- **Branch & server check:** current branch vs `origin/main` + verified bundle freshness
- **Real MCP discoverability & script proof:** tool count, search queries tested (hits/misses fixed), `bim_run_script` -> `bim_apply_output` -> read-back result
- **Showcase & sheets proof:** seeded Showcase elements/views/sheets verified
- **Visual & interactive proof (1440x900):** console/page errors (0), chrome/overflow check, interactive checks run, and screenshots inspected (with defects caught and fixed)
- **Localhost review command:** single copy-paste command starting with `cd` for the user's host review
