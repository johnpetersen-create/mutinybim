# Separating stair upper arrival evidence from lower support

`checkStairArrival` (and its script wrapper `checks.stairArrival` / lint rule `architecture.stair_arrival`) checks **only** whether a stair's upper exit meets its bound upper arrival slab (`architecture.arrival_slab`) in plan and elevation. It does **not** prove that the stair's foot or stringers have structural support below.

## Worked example

An 18-riser straight stair (`17 × 280 mm = 4760 mm` run, `1000 mm` wide) runs from `L1` (`0 mm`) to `L2` (`3000 mm`). The stair is bound to upper arrival slab `slab` on `L2` (`top = 3000 mm`, flush opening edge at `x = 4760 mm`). The separate slab `lower-support-slab` overlaps the stair foot in plan. Its top at `L0` is **400 mm below the foot**. Check lower bearing separately.

| Scenario | Upper arrival (`checkStairArrival`, `tol = 0 mm`) | `architecture.stair_arrival` findings | What the model shows |
| --- | --- | --- | --- |
| **1. Baseline** (`L0 = -400 mm`, `lower-support-slab` under foot) | `status: "valid"`, `slabId: "slab"`, `point: (4760, 0)`, `arrivalMm: 3000`, `slabTopMm: 3000`, `uncoveredWidthMm: 0` | `0` | 400 mm vertical gap below the foot |
| **2. Lower datum varied** (`L0` dropped to `-900 mm`, `lower-support-slab` shifted away) | Unchanged (`status: "valid"`, identical fields) | `0` | Lower slab clear of the foot in plan |
| **3. Lower slab and datum deleted** (`lower-support-slab` and `L0` deleted) | Unchanged (`status: "valid"`, identical fields) | `0` | No lower slab in the model |
| **4. Contrast — base level `L1` absent** | `status: "unknown"` (`Cannot resolve the stair levels, run, width or tolerance.`) | `1` (`subject: "unknown"`) | Stair height datum itself missing |
| **5. Contrast — bound upper `slab` deleted** | `status: "missing"` (`The named arrival slab is missing.`) | `1` (`subject: "missing"`) | Upper arrival target missing |

## What this means when reviewing a model

- A `valid` result from `checks.stairArrival(ctx, stairId)` proves **upper exit contact** against the named upper slab within the configured tolerance.
- Missing lower support (no lower slab, footing, or bearing datum under the stair foot) will **not** fail `architecture.stair_arrival` — verify lower bearing/support separately rather than treating a passing upper-arrival check as proof of structural support.
- See the [`stair-arrival`](../reference/examples.md#check-a-stair-at-its-upper-slab) example for inspecting and repairing an upper arrival gap in a script.
