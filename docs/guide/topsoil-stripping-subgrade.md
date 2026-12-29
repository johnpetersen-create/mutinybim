# Topsoil stripping and subgrade excavation without double-counting

When earthwork happens in two stages — first stripping topsoil, then excavating
down to subgrade — each cut volume depends on **which two surfaces** you
compare. Comparing both stages against the original existing ground counts the
topsoil strip twice.

This worked guide uses a synthetic **10 m × 10 m (`100 m²`)** pad (not a real
project or permit set) to show the surface pairs, the hand check, how
`civil.surface_cut_fill` (`cutFillBetween` in `@permitzip/bim-pack-civil`)
reports them, and why you must verify plan coverage before trusting a total.

## Cross-section sketch

![Synthetic 10 m by 10 m cross-section showing ExistingGround at EL 100.00 m, StrippedSurface at EL 99.80 m (20 bank m³), and SubgradeDesign at EL 99.30 m (50 bank m³)](images/topsoil-stripping-subgrade.svg)

```text
  Plan footprint: 10.00 m × 10.00 m = 100.00 m² (full overlap)

  EL 100.00 m  ══════════════════════════════  ExistingGround   (id: gs-existingground)
       ▲  0.20 m   Stage 1: Topsoil strip       = 100 m² × 0.20 m = 20 bank m³
       ▼
  EL  99.80 m  ──────────────────────────────  StrippedSurface  (id: gs-strippedsurface)
       ▲
       │  0.50 m   Stage 2: Subgrade cut        = 100 m² × 0.50 m = 50 bank m³
       ▼
  EL  99.30 m  ══════════════════════════════  SubgradeDesign   (id: gs-subgradedesign)

  Total bank cut = 20 + 50 = 70 bank m³  (NOT 20 + 70 = 90 bank m³)
```

## Surface pairs and worked table

All three synthetic TIN surfaces cover the same flat `10 m × 10 m` area
(`100.00 m²`) in metres from the same vertical datum:

- **`gs-existingground`** (`ExistingGround`, role `existing`): flat at **`EL 100.00 m`**
- **`gs-strippedsurface`** (`StrippedSurface`, intermediate horizon): flat at **`EL 99.80 m`** (`0.20 m` below existing ground)
- **`gs-subgradedesign`** (`SubgradeDesign`, role `proposed`): flat at **`EL 99.30 m`** (`0.50 m` below stripped surface; `0.70 m` below existing ground)

In `civil.surface_cut_fill` (`cutFillBetween`), Δz is **`proposed − existing`**
over the plan overlap area: negative Δz is **cut**, positive Δz is **fill**,
and **net = fill − cut**.

| Comparison | Base (`existingId`) | Target (`proposedId`) | Depth Δz (m) | Overlap area (m²) | Cut (bank m³) | Cut (bank yd³) | Role in total |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Stage 1: Topsoil strip | `gs-existingground` (`EL 100.00 m`) | `gs-strippedsurface` (`EL 99.80 m`) | `−0.20` | `100.00` | **`20.00`** | `26.159` | Add once |
| Stage 2: Subgrade excavation | `gs-strippedsurface` (`EL 99.80 m`) | `gs-subgradedesign` (`EL 99.30 m`) | `−0.50` | `100.00` | **`50.00`** | `65.398` | Add once |
| **Chained total (Stage 1 + Stage 2)** | `gs-existingground` → `gs-strippedsurface` → `gs-subgradedesign` | — | `−0.70` | `100.00` | **`70.00`** | **`91.557`** | **Correct total** |
| Independent check (direct) | `gs-existingground` (`EL 100.00 m`) | `gs-subgradedesign` (`EL 99.30 m`) | `−0.70` | `100.00` | **`70.00`** | `91.557` | Cross-check only (do not add to Stage 1) |

> **Note on intermediate surface roles in `civil.surface_cut_fill`:** When
> `gs-strippedsurface` is imported with role `proposed` and passed as
> `existingId` in Stage 2 (`gs-strippedsurface` → `gs-subgradedesign`),
> `civil.surface_cut_fill` computes the exact `50.00 m³` cut and emits a
> warning: `"StrippedSurface is marked proposed ground, but this calc treats it
> as the existing surface."` That warning is expected when chaining an
> intermediate stripped horizon as the base datum for subgrade excavation —
> always check the declared surface IDs in both arguments.

## Reproducible hand calculation

