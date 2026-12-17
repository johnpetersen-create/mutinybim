# @permitzip/bim-pack-structural

The MutinyBIM Structural pack (namespace `struct`). Apache-2.0, private, version 0.1.0.

## What it proves

That a whole discipline can be added to MutinyBIM as a pack, through the add-on
contract only, with **no kernel edits**. It imports `@permitzip/bim-pack`,
`@permitzip/bim-units`, zod and the kernel's published subpaths, nothing else
(`packages/bim-kernel/__tests__/c5k-proof-pack-isolation.test.ts`).

## What it contributes

- **Classes** with IFC 4.3 hints: steel beams (`IfcBeam` BEAM) and columns
  (`IfcColumn` COLUMN) placed along lines, pad footings (`IfcFooting`
  PAD_FOOTING) at points, roof and floor decks (`IfcSlab` ROOF / FLOOR) over
  areas with a span direction.
- **A wide-flange catalogue** (eight W-shapes, AISC Manual 16th Ed. Table 1-1,
  not yet checked against the printed table), Ix and Sx as typed quantities.
- **Parameters** (section, steel grade, live load use) on the parameter-set
  point, so the Inspector, schedules, agent tools and IFC export offer them.
- **Live load by use**: a `struct.live_load` space-use rate (psf over area),
  its value on the built-in office, corridor, retail and storage uses, and a
  roof use; ASCE 7-22 Table 4.3-1, unreduced.
- **Tributary areas** as a derived-zone rule (`struct.tributary`) with a
  dependency signature, and a `struct.tributary` zone purpose.
- **The gravity load path**: a `struct.gravity_load` service row and a
  network-to-total adapter (`struct.load_path`); the kernel walks and totals
  reactions down deck → beam → column → footing (`serviceNetworkTotals`), by
  load case (dead, live, equipment). Beams expose separate live-load and
  combined service-load elastic deflections and calculated span-to-deflection
  ratios when explicit E and catalogue strong-axis Ix are available.
- **A lint rule** (`struct.footing_unsupported`) and **a calc**
  (`struct.simple_beam`: reactions, largest moment, utilisation and, given
  E and I, the largest elastic deflection and where it is).
- **A prestressed member calc** (`struct.prestressed_member`, #1224): a
  simply supported pretensioned member (double tee, inverted tee, rectangular
  or L beam) with or without a composite topping, to ACI 318-19: strand
  stresses (Table 20.3.2.5.1), stresses at transfer (24.5.3) and service with
  the Class U / T / C (24.5.2, 24.5.4), φMn with the approximate fps
  (20.3.2.3.1) against Mu from given load factors, 1.2 Mcr (9.6.2), simplified
  shear at h/2 (Table 22.5.6.2), camber with Martin's long-time multipliers as
  the PCI Design Handbook tabulates them and live-load deflection (Table
  24.2.2). The same check is a live calculation sheet block
  (`CALC_SHEET_POINT`) that reads the span from a beam subject and, unless
  given, the live load from the gravity load path. Needs licensed review.

## Limits

- One service-level load case. No load factors or combinations (scenarios,
  round 6), no live-load reduction, no lateral loads.
- Deflection only when both E and I are given (never a default): elastic
  bending, constant EI, small deflections, no shear deformation, positive
  down. Live deflection uses the modeled live load only; total deflection uses
  dead + live + equipment. Ratios are calculated L/Δ values, not code limits.
  Missing stiffness omits deflection values. A beam carrying no live-loaded deck
  reports zero live deflection; a beam carrying a deck with missing or unknown
  occupancy omits live deflection and reports incomplete live loading rather
  than reporting zero. No deflection limit is checked.
- One-way rectangular decks; beams square to the span; simple spans only.
- Footing and deck self-weight are not counted.
- `struct.prestressed_member`: gross (uncracked) sections; a lump-sum
  long-term loss with elastic shortening computed; one depression point at
  midspan or straight strands; normalweight concrete; no Vci / Vcw, stirrup
  design, horizontal shear at the topping, strain compatibility, mild steel,
  sections inside the development length, ledges, bearing, connections or
  handling. Section properties are typed until precast sections are in the
  catalogue (#1209); load factors are plain numbers (no combination engine).
- Beam ends are network nodes of their own (`<beamId>@start`), because one
  edge factor can't split a beam's loads case by case. Open gaps are listed in
  the internal design note, "Foundation gaps found".
