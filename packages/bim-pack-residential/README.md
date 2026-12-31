# bim-pack-residential

Residential is an opt-in MutinyBIM add-on. Install it alongside Architecture,
or start a host with `MUTINYBIM_OPT_IN_ADDONS=bim-pack-residential`.
The package exports `RESIDENTIAL_PACK` and the loader alias `addOnPack`.
Only models that pin `residential` (`Manage › Model settings › Add-ons` or
`settings.packs`) load its nine reads, seven calculations and 18 screening
rules; pass `target_add_ons: ["residential"]` to `bim_script_reference` to
browse them, and declare `reads: { all: true }` in scripts calling its
model-wide takeoff, remodel or Total UA audit reads.

## Takeoff and model inputs

All material orders exclude elements with a recorded `phaseDemolished`,
including hosted openings, cutters, fixtures and Structural framing sets.
The checks skip them too, along with openings in demolished walls.
The remodel read reports demolition separately. The master manifest keeps
`new`, `demo` and `tie_in` rows separate and traces each row to its elements.

| Read | What it measures |
| --- | --- |
| `residential.envelope_takeoff` | Cladding, WRB, opening trim and flashing, corner stock, fascia, frieze and soffit |
| `residential.deck_takeoff` | Deck boards and fasteners, ledger flashing, pier concrete, stairs and any framing assigned to Residential |
| `residential.interior_takeoff` | Flooring, casework, drywall, vaulted ceilings, wet backer and paint |
| `residential.roofing_and_foundation_takeoff` | Roofing, underlayment, edge accessories, crawlspaces, foundation hardware and flatwork |
| `residential.remodel_scope` | Demolition, tie-ins, bearing cut-ins and age-based material notices |
| `residential.energy_ua_audit` | Whole-envelope SHA-384 fingerprint, Total UA totals and recorded UA determination audit |
| `residential.project_starters` | Scope and assumptions for 11 residential project types |
| `residential.master_takeoff` | Sorted material, demo, and tie-in rows in `residential.master-takeoff/v1` |
| `residential.showcase_commands` | Raw kernel commands that add the synthetic `RES-101` cottage and deck Showcase sheet on a level |

### Architecture and Structural ownership

- Use `architecture.load_bearing` on walls. Fire screening calls the registered
  `fire_resistance` reader, which resolves `arch.fire_resistance` in hours
  and `arch.fire_rating` text such as `20 min` on the instance or its type.
- Store assembly U in `architecture.thermal_transmittance` (W/m²·K) and
  assembly R in `architecture.r_value` (m²·K/W). Screening converts them to
  the imperial provision units. The separate perimeter insulation inputs
  `residential.slab_edge_r_value` and `residential.slab_f_factor` use
  h·ft²·°F/Btu and Btu/(h·ft·°F).
- A `struct.floor_framing` component links to its slab through
  `struct.floor_framing_floor_id`. A matching deck reports
  `framingOwnedByStructural: true`. Structural supplies its joists, perimeter
  lumber, blocking, beams, posts and framing hardware. Residential keeps
  decking, clips or screws, specified ledger flashing, stairs and pier
  concrete. Clip and screw counts use the framing set's joist spacing if given.
  Concrete volume and bag count are alternative ways of ordering the same piers.
- A slab with `residential.is_wood_deck` set to true is excluded from
  crawlspace, concrete flatwork and thermal screening. Its demolition area
  remains in scope without adding solid concrete volume.

### Geometry and grouping

- Both roof reads use the registered surface facets. A shed has a high edge.
  Only a shared crest can generate ridge stock or ridge vent. A change in
  pitch or elevation between zones does not qualify.
- Deck guards are measured against the slab top at the contact point. Stair
  orders and IRC checks share flight geometry, automatic risers and landing
  resolution. Tread run excludes the landing. Stringer counts include both
  ends of each flight and the reported length is the longest stringer.
  The deck and master reads refuse invalid board pitch or stringer spacing.
- Flooring subtracts the union of intersecting fixture and casework footprints.
  Individual deduction areas can overlap. The fixture center determines
  which room receives wet backer. Wall area follows the wall body profile.
  `flooringGroups` keeps each finish and carton area together. When one
  finish has multiple package sizes, the manifest appends the carton area
  or `bulk` to the key. WRB keys preserve the supplied dimensions in mm.
- Slab quantities include native holes and registered hosted cuts.
  A crawlspace's stated installed count takes precedence. Otherwise each
  vent must lie in one crawlspace on its level, outside openings. Ambiguous
  vents receive no credit. The calculation uses the sum of the component
  free areas, with the slab value or a 50 in² default for unstated sizes.
- Foundation reinforcement is grouped by level, run count, stock length
  and lap. Read `foundationHardware.rebar.schedules` for the wall IDs and
  quantities in each group. The single-configuration fields are null on
  mixed orders. Total sticks and splices include every group.

## Calculations and checks

The calculation IDs use the prefix `residential.` followed by
`cladding_order`, `deck_ledger_prescriptive`, `deck_footing_sizing`,
`drywall_and_paint_order`, `crawlspace_ventilation_r408`,
`energy_ua_tradeoff` or `modeling_scope_advisor`.

Enter site ground snow in `snow_load_psf` for both deck calculations.
Each adds dead load to the greater of live and ground snow loads.
A 10 ft simple span with 10 psf dead and 40 psf live gives 250 plf at
the ledger. With 70 psf ground snow it gives 400 plf. Verify the lateral
load path separately under R507.9.2. Footing sizing applies minimums
to unrounded bearing dimensions before calculating concrete. Check the
applicable Table R507.3.1 row, post bearing and plain concrete thickness.
Supply any larger minimums in `min_round_diameter_in` and
`min_square_side_in` and check local frost protection.

For R302.1, set `residential.sprinklered_dwelling` only where the dwelling
qualifies for the sprinklered table. Mark guards on flights with
`residential.guard_location` and measure above the stair nosings.
For R308.4.6 and R308.4.7, set `residential.glazing_approach` with
`residential.glazing_approach_height_mm` and
`residential.glazing_approach_distance_mm`. Use the adjacent walking
surface or, at the bottom landing, the arc from the bottom tread nosing.
Verify protective rail and guard exceptions separately.

The UA calculation compares Σ(U × area) plus
Σ(F × perimeter) with the reference envelope. Its detail reports UA
in Btu/(h·°F). The calc unit registry has no single conductance code.
The numeric outputs therefore pair heat flow in `Btu/h` with
`ua_temperature_difference` of 1 `delta_degF`. When run against a complete
conditioned envelope model, `residential.energy_ua_tradeoff` also emits a
SHA-384 `envelope_fingerprint` covering the sorted envelope assemblies and
resolved energy provision set; `residential.envelope_thermal_check` suppresses
prescriptive component U/R warnings only while a recorded UA tradeoff
determination carries that current fingerprint, and flags unfingerprinted or
outdated determinations as stale.

Escape, natural light and ventilation require an exterior host or opening.
An explicit interior designation on either disqualifies the opening.
Interior glazing remains eligible for safety checks. The separate
`residential.exterior_opening_bounds` error remains visible after acceptance
of `residential.exterior_opening_flashing`.

The `irc_2021_residential` and `residential_energy_screening` provision sets
supply screening defaults. An add-on's amendment replaces them when the
project names it on a code of record, or when its place and code match the
project's. If two amendments fit equally well, neither applies and the notice
says so. Compare the values with local amendments and stated
product capacities before using quantities for permits or orders.
