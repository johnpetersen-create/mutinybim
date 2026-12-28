# `@permitzip/bim-pack-rail`

Standalone, opt-in MutinyBIM add-on for IFC 4.3 railways, 25 kV AC electrification, signaling, and kinematic structure-gauge clearance, built strictly on `@permitzip/bim-pack/runtime`.

## Opt in

```bash
MUTINYBIM_OPT_IN_ADDONS=@permitzip/bim-pack-bridge,@permitzip/bim-pack-rail npm run mcp
```

Or seed the MutinyBIM Showcase with both the curved viaduct and the 360 m electrified railway corridor via `rail.showcase_commands` (pinning `@permitzip/bim-pack-bridge` alongside `@permitzip/bim-pack-rail` so `bridge.create_alignment` is available):

```ts
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { addOnPack as BRIDGE } from "@permitzip/bim-pack-bridge";
import { addOnPack as RAIL } from "@permitzip/bim-pack-rail";

const model = createShowcaseDemoModel("rail-showcase", { optIn: [BRIDGE, RAIL] });
```

## Script reads

| Read | Input | Output |
| --- | --- | --- |
| `rail.summary` | `{}` | Track-km, rail steel tonnage, sleepers, ballast, OLE wire length, and asset counts |
| `rail.track_schedule` | `{}` | `{ rows }` — gauge, rail profile, track form, speed, length, and QTO per track corridor |
| `rail.ole_schedule` | `{}` | `{ rows }` — OLE mast type, voltage, chainage, lateral offset, and asset ID |
| `rail.showcase_commands` | `{ levelId, idPrefix?, origin?, includeCheckScenarios? }` | `{ commands }` — builds the 360 m curved electrified corridor Showcase (and optional check scenarios) |

## Landwasser railway

[Explore the standalone rail example](examples/LANDWASSER.md) with metre-gauge track, overhead lines and a stationary train on the Landwasser Viaduct.

## Standalone CLI demo

Run the curved railway corridor demo (clean baseline QTO + one-defect-at-a-time checks including cross-discipline overbridge clearance + optional IFC 4.3 export):

```bash
node node_modules/tsx/dist/cli.mjs packages/bim-pack-rail/examples/run-demo.ts
```

See [`examples/README.md`](examples/README.md) for the full walkthrough.

> All demo models and example limits are synthetic drafting examples. Verify operating speeds, cant and clearance limits against the infrastructure manager’s requirements before use.

### Imported sleepers and clearances

An individual `IfcTrackElement` classified as `SLEEPER` with a complete mesh or a single perpendicular polygonal extrusion keeps its own body and identity. The rail summary reports these occurrences in `individualSleeperCount`. The `totalSleepers` field remains the sum of corridor estimates. The two counts may describe the same track.

A modeled `IfcVirtualElement` classified as `CLEARANCE` needs a positioning alignment and the gauge dimensions, station limits and sample spacing written by this pack. The importer compares the supplied mesh with a fresh sweep before enabling clearance checks. Incomplete evidence or a different triangulation can leave a clearance linked. Ordinary virtual space boundaries are excluded.

### Rail asset stations

Turnouts, masts and signaling equipment export their marks and design properties. A station is restored only when the linear placement references the axis of a unique positioning alignment, lies in range, has no longitudinal offset, and agrees with the resolved origin within 0.1 mm. A mark alone never establishes chainage. Imported meshes remain fixed geometry. A matching station does not make a fixed mesh movable.
