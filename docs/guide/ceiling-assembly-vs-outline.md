# Distinguishing a ceiling assembly from an assumed outline

In an architectural model, a ceiling carries two independent pieces of
information:

1. **The ceiling assembly (type)** — *what* is built (tile material, thickness,
   suspension grid module, finish, or rating).
2. **The plan outline (instance geometry)** — *where* it extends in plan
   (`outline` and `holes`) and the resulting area (`ft²` / `m²`).

Knowing the assembly specification does **not** verify the plan boundary or the
ceiling quantity. This short worked note uses a synthetic ceiling (not a real
project or field survey) to show what each piece tells the reader and why an
assumed outline's area must never be presented as a measured quantity.

## Assembly vs. assumed outline

![Synthetic ceiling diagram contrasting known assembly CLG-ACT-2x4 with an assumed 24 ft by 16 ft plan outline that still needs field verification](images/ceiling-assembly-vs-outline.svg)

## Synthetic worked example

Suppose a synthetic tenant-improvement room uses a known ceiling assembly drawn
over a placeholder rectangle before a site walk:

- **Known ceiling assembly (`typeId`):** `CLG-ACT-2x4` — `5/8"` mineral-fiber
  acoustic tile in a `2'-0" × 4'-0"` exposed `15/16"` T-bar grid at `9'-0"` AFF.
- **Assumed plan outline (`outline`):** a `24'-0" × 16'-0"` rectangle sketched
  from nominal bay lines, with no field measurements of existing chases,
  bulkheads, or demising wall offsets.
- **Area calculated from the assumed polygon:** `24 × 16 = 384 ft²`
  (`35.67 m²`) — **assumed, not field-measured**.

| Question | Answered by the assembly (`CLG-ACT-2x4`)? | Answered by the assumed outline (`24' × 16'`)? | Verification status |
| --- | --- | --- | --- |
| What tile, thickness, and grid module are specified? | **Yes** (`5/8"` ACT on `2' × 4'` T-bar grid) | No | Known specification |
| What ceiling elevation is intended? | Often noted with the type or instance (`9'-0"` AFF) | No | Design intent |
| Where do the ceiling edges stop against partitions or soffits? | **No** | Placeholder only (`24' × 16'`) | **Needs field verification** |
| Are duct chases, column enclosures, or dropped bulkheads cut out (`holes`)? | **No** | Not yet surveyed | **Needs field verification** |
| Is `384 ft²` a measured ceiling quantity? | **No** | **No** — it is only the area of the assumed rectangle | **Assumed only — do not report as measured** |

## Why the distinction matters

When MutinyBIM evaluates `building.planArea` or populates a ceiling schedule,
it computes area directly from the ceiling's stored `outline` minus any
authored `holes`. The software cannot tell on its own whether that polygon came
from a laser scan, field dimensions, or a placeholder rectangle.

- **If field verification confirms a `6'-0" × 4'-0"` (`24 ft²`) duct chase
  cutout** inside the room, the assumed net area falls from `384 ft²`
  to **`360 ft²` (`33.45 m²`)**. Verify the outer boundary and all other
  openings before reporting a measured area. A fully internal chase adds
  `20 ft` of edge if all four sides receive trim. The assembly stays `CLG-ACT-2x4`.
- **If a demising partition sits `1'-0"` further in than assumed**, the ceiling
  footprint becomes `23'-0" × 16'-0"` (`368 ft²`), again without changing the
  assembly specification.

## How to read and label assumed ceilings cleanly

- **State both halves explicitly:** separate the *assembly specification*
  (`CLG-ACT-2x4`, `2'×4'` ACT on `15/16"` grid) from the *boundary basis*
  (`outline assumed from nominal grid — field verify before ordering or pricing`).
- **Keep assumed areas labeled as assumed:** until the perimeter walls,
  bulkheads, and cutouts (`holes`) are field-verified, treat the polygon area
  (`384 ft²`) as a placeholder extent rather than a measured takeoff.
- **Record what changed when verified:** once dimensions are confirmed in the
  field, update the ceiling `outline` and `holes` and note the verification
  basis (for example, in the script change note or project notes) so downstream
  readers know the extent is no longer assumed.

> **Scope note:** Documentation-only note on a synthetic ceiling. It does not
> add a new model field or change editor behavior.
