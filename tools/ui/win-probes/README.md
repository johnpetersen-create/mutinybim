# Windows UI Automation Probe Set & Findings Ledger

Dev-only, read-only measurement probes and findings ledger for issue
[`permitzip/mutinybim#3526`](https://github.com/permitzip/mutinybim/issues/3526)
(pre-driver evidence for slice 6 of `#3449`).

This folder is **never** imported by product code (`packages/`, `apps/`,
`services/`), adds **no** MCP tools, clicks nothing, and types nothing.

## Probes (`probes/`)

| Probe | Script | Question |
| --- | --- | --- |
| `W1` | `probes/W1-environment.ps1` | OS build, PowerShell/.NET runtime, DPI awareness, display scaling, UIA availability |
| `W2` | `probes/W2-showcase-tree-census.ps1` | UIA tree census on a Showcase browser window/sheet (control types, depth, name/automationId presence, tree-build timing) |
| `W3` | `probes/W3-offered-patterns.ps1` | Which UIA patterns (`InvokePattern`, `ValuePattern`, `SelectionItemPattern`, `ExpandCollapsePattern`, `ScrollPattern`, etc.) are advertised per control type |
| `W4` | `probes/W4-background-invoke-probe.ps1` | Foreground/focus state and interactive pattern readiness without stealing focus or clicking/typing |
| `W5` | `probes/W5-elevation-check.ps1` | Current process integrity/elevation vs target window UIPI boundary |

## Running on a Windows session

1. Open the local Showcase (`npm run demo` → `http://127.0.0.1:<port>/m/showcase-demo?view=plan`) in a Windows desktop browser.
2. Run each script from PowerShell in your own session. By default each probe writes raw JSON under `%TEMP%\mutinybim-win-probes\*.raw.json` (never commit `*.raw.json`).
3. Pass every raw capture through `redactWindowsProbeCapture` and `assertNoUnredactedPersonalData` in `probe-corpus.ts`.
4. Generate a normalized twin with `normalizeProbeCapture` so re-runs on the same OS diff empty and real UIA drift shows up cleanly.
5. Validate the capture manifest with `validateProbeRunManifest` (missing, empty, invalid, or placeholder captures fail closed).
6. Record measured observations in `ledger.json` and validate with `validateFindingsLedger`.
