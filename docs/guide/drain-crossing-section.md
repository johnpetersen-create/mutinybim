# Reading a drain crossing beneath a beam in section

When a horizontal drain line crosses under a structural beam, three different
elevations describe the same pipe at one station:

1. **Inside-bottom invert (INV)** — the lowest inside surface of the pipe bore,
   where water flows.
2. **Pipe centerline (CL)** — the axis elevation used when routing a run in
   MutinyBIM (`elevationMm` / `height`).
3. **Outside top of the pipe assembly** — the highest solid surface that must
   clear the beam underside (bare pipe outside diameter, plus wrap insulation
   thickness when insulation is present).

Measuring vertical clearance from the wrong surface can hide a clash by more
than the nominal pipe diameter. This guide uses a synthetic crossing (not a
real project or permit drawing), building on the pipe-and-obstruction setup in
[`packages/bim-script/examples/sleeve-openings.ts`](../../packages/bim-script/examples/sleeve-openings.ts),
to show how to read the section and reproduce the gap without ambiguity.

## Labelled section sketch

![Synthetic longitudinal section showing beam underside, flow direction, inside-bottom invert, bare outside top, insulated outside top, and clear vertical gaps](images/drain-crossing-section.svg)

```text
  Level 2 (Top of beam) ─── EL 12'-0" (144.000 in / 3,657.60 mm)
                      ┌───────────────────┐
                      │     Beam B-1      │  depth = 18"
                      │   (12" W × 18" D) │
  Beam underside ─────┴───────────────────┴───── EL 10'-6" (126.000 in / 3,200.40 mm)
                            ▲         ▲
        Bare gap = 6.750"   │         │  With 1" wrap = 5.750"
                            │         ▼
  Outside top + 1" wrap ┈┈┈┈│┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈ EL 10'-0.250" (120.250 in / 3,054.35 mm)
                            ▼
  Bare outside top (OD) ════════════════════════ EL 9'-11.250" (119.250 in / 3,028.95 mm)
  ───────────────────── ──────────────────────── (top pipe wall: 0.237")
  Centerline (CL) - - - - -  FLOW ───►  - - - -  EL 9'-9"      (117.000 in / 2,971.80 mm)
  Inside-bottom invert  ──────────────────────── EL 9'-6.987"  (114.987 in / 2,920.67 mm)
  ══════════════════════════════════════════════ (bottom pipe wall: 0.237")
  ┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈ (1" wrap bottom, if insulated)

  ▲ DATUM: Level 1 Finished Floor = EL 0'-0" (0.000 in / 0 mm)
```

## Synthetic fixture dimensions

All elevations are measured vertically upward from the same datum:
**Level 1 Finished Floor = `EL 0'-0"` (`0.000 in` / `0 mm`)**.

- **Structural beam (`B-1`)**: rectangular synthetic beam, top aligned to
  Level 2 at `EL 12'-0"` (`144.000 in` / `3,657.60 mm`), depth `18 in`
  (`457.20 mm`).
  - **Beam underside (BOB)** = `144.000 − 18.000` = **`126.000 in`**
    (`EL 10'-6"` / `3,200.40 mm`).
- **Drain pipe**: synthetic **4 in nominal Schedule 40 PVC** sanitary drain,
  flowing left to right beneath the beam with centerline at
  **`EL 9'-9"` (`117.000 in` / `2,971.80 mm`)** at the crossing station.
  Published Schedule 40 dimensions used by MutinyBIM (`pipeDims`):
  - **Outside diameter (`OD`)** = `4.500 in` (`114.30 mm`) → half-OD = `2.250 in` (`57.15 mm`)
  - **Wall thickness** = `0.237 in` (`6.02 mm`)
  - **Inside diameter (`ID`)** = `4.026 in` (`102.26 mm`) → half-ID = `2.013 in` (`51.13 mm`)

| Surface at the crossing station | Formula from datum | Elevation (ft-in) | Elevation (in) | Elevation (mm) |
| --- | --- | --- | --- | --- |
| Level 2 / Top of beam `B-1` | Datum + `12'-0"` | `12'-0"` | `144.000` | `3,657.60` |
| **Beam underside (BOB)** | `144.000 − 18.000` | **`10'-6"`** | **`126.000`** | **`3,200.40`** |
| **Outside top of pipe assembly (1" wrap insulation included)** | `117.000 + 2.250 + 1.000` | **`10'-0.250"`** (`10'-0¼"`) | **`120.250`** | **`3,054.35`** |
| **Outside top of bare pipe (insulation not included)** | `117.000 + 2.250` | **`9'-11.250"`** (`9'-11¼"`) | **`119.250`** | **`3,028.95`** |
| Pipe centerline (`CL`) | Authored run height | `9'-9"` | `117.000` | `2,971.80` |
| **Inside-bottom invert (`INV`)** | `117.000 − 2.013` | **`9'-6.987"`** | **`114.987`** | **`2,920.67`** |

## Worked clear gap calculation

Always measure the vertical gap between **two opposing solid surfaces** from
the same datum — the **beam underside** and the **outside top of the pipe
assembly** — and state explicitly whether insulation is included.

### Case 1: Bare pipe (insulation **not** included)

$$\text{Clear gap}_{\text{bare}} = \text{EL}_{\text{beam underside}} - \text{EL}_{\text{bare outside top}}$$

$$\text{Clear gap}_{\text{bare}} = 126.000\text{ in} - 119.250\text{ in} = \mathbf{6.750\text{ in}}\;(6\tfrac{3}{4}\text{"} = 171.45\text{ mm})$$

### Case 2: Pipe with `1.000 in` (`25.40 mm`) wrap insulation **included**

Wrap insulation adds its thickness on every side of the bare outside diameter
(`runOuterSize` adds `2 × thicknessMm` to the outer diameter, raising the
outside top by `+1.000 in` / `+25.40 mm`):

$$\text{Clear gap}_{\text{insulated}} = \text{EL}_{\text{beam underside}} - \text{EL}_{\text{insulated outside top}}$$

$$\text{Clear gap}_{\text{insulated}} = 126.000\text{ in} - 120.250\text{ in} = \mathbf{5.750\text{ in}}\;(5\tfrac{3}{4}\text{"} = 146.05\text{ mm})$$

## Common misreads to avoid

- **Do not subtract the inside-bottom invert from the beam underside.**
  `126.000 − 114.987 = 11.013 in` includes the full inside bore and the top
  pipe wall (`ID/2 + OD/2 = 4.263 in`), overstating bare clearance by `4.263 in`
  (and by `5.263 in` when 1" wrap insulation is present).
- **Do not subtract the centerline elevation from the beam underside.**
  `126.000 − 117.000 = 9.000 in` omits the upper half of the pipe (`OD/2 = 2.250 in`)
  and any wrap thickness.
- **Do not substitute nominal size for outside diameter.**
  A 4 in nominal Schedule 40 pipe has a `4.500 in` outside diameter, not
  `4.000 in`; using half the nominal size (`2.000 in`) overstates the top
  clearance by `0.250 in` (`6.35 mm`). MutinyBIM's clearance and clash checks
  use the product outside diameter (`pipeDims(size).odMm`) plus any exterior
  wrap (`runOuterSize`), and sections draw the insulation envelope as a thin
  dashed outline outside the pipe wall.

> **Scope note:** This example illustrates how to read section elevations and
> reproduce a vertical gap on a synthetic geometry. It does not prescribe
> minimum pipe slopes, hanger allowances, fireproofing thickness, or code
> verdicts.
