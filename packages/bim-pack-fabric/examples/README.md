# `@permitzip/bim-pack-fabric` examples

Synthetic cable-net form-finding examples using `fabric.force_density` (linear Force Density Method, Schek 1974). These are cable-net examples only — not a fabric membrane, and they say nothing about wind, material stretch, or cutting patterns.

## Run from the repository root

```bash
node node_modules/tsx/dist/cli.mjs packages/bim-pack-fabric/examples/run-example.ts
```

It runs two cases through MutinyBIM's real calc registry (`runPackCalc`):
1. A 4-corner hyperbolic-paraboloid saddle (`A1..A4` -> `C`, `q = 2 kN/m`), reporting the center position, all three components of each anchor pull vector, and nodal equilibrium residuals.
2. A tilted coplanar sail (`z = 0.25x + 0.5y`), demonstrating that `fabric.force_density` flags tilted flat nets as `planar: true` with a warning even though heights are unequal and equilibrium balances.

## One sail down to the ground

```bash
node node_modules/tsx/dist/cli.mjs packages/bim-pack-fabric/examples/sail-to-ground.ts
```

Prints the force on every mast foot, stay anchor and held corner, then moves one stay to the wrong side and prints why it's refused. Change the corners and run it again: a sail you know makes a good case.

## Interactive HTML toy

Zero external downloads, works by touch and mouse, all geometry in **metres** and forces in **kN**:
- [`sail-math.js`](sail-math.js): pure cable-net sail maths (`solveCableNet`, `checkEquilibrium`, `checkPlanarity`, `buildFourCornerSailNet`, `solveFourCornerSail`, `planeZForFourthCorner`) with zero DOM/canvas dependencies, exported as UMD (`globalThis.MutinyFabricSail` / `module.exports`) for direct reuse.
- [`sail-toy.html`](sail-toy.html): a single self-contained HTML file with `sail-math.js` embedded verbatim inside `<script id="sail-math">` (verified identical to standalone `sail-math.js` by `__tests__/sail-math.test.ts`), plus drawing and mouse/multi-touch controls. Open it directly anywhere with no server and no sibling files required.

The offline sail page embeds the shared MutinyBIM theme, buttons and inputs so it can open without a server.
To refresh the marked regions after changing the controls or theme, run
`npx tsx packages/bim-pack-fabric/examples/render-toy.ts` from the repository root.
