# Cold-formed steel framing coverage

One row per capability. Update a row in the same change that alters it.

**Status** is Complete (built and tested within the limits named), Partial, or
Not supported. Every decision here is the implementing agent's and is
**proposed** until the owner approves it, which [the ledger](structural-decisions/steel-verification.md) records. No engineer has approved this work.
[Calculations worked out apart from the program](review/cfs-verification/README.md)
says what was compared with what, and what was not.
[Every member and connection check](review/cfs-verification/CAPABILITIES.md) lists
each one with its clause, factors, limits and tests.

The code is in `packages/bim-pack-structural/src/cfs`. Tests named below are in
that package's `__tests__`, and `showcase-*` ones in `bim-first-party`.

## Editions and evidence

| Capability | What there is, and its tests | Status | Limits |
| --- | --- | --- | --- |
| Editions | AISI S100-16 (2020) with S2-20, S240 and S400 of 2015 or 2020, S230-19. Each needs its own [Code of Record](STRUCTURAL-CODE-OF-RECORD.md); `cfs-wall-systems`, `cfs-edition`, `cfs-2020`, `structural-editions` | Complete for these | S100-12, S100-24, S240-26 and S400-26 are refused by name. So is S240 of one year with S400 of the other, for a seismic panel. The program never infers an edition from the IBC's. [What each one changes](review/cfs-verification/EDITIONS.md) |
| Prescriptive limits | `structural.steelPrescriptive`; `cfs-strength` | Complete | S230-19. Spans and thicknesses are typed in with table and row. The tables are not in the code. Category F is outside; D0 to E add the high seismic limits |
| Products | `products` on a set, or on a candidate in `struct.cfs_select`. What a maker prints is compared with what its sizes give (`structural.steelProductCheck`); a difference stays open on the wall, floor or roof; `cfs-products` | Partial | No maker's product ships, for lack of permission to redistribute one. "Verified" can carry how, when and where it is recorded. Agreeing with its own table doesn't verify a product. Printed figures enter no check. An effective modulus is compared only where it was worked to S100-16 |
| Roll formers | 27 published rows with their conflicts noted; `cfs-products` | Partial | Every row is unverified, so none can answer "can make it". Closing the conflicts takes the maker or the machine |

## Members

