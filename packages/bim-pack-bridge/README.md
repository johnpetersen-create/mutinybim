# `@permitzip/bim-pack-bridge`

Standalone, opt-in MutinyBIM add-on for IFC 4.3 bridges and curved viaducts, built strictly on `@permitzip/bim-pack/runtime`.

## Opt in

```bash
MUTINYBIM_OPT_IN_ADDONS=@permitzip/bim-pack-bridge npm run mcp
```

Or seed the MutinyBIM Showcase with the curved 3-span viaduct and its check scenarios via `bridge.showcase_commands`:

```ts
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { addOnPack } from "@permitzip/bim-pack-bridge";

const model = createShowcaseDemoModel("bridge-showcase", { optIn: [addOnPack] });
```

## Script reads

| Read | Input | Output |
| --- | --- | --- |
| `bridge.summary` | `{}` | Concrete QTO, tendon steel mass, pile length, and element counts |
| `bridge.pile_schedule` | `{}` | `{ rows }` — design/as-built pile toes, lengths, volumes, and eccentricities |
| `bridge.bearing_schedule` | `{}` | `{ rows }` — bearing type, DOF, seating elevation, preset offset, movement limit and design load |
| `bridge.showcase_commands` | `{ levelId, idPrefix?, origin?, includeCheckScenarios? }` | `{ commands }` — builds the 3-span curved viaduct Showcase (and optional check scenarios) |

In each bearing row, `presetOffsetMm` is signed and `maxMovementMm` is the
positive limit used to check the absolute preset. Each field is `null` when
unspecified. Check the bearing data sheet for the guide axis, travel in each
direction and installation temperature before assessing available travel.

## Landwasser Viaduct

[Open the standalone alpine bridge example](examples/landwasser/README.md) to explore six masonry arches in the 3D editor or export IFC 4.3.

## Standalone CLI demo

Run the curved viaduct demo (clean baseline QTO + one-defect-at-a-time checks + optional IFC 4.3 export):

```bash
node node_modules/tsx/dist/cli.mjs packages/bim-pack-bridge/examples/run-demo.ts
```

See [`examples/README.md`](examples/README.md) for the full walkthrough.

> All demo models and example limits are synthetic drafting examples. Verify loads, material properties and foundation conditions against the site investigation and governing design criteria before use.
