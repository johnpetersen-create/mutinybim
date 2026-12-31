# `@permitzip/bim-pack-fabric`

Unofficial, opt-in MutinyBIM add-on (namespace `fabric`) for tensile structures. It finds the shape of a **cable net** by the linear Force Density Method (Schek 1974), then carries its pull down masts and stays to the ground.

- **Play with one first:** open [examples/sail-toy.html](examples/sail-toy.html) in a browser and drag a corner.
- **Where this is going, and where you could join in:** [TENSILE-STACK.md](TENSILE-STACK.md).

## What this is — and what it is not

This pack solves equilibrium shapes, branch tensions, 3D anchor pull vectors, nodal force residuals, and planarity for **pin-jointed cable nets** given fixed anchors, positive force densities ($q_e = T_e / L_e > 0$ in kN/m), and optional nodal loads (kN).

**It is a cable net found by force density. It is not a fabric membrane, and it says nothing about wind, stretch, or cutting patterns.**

- No biaxial membrane stiffness, warp/weft orthotropy, or wrinkling.
- No aerodynamic / wind pressure loading or snow ponding analysis.
- No elastic elongation, prestress relaxation, or compensated cutting patterns.
- No mast buckling, self-weight, load factors or footing design.
- Anchor pull vectors (`pull_on_anchor_kN`) are the forces the cable net puts **on** each anchor; reverse all three signs for the support reaction the anchor puts on the net.

## Contributions

| Kind | ID | Purpose |
| --- | --- | --- |
| Calc (`CALC_POINT`) | `fabric.force_density` | Equilibrium node positions (m), per-branch lengths & tensions (kN), 3D `pull_on_anchor_kN` vectors, independent nodal residuals, and `planar` flag |
| Calc (`CALC_POINT`) | `fabric.sail_to_ground` | A whole net for one named load case: each mast's compression, each stay's tension, and the force on every mast foot, stay anchor and held corner, checked for force and moment |
| Calc sheet (`CALC_SHEET_POINT`) | `fabric.sail_to_ground_calc` | The same, as a live block. A case it refuses prints the reason and no numbers |
| Chart source (`CHART_SOURCE_POINT`) | `fabric.sail_lines` | The sail, masts, stays and ground points as lines in plan or elevation, solved from the block that prints the numbers. Prints the load case under the drawing; a chart that reads two blocks is refused |
| Chart space (`CHART_SPACE_POINT`) | `fabric.sail_view` | The fixed window those lines are drawn in, in the model's own units |
| Calc sheet (`CALC_SHEET_POINT`) | `fabric.cable_net_calc` | Live structural calculation block executing `fabric.force_density` in metric (`m`, `kN`) or US (`ft`, `kip`) units; refuses bad input with no numbers |
| Pack read (`PACK_READ_POINT`) | `fabric.showcase_commands` | Builds opt-in Showcase sheet `FAB-001` comparing Saddle (3D curved) vs. Flat (level corners, flat warning) side by side, and `FAB-002`, one sail drawn and carried down to the ground |

## Limits it holds to

- Node IDs are kept as written. The calc refuses one with spaces before or after it, and the name `__proto__`.
- A net whose lengths, forces or sums overflow, or are lost to zero, is refused with the code `out_of_range`.
- Far from zero, stored positions are rounded: about 1e-9 m at a northing of 5,526,000 m, enough to miss the 1e-9 kN balance check. The solution's `local` holds the frame it was solved in, so replay the check there: `checkEquilibrium({ ...input, anchors_m: local.anchors_m }, local.free_m)`.

## From the sail to the ground

A mast is pinned at both ends and held by one or two stays, so nothing bends and statics is enough. One stay only holds a pull in its own plane; two spread stays hold one from any direction between them. Every corner needs a mast or a place in `held_corners`, and every force comes from the one `load_case` you name.

The table and each drawing print that case with an eight-character **case mark** made from the inputs, so two cases that share a name still read apart. Each ground force carries both. Join on its `id` (`foot/M1`, `stay/M1/2`, `held/A2`), never on its `label`.

`footingReaction(force, "service" | "strength")` turns a ground force into a reaction set for `struct.pad_footing_assembly` with `units: "si"`. You choose the level, because nothing here applies a load factor. The set's id is the place and the case mark, so one foot can hand over several cases. That calc takes ids up to 60 characters, which leaves about 46 for a mast's name, and needs at least one set of each level before it will finish a design.

## Opt in

```bash
MUTINYBIM_OPT_IN_ADDONS=@permitzip/bim-pack-fabric npm run mcp
```

Inside a MutinyBIM script on a model that pins `fabric`:

```ts
const res = ctx.calc({
  calc: "fabric.force_density",
  inputs: {
    anchors_m: {
      A1: [2, 2, 1],
      A2: [-2, 2, -1],
      A3: [-2, -2, 1],
      A4: [2, -2, -1],
    },
    branches: [
      { from: "A1", to: "C", q_kN_per_m: 2 },
      { from: "A2", to: "C", q_kN_per_m: 2 },
      { from: "A3", to: "C", q_kN_per_m: 2 },
      { from: "A4", to: "C", q_kN_per_m: 2 },
    ],
  },
});
```

## Examples

One sail down to the ground, and what happens when a stay is on the wrong side:

```bash
node node_modules/tsx/dist/cli.mjs packages/bim-pack-fabric/examples/sail-to-ground.ts
```

The standalone four-corner sail example from the repository root:

```bash
node node_modules/tsx/dist/cli.mjs packages/bim-pack-fabric/examples/run-example.ts
```

## Build a net and pass a reaction to a footing in BIMScript

With the fabric add-on enabled, search for `fabric.four_corner_net` and `fabric.footing_reaction`.
Both reads are pure and require no model data. Give the corners in perimeter order, in metres.

```ts
const net = ctx.read("fabric.four_corner_net", {
  corners_m: { A1: [3, 3, 4.5], A2: [-3, 3, 2.5], A3: [-3, -3, 4.5], A4: [3, -3, 2.5] },
  divisions: 6, q_inside_kN_per_m: 1, q_edge_kN_per_m: 6,
});
const result = ctx.calc({ calc: "fabric.force_density", inputs: net });
```

Use this net with masts and held corners in `fabric.sail_to_ground`.
For each ground force in the successful calculation's detail, call
`ctx.read("fabric.footing_reaction", { ground, level: "service" })`.
Choose `"strength"` for loads already factored for strength. The read keeps the case identifier
and horizontal forces, and splits the vertical force into compression and uplift, all in kN.