| Capability | What there is, and its tests | Status | Limits |
| --- | --- | --- | --- |
| Section properties | `struct.cfs_section`, `structural.steelSection`: C, track, Z, hat, angle, strip, any path of flats and bends, open or closed with one cell, and two C-sections joined; `cfs-thin-wall` | Complete | One sheet of one thickness, gross, without holes. No strength of a Z, hat or angle. Branched shapes and tubes with fins are not taken |
| Compression, bending, shear, web crippling, punchouts, deflection | `struct.cfs_member`; `cfs-strength`, `cfs-verification` | Complete | Lipped C-sections by the Effective Width Method |
| Bending both ways with compression or tension | `cfs-weak-axis.ts`; `cfs-systems`, `cfs-connection-checks` | Complete | - |
| Bearing on a web | `struct.cfs_bearing`, and in spans, headers and floors; `cfs-connection-checks`, S-635 | Complete | All four cases by how far the load across is, one web or two. Stiffeners by S100 F5.1 and F5.2 and S240 B2.5.1. A hole between two loads isn't covered. A header by itself is taken as clear of the load across unless it says |
| Braces | `struct.cfs_bracing`, and `bracing.holds` on floors and roofs; `cfs-connection-checks`, S-635 | Partial | Strength, connection, stiffness, gathering and anchorage, each against what is stated. A floor or roof that states none lists the force and is not left open for it. Single C-sections; no pairs and no Z |
| Twist | S100 H4 with bending; a second-order analysis with compression and bending both ways (`twist.combined`); `cfs-twist-combined` | Complete | S100 H4 has no rule for the second. It is a rational analysis under A1.2(c), with that clause's lower strength. Pinned, single sections, steady load |
| Continuous spans and overhangs | `struct.cfs_spans`; `cfs-beam-solver` | Complete | Prismatic, rigid supports |
| Built-up columns, box and back-to-back headers, girders | `struct.cfs_built_up_column`, `struct.cfs_header`, `pairTies`; `cfs-systems`, `cfs-built-up-pairs`, `cfs-deck-extras`, S-631 | Complete | Bending is the sum of two sections. Joint action is counted in columns only, by S100 I1.2 with its fastener rules. Lips to lips, a pair is not taken as a column. Column results from before version 1.2.0 can read high ([what to check again](review/cfs-verification/README.md#what-to-check-again)) |
| Vibration | Movement under a point load, or a frequency, against a stated limit; `cfs-deck-extras` | Partial | Bare joist, with no help from the deck. No acceptance level is built in |

## Walls

| Capability | What there is, and its tests | Status | Limits |
| --- | --- | --- | --- |
| Framing from the wall | `structural.steelWall`; `cfs-wall-members`, `cfs-wall-model`, `showcase-steel-framing-s631` | Complete | Straight walls. A corner or tee that isn't square is reported |
| Track, headers, uplift, anchors | `cfs-track.ts`, `cfs-wall-systems.ts`; `cfs-systems`, `cfs-wall-systems` | Complete | Connection and anchor strengths are stated |
| Type I and II sheathed walls, strength | `struct.cfs_shear_wall`; `cfs-systems` | Complete | The table's nominal strength is typed in with its row. Under 2020 a seismic wall of wood or steel sheet states its finish, and every wall says how the building's lean gets into its shear. [How the rule is applied](review/cfs-verification/S400-20-WALLS.md#sheathed-walls) |
| Drift by the standard's equation | S400 E1.4.1.4 and E2.4.1.4, the same in both years; `cfs-verification` | Complete | Blocked wood panels or steel sheet, Type I. Checked against published calculations for six walls |
| Drift of other walls | A stated test or analysis (`measured`); `cfs-systems` | Complete | Gypsum, fiberboard, unblocked and Type II have no equation in the standard. The value is never scaled |
| Strap walls | `struct.cfs_strap_wall`; `cfs-systems` | Partial | One story each, with tall frames, chord bending, hold-downs and drift, to S400 or S240 B5.3 of either year. A seismic wall, any under 2020, or one with straps on one face or a frame stays open until it says how the building's lean gets into its shear, by a sourced B2 or an analysis that has it. Working B2 out isn't covered |
| Several stories | The wall below takes `above`; `cfs-systems` | Partial | Overturning and its drift pass down. The building's own analysis, the sum of drifts and the diaphragms are the engineer's |

## Floors and roofs

| Capability | What there is, and its tests | Status | Limits |
| --- | --- | --- | --- |
| Floors | `structural.steelFloor`; `cfs-floor-framing`, `cfs-floor-angled`, S-635, S-636, S-656 | Complete | Skewed edges, L-shapes, cantilevers. A skewed hole is framed by the rectangle around it. No curved edges or sloped floors |
| Gable, hip and shed roofs, openings | `structural.steelRoof`; `cfs-roof-framing`, S-637, S-638 | Complete | Rafters are never notched |
| Valleys, dormers, joined and overbuilt roofs | `cfs-roof-joined`, S-656 | Complete | Each roof is one gable, hip or shed. Dormer walls are not framed. An outline its planes don't fill is not framed |
| Rafter ties | `cfs-roof-ties`, S-640 | Complete | A plain gable. No wind along the slope |
| Loads | Areas, lines, points, tapers and cases; `cfs-deck-loads` | Complete | Unbalanced snow, drift and ponding are stated, not worked out from a site |
| Trusses | Fit, loads and reactions of a supplier's truss; `cfs-deck-trusses`, S-634 | Complete | The truss's own strength and joints are the supplier's. A truss is never swapped for rafters |
| Diaphragm | None | Not supported | Listed as open until the engineer says where it is settled |

## Connections

| Capability | What there is, and its tests | Status | Limits |
| --- | --- | --- | --- |
| Screws | Shear, pull-out, pull-over, tear-out, spacing, combinations and the strap itself; `structural.steelScrews`; `cfs-strength`, `cfs-connector`, `cfs-connection-checks` | Complete | The screw's own strength is stated. No block shear. Equal sheets are outside the tested pull-over combination |
| Clips, hangers, straps, bridging, hold-downs, anchors | `struct.cfs_connector`, and `connections` on floors and roofs; `cfs-connector`, S-635 | Complete | A strength counts only inside its document's limits. The concrete, masonry or wood under it stays open until the result of its own calculation is given; the result names which one |
| Studs in track and slip track | S240 B3.2.5; `cfs-2020`, `cfs-connection-checks` | Complete | Refused outside the tested track leg, yield and screws. What isn't stated is named, not refused |
| The shared connector catalog | None | Not supported | A connector is typed in where it is used, not picked from a catalog |

## Model, drawings and exchange

| Capability | What there is, and its tests | Status | Limits |
| --- | --- | --- | --- |
| Stable parts, saving, staleness, acceptance | `cfs-wall-acceptance`, `cfs-recompute`, `cfs-wall-systems` | Complete | A change to geometry, loads, products or edition makes an acceptance stale. So do three corrections, on the walls they reach only (`choice-corrected`): a header's strength beside a jack (CFS-P4-02) what jacks bear on (CFS-P6-12), and what a stud with loads of its own bears on (CFS-P6-13). Other corrections to the program don't |
| Wood and steel on one host | `wall-material.ts`; `showcase-steel-framing-s631` | Complete | The second set is refused |
| Plans, sections, 3D, schedules, cut lists, screws, waste | S-631, S-634 to S-638, S-640, S-656 and S-661 | Complete | No shop drawings and no machine files. A valley plate's and the deck's own screws are not counted |
| Services | Punchouts in studs and floor joists, and passages, are read with services; `cfs-wall-model`, `cfs-deck-punchouts`, S-635 | Complete | A pipe that is not at a punchout is reported. Rafters, headers, trimmers and girders are taken without holes. No hole is cut or reinforced for a service |
| IFC | Beams and members by role, trusses as assemblies; `steel-framing` in `bim-ifc` | Complete | Another program's members come in as its own, not as this framing |
| Guest copies | Drawn steel only; `cfs-guest-shapes` | Complete | Loads, strengths, products and sources are left out |
| Lighter framing | `structural.optimizeSteelFraming`, `previewSteelFraming`, `applySteelFraming` and the schedule `struct.cfs_options`; `cfs-optimize`, S-631, S-635, S-637 | Complete | One wall, floor or roof at a time, among the choices listed, by the weight of all its steel. Only one with every check passing is recommended. Nothing is priced and what its reactions do underneath isn't checked. [How, and what was checked](review/cfs-verification/FRAMING-OPTIONS.md) |
| Loads carried down to steel walls | `structural.gravityTransfer` over steel floors and roofs, `design.takedown` on a wall, and the check `struct.cfs_wall_path_loads`; `cfs-path`, `cfs-takedown`, S-661 | Partial | Each stud, jack and header takes its own load from what is over it, by case, with uplift. A floor between two walls passes it only by a stated strength. No diaphragms, soil or footings. A wall that stands on joists is left open. [How](review/cfs-verification/BUILDING-FRAMING.md) |
| A building's framing chosen together | `structural.optimizeSteelBuilding`, `previewSteelBuilding`, `applySteelBuilding` and the schedule `struct.cfs_building`; `cfs-building`, `cfs-building-kit`, S-661 | Partial | Roofs, floors and the walls under them on one gravity path, among the choices listed, by the weight of all their steel, with the same stud where the engineer asks for it. Gravity and stated loads only: a passing wall doesn't show that the building stands sideways. Nothing is priced |
| Speed | A wall, floor or roof is laid out and designed again only when something it reads changes, and sections and beams already worked out are reused; `cfs-recompute`, `cfs-kept` | Complete | 10,000 members: 0.3 s first for walls and 1.9 to 4.1 s for floors and roofs, then 11 to 28 ms after an edit, 0.05 to 0.4 s before. [Measured](review/cfs-verification/PERFORMANCE.md) on copies of one bay, in one process on one machine |