Because all three surfaces are flat over the same `10 m × 10 m` rectangle, each
prismoidal triangle has constant Δz across its three corners (`V = A · (Δz₁ + Δz₂ + Δz₃) / 3 = A · Δz`):

1. **Plan area:**
   $$A = 10\text{ m} \times 10\text{ m} = 100\text{ m}^2$$
2. **Stage 1 — Topsoil strip (`gs-existingground` → `gs-strippedsurface`):**
   $$V_{\text{strip}} = 100\text{ m}^2 \times (100.00 - 99.80)\text{ m} = 100 \times 0.20 = \mathbf{20\text{ bank m}^3}$$
3. **Stage 2 — Subgrade excavation (`gs-strippedsurface` → `gs-subgradedesign`):**
   $$V_{\text{subgrade}} = 100\text{ m}^2 \times (99.80 - 99.30)\text{ m} = 100 \times 0.50 = \mathbf{50\text{ bank m}^3}$$
4. **Total cut (chained):**
   $$V_{\text{total}} = V_{\text{strip}} + V_{\text{subgrade}} = 20 + 50 = \mathbf{70\text{ bank m}^3}$$
5. **Independent check (`gs-existingground` → `gs-subgradedesign`):**
   $$V_{\text{direct}} = 100\text{ m}^2 \times (100.00 - 99.30)\text{ m} = 100 \times 0.70 = \mathbf{70\text{ bank m}^3}$$

**Why `90 bank m³` is wrong:** Adding Stage 1 (`gs-existingground` → `gs-strippedsurface` = `20 bank m³`) to the direct total (`gs-existingground` → `gs-subgradedesign` = `70 bank m³`) produces `20 + 70 = 90 bank m³`, counting the top `0.20 m` topsoil layer twice because both comparisons start at `gs-existingground`.

## Bank volume is not loose or compacted volume

Every volume above is **bank volume (`bank m³`)** — the geometric volume
measured **in place** between two undisturbed TIN surfaces before excavation.

- **Bank volume ≠ loose (haul) volume:** Excavated topsoil and subsoil swell
  when dug and loaded into trucks; hauling `70 bank m³` requires more than
  `70 m³` of truck-bed capacity once a soil-specific swell factor is applied.
- **Bank volume ≠ compacted (fill) volume:** Soil placed and compacted in lifts
  shrinks relative to its loose state (and often relative to bank state
  depending on material and compaction spec).

`civil.surface_cut_fill` computes geometric **bank** volume only; it does not
apply soil swell or shrinkage factors. Do not pass bank cubic metres directly
as truck haul volume or compacted embankment volume without an explicit
geotechnical conversion.

## Missing-coverage warning

`civil.surface_cut_fill` and `cutFillBetween` only integrate over ground that
**both** surfaces cover (`overlap_area_m2`). Ground covered by only one surface
is excluded — it is **not** assumed to have zero cut depth, and partial overlap
does not fail the calculation.

For example, suppose a partial subgrade surface (`gs-subgradepartial` at
`EL 99.30 m`) covers only the west half of the pad (`5 m × 10 m = 50 m²`) while
`gs-strippedsurface` covers the full `10 m × 10 m` (`100 m²`):

| Comparison | Base (`existingId`) | Target (`proposedId`) | Overlap area (m²) | Reported cut (bank m³) | Missing area (m²) |
| --- | --- | --- | --- | --- | --- |
| Partial coverage example | `gs-strippedsurface` (`100 m²`) | `gs-subgradepartial` (`50 m²`) | **`50.00`** | **`25.00`** | **`50.00` unmeasured** |

If you read `cut_m3 = 25` without checking `overlap_area_m2` against the
intended `100 m²` grading footprint, you under-report Stage 2 subgrade
excavation by half (`25 bank m³` instead of `50 bank m³`). Always compare
`overlap_area_m2` against your expected grading area and verify that every
declared surface ID covers the full intended footprint before summing stages.
See also the partial-overlap unit test in
[`packages/bim-pack-civil/__tests__/c5v-landxml-cutfill.test.ts`](../../packages/bim-pack-civil/__tests__/c5v-landxml-cutfill.test.ts)
and the earthwork notes in
[`packages/bim-pack-civil/README.md`](../../packages/bim-pack-civil/README.md).

> **Scope note:** Documentation-only worked example on synthetic flat TIN
> surfaces. It does not edit terrain, convert soil states (bank/loose/compacted),
> or establish field or bid quantities.
