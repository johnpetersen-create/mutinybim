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
  reactions down deck → secondary beam → girder → column → footing
  (`serviceNetworkTotals`), by load case (dead, live, equipment). Beams expose
  separate live-load and combined service-load elastic deflections and
  calculated span-to-deflection ratios when explicit E and catalogue
  strong-axis Ix are available.
- **Project Structural Load Criteria (#79)**: one catalog-backed `Project`
  record stores explicit floor/roof classification and superimposed dead,
  floor live, roof live, snow, and equipment-allowance criteria by stable
  model level ID. Values are validated nonnegative psf with optional source
  and unset-versus-zero semantics. The Structural ribbon opens the project
  settings dialog, and scripts read it through the existing pack-read
  mechanism alongside the generic model Code of Record reader for the
  recorded ASCE 7 basis. A script may explicitly pass one applicable saved
  criterion, a caller-supplied tributary width and support assertion into the
  existing `struct.simple_beam` calc; this narrow adapter does not assign
  loads, combine cases, include self-weight or mutate the model. Edit the
  Structural Code of Record in Model Settings → Codes. See
  [`docs/STRUCTURAL-LOAD-CRITERIA.md`](../../docs/STRUCTURAL-LOAD-CRITERIA.md).
- **Two lint rules on what a column bears on**: `struct.footing_unsupported`
  is an error for a column with no footing, column or beam below it.
  `struct.column_on_beam` is a warning for one that stands on a beam, and
  names the beam (see Limits).
- **A calc**
  (`struct.simple_beam`: reactions, largest moment, utilisation and, given
  E and I or E with a verified catalogue `Ix`, the largest elastic deflection
  and where it is).
- **Seismic base shear** (`struct.asce7_seismic_base_shear`): the ASCE 7-22
  §12.8 equivalent lateral force base shear, run with `ctx.calc` and needing
  no model, and as a live block on a sheet (Showcase S-701). Site values and
  every coefficient from a code table are inputs given with their source
  (`{ value, source }`): none are built in. Without S1 the S1 floor is null
  with a "Not checked" warning. Three hand-worked reference cases come with it.
  It is Method 2 of §12.8.1.1 (SDS and SD1, Eq. 12.8-3 to 12.8-7, with Ta by
  Eq. 12.8-8); Method 1 (Sa, Eq. 12.8-2) is not worked. The equation numbers
  sit in one table, `ASCE7_22_ELF_EQ`. The sheet prints Ta, Cu·Ta when a
  computed period is given, and enough digits of Cs to check the printed V
  by hand. The calculation uses the unrounded Cs.
- **Seismic vertical force distribution, story shear & overturning**
  (`struct.asce7_seismic_vertical_distribution`): ASCE 7-22 §12.8.3 vertical
  distribution of lateral seismic forces (exponent $k$ linearly interpolated
  between 1.0 for $T \le 0.5\text{ s}$ and 2.0 for $T \ge 2.5\text{ s}$,
  Eq. 12.8-12 $C_{vx}$, Eq. 12.8-11 $F_x$), §12.8.4 cumulative story shear
  $V_x$ (Eq. 12.8-13), §12.8.5 story and base overturning moments $M_x$ and
  $M_{\text{base}}$, and optional §12.10.1.1 diaphragm design forces $F_{px}$
  (Eq. 12.10-1 bounded by Eq. 12.10-2 and 12.10-3) when `sds_g` and `ie` are
  supplied with explicit sources. Runs standalone with `ctx.calc` and as a live
  calculation sheet block (`CALC_SHEET_POINT`). Every seismic parameter and
  story weight carries `{ value, source }`; omitted `sds_g`/`ie` returns
  `f_px_kip: null` with a "Not checked" warning. Three hand-worked reference
  cases ship with it.
- **Seismic story drift and P-Delta stability**
  (`struct.asce7_seismic_drift`): ASCE 7-22 §12.8.6 amplified deflections
  $\delta_x = C_d \delta_{xe} / I_e$ (Eq. 12.8-15), story drifts $\Delta_x$
  and drift ratios $\Delta_x / h_{sx}$ checked against Table 12.12-1 allowable
  drift $\Delta_a$, plus §12.8.7 P-Delta stability coefficient
  $\theta_x = P_x \Delta_x I_e / (V_x h_{sx} C_d)$ (Eq. 12.8-16), upper limit
  $\theta_{\max} = \min(0.5 / (\beta C_d), 0.25)$ (Eq. 12.8-17), regime
  classification (`not_required` / `amplify` / `potentially_unstable` /
  `not_checked`), and amplified drift check $a_d = 1 / (1 - \theta_x)$. Runs
  standalone with `ctx.calc` / `structural.seismicDriftCheck` and as a live
  calculation sheet block (`CALC_SHEET_POINT` / `structural.seismicDriftBlock`).
  Every code coefficient carries `{ value, source }`; omitted
  `allowable_drift_ratio` or per-story $P_x/V_x$ returns `null` /
  `"not_checked"` with explicit "Not checked" warnings. Four hand-worked
  reference cases ship with it.
- **Wind MWFRS directional pressures** (`struct.asce7_wind_mwfrs_directional`):
  ASCE 7-22 Ch. 26 & Ch. 27 directional procedure velocity pressures `qz` / `qh`
  (Eq. 26.10-1) and net design wind pressures `p = Kd·[q·G·Cp - qh·(±GCpi)]`
  (Eq. 27.3-1) for both positive and negative internal pressure across named
  windward, leeward, side wall and roof surfaces, run with `ctx.calc` and as a
  live block (Showcase S-702). Every wind speed and code coefficient goes in
  with its source (`{ value, source }`). Omitting `ke` uses conservative
  `Ke = 1.0` (§26.9) with a "Not checked" warning.
- **Diaphragm unit shear and chord force** (`struct.diaphragm_shear`):
  simple-span flexible diaphragm statics between wall lines (`R = w·L/2`,
  `v = R/B`, `M = w·L²/8`, `T = C = M/B`, `L/B`), taking either `w_plf` or
  `f_kip` plus optional sourced capacities (`v_cap_plf`, `chord_cap_kip`).
  Omitted capacities produce `null` utilization with a "Not checked" warning.
  Shown live on Showcase S-703.
- **Shear wall unit shear and hold-down tension**
  (`struct.shear_wall_unit_shear`): segmented wall-line unit shear `v = V/ΣL`,
  overturning moment `M_ot = v·L_i·h_i`, dead-load counter-moment `M_r`, and
  net hold-down tension `T_hd = max(0, (M_ot - M_r)/L_i)` across named wall
  segments. When dead load is given, `dead_load_factor` must be supplied with
  its source; omitted dead loads or capacities produce `null` with a "Not
  checked" warning. Shown live on Showcase S-703.
- **Geotechnical bearing capacity and settlement** (`struct.geo_bearing_capacity_general`,
  `struct.geo_consolidation_settlement`, `struct.geo_immediate_settlement`):
  standalone shallow-foundation calcs run with `ctx.calc` (no model needed) and
  as live calculation sheet blocks. General bearing capacity implements Vesic
  (1973) and Meyerhof (1963) with shape, depth, inclination, eccentricity and
  groundwater adjustments. Undrained clay (zero friction angle) uses total
  overburden. The safety factor must be at least one. Primary consolidation
  sums 1D Terzaghi settlement
  across clay layers (NC, OC below `pc'`, and OC crossing `pc'`) with 2:1 or
  Boussinesq center stress distribution. Supply nonoverlapping layers with
  OCR at least one. Split layers at the influence depth and give each part
  its own midpoint stresses. Immediate settlement computes elastic
  half-space settlement with closed-form Timoshenko & Goodier / Steinbrenner /
  Giroud influence factors, a rigid-footing approximation (0.93 times the
  flexible average) or an explicit sourced `I_s`. Every soil parameter
  and safety factor is given as `{ value, source }`: none are built in, and
  omitted optional checks return `null` with a "Not checked" warning. Three
  hand-worked reference cases ship with each calc.
- **Modeled shear wall check** (`struct.shear_wall_from_model`): segmented
  shear wall check fed directly from modeled `wall` elements and their hosted
  `opening` elements (selected by `wall_ids`, or by `level` + `axis` +
  `axis_coord_ft`, or an explicit wall snapshot for standalone verification),
  plus a live calculation sheet block (`MODELED_SHEAR_WALL_SHEET`). Subtracts
  hosted openings via `fullHeightPieces` for the active phase (or a supplied
  `phase_id`) to derive solid full-height piers,
  distributes sourced line shear proportionally by counted segment length
  (equal unit shear `v = V / sum(L)`), screens aspect ratios `h/L` against an
  optional sourced `aspect_ratio_limit`, computes overturning moment,
  dead-load counter-moment, net hold-down tension and chord compression through
  the shared `segmentOverturning` statics primitive, and checks unit shear
  utilization against an optional sourced `unit_shear_capacity_plf` (reporting
  `null` and a `"Not checked"` warning when omitted). Use `uplift_plf` for
  uniform factored uplift per foot of solid pier before stabilizing dead load.
  Supply `dead_load_factor` with its source for positive `dead_load_plf`. Set
  `load_basis` and document alternatives with `dead_load_justification` when
  the credit exceeds the ordinary wind stability screen. The chord arm equals
  pier length less twice `hold_down_offset_in`. Five hand-worked reference
  cases include a simultaneous gravity and uplift example.
- **A standalone W-beam strength calc** (`struct.w_beam_strength`): explicit
  LRFD or ASD moment and shear demands, material properties, restraint inputs
  and a property-verified section catalogue are required. It applies AISC
  360-22 flexure Sections F2/F3/F4 and web shear Section G2.1 to intact,
  noncomposite W shapes under major-axis bending. Slender webs (F5), stiffened
  webs, other simultaneous actions, composite action and destabilizing load
  height effects are refused. The check does not analyze a model or derive
  demands, bracing, Cb or material grades. See
  [the W-beam strength scope and architectural boundary](docs/w-beam-strength.md)
  and the synthetic `w-beam-strength-example` script.
- **An assigned W-beam check** (`struct.w_beam_strength_model`) requires
  a horizontal unrolled member, its assigned section and a stated length that
  matches its modeled axis. Check separate analytical lengths with the standalone
  calculation. Both require explicit unbraced length. A stored outline or custom
  section definition requires separate review before replacement.
- **A model-linked W-beam design calc** (`struct.w_beam_design`): evaluates
  explicit LRFD/ASD demands, candidate self-weight, service cases, stated
  restraint inputs and caller-selected live/total deflection limits for a
  placed beam's span. It distinguishes verified passes/failures from
  unevaluable candidates, and reports a provisional recommendation when an
  unevaluable candidate could be lighter. Only a proven lightest passing
  candidate can be staged by `struct.set_w_beam_section`. Section edits pass
  through the normal approval transaction and the design rechecks its explicit
  inputs; sizing is not triggered automatically on beam edits. Required
  demands, library resolution, change triggers, and Inspector/schedule/sheet
  integration remain architecture limits. See the
  [W-beam scope and architecture questions](docs/w-beam-strength.md) and run
  the fabricated `w-beam-design-workflow` script example.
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
  given, the live load from the gravity load path. A design aid.
- **A wood beam calc** (`struct.wood_beam`, #2074): a simply supported,
  horizontal, rectangular header, joist, beam or girder in sawn lumber (one or
  more plies) or structural composite lumber, by allowable stress design to
  the 2018 NDS: bending with beam stability (3.3), shear (3.4.2), bearing
  (3.10.2), live deflection and total deflection with creep (3.5). Statics
  come from `struct.simple_beam`'s solver. There is no table of species,
  grades or products: the engineer states Fb, Fv, Fc-perp, E and Emin with
  their source, and the calc refuses if one is missing. The same check is a
  live calculation sheet block that reads the span, size and mark from a beam.
  A design aid.
- **A jointed arm's stress** (`struct.arm`, `struct.arm_stress`): a part type
  with bodies says which of them are an arm, where its pins and rams are, what
  its boxes are made of and what hangs from it. `solveArm` takes the bodies
  where the part's joints have them and gives each ram's push or pull, its oil
  pressure, and the forces and stress anywhere in each box. The calc gives a
  script the same numbers from the arm's data and how far each link is turned.
  `ArmLink`'s comment has the rule for a cut, so the sum can be done another
  way.

## Secondary beams framing into girders

The Structural pack keeps the existing simply-supported beam solver and
`struct.gravity_load` network. A beam end may name a receiving girder through
the beam instance's values:

```ts
ctx.edit({
  type: "set_element_values",
  elementIds: [secondaryBeamId],
  values: { "struct.start_support": girderId },
});
```

Use `struct.start_support` or `struct.end_support` only for an explicit
beam-to-girder support. The referenced record must be a placed beam on the
same level. The model's connector tolerance (0.5 mm by default) applies to
the combined 3D gap at the projected station, including any distance beyond
the girder's end. A 20 mm lateral gap and 20 mm vertical gap together exceed
a 25 mm tolerance.
The geometric lint can measure the gap to the closest eligible column.
Gravity analysis requires one unambiguous support for each reaction. A crossing
beam without a named end support is reported as unsupported; it is never
promoted to a support from geometry alone. Invalid ids, self-support, multiple
candidate supports and elevation mismatches are reported and excluded.

The pack analyzes secondary beams before receiving girders. It transfers each
supported end reaction as an individual girder point load at the projected
station, preserving the source beam, end and dead/live/equipment case. The
network adds that child reaction once: a girder's own quantity contains only
its direct loads, while its analysis includes both direct and incoming loads.
Girder reactions then reach its supports through the same kernel aggregation.
Dependency cycles and members that depend on them are refused and omitted from
the supported load path. The `max_shear` beam field is the largest absolute
internal shear from the same simple-span equilibrium used for reactions and
moment.

The implementation remains limited to gravity and simply supported members.
It does not infer end fixity, run continuous-beam or frame analysis, resolve
connections from a plan crossing, distribute two-way deck loads or apply load
combinations. The support ids are add-on-owned instance values; the host's
generic `Connection` record has no beam-to-interior-girder station, so the pack
does not claim an authored kernel connection for this relationship.

Scripts can read the same network with the registered
`struct.gravity_load_path` model-aware calc. Its `detail` is the full
`LoadPathResult`; the values summarize member and footing counts and unfactored
service load totals. The runnable `secondary-beam-girder-load-path` example
creates two supported secondary beams, a girder, a one-way office deck and
their columns and footings, then reports the transferred point reactions.
This calc is a read of the existing Structural load path; it does not apply
load combinations or perform a design check.

## Precast seats and steel connections

A precast member sits on a seat. A steel beam is connected: its physical end
stops at the support for a shear tab, end plate or angles, while its analytical
line runs on to the support's centerline. Three rules read this, one finding per
beam end.

| Rule | Applies to | Reports |
| --- | --- | --- |
| `struct.bearing_length` | precast beams; beams that state no material; steel ends said to be seated | error: a seat shorter than max(3 in., clear span/180), or (non-steel) a gap to the column at it, saying whether that column is beside the end, too low or too high; or a gap between the wood plate under the end and the stud below, naming both. Note: ends between studs on a single plate, or on studs over 16 in. apart |
| `struct.steel_connectivity` | other steel ends | error: the end misses a support it was meant for, including a column tied to its level that doesn't carry it; warning: rival supports, conflicting material, or a top overlap that stops short of the support axis |
| `struct.beam_end_unsupported` | all beams | warning: nothing at this end at all, or a wood plate that nothing carries on one side of it, in every phase or in the one it names; or studs under the plate that overlap, so the load path gives the end to none |

**Material** is read from the class (`struct.beam_steel`, `struct.beam_precast`),
the section designation (catalogue, or HSS, pipe, C, Z, angle and tapered
designations as written) and `material.id` (instance, then type; the word
`steel` is enough). Timber and cast-in-place beams are never held to the precast
minimum. A beam that states nothing, or only "concrete", is still held to it,
as before; set `unstated_material: "skip"` to stop that. Statements that name two materials (a precast section with a steel finish) are a
`struct.steel_connectivity` warning, and the beam is held to the precast minimum
until they agree. A short seat still gets flagged, but the designer must resolve the conflict before changing the beam.

**Connectivity** is inferred from centerlines and solids, never from a plan
crossing alone:

- To a column: the beam's line passes through the column in plan, the end is no
  further than the tolerance from its face, and their heights meet.
- To a girder: the line meets the girder's line at any station, the end is no
  further than the tolerance from the girder's face, and their depths meet (a
  beam bearing on top of a girder counts). Review the connection detail when a beam rests on a support but stops short of its axis. The measured overlap alone establishes no capacity.
- To a wall it runs up to, or to the next collinear piece of a split girder. A
  wall that the member runs along (a girt or strut in its own wall) is not its
  end support, so the finding names the nearest column or beam. The wall still
  counts where the member lies on its top or against its face, where it bears a
  lintel, or where a link names it.
- To a column that its solid passes within the tolerance, such as a girt bolted
  across the outside of its columns. A column that a link names is measured the
  same way, and two columns in reach are reported as rivals until a link names one.
- Through parts classed `struct.framing_part`, by contact. The solids must be
  within 1 mm (about 1/32 in.) at every step, and everything on the way must
  stand at the same time: a rafter taken down before the post under it goes up
  carries nothing. A clip up to 24 in. long joins the
  end to a column, or to a beam anywhere but at that beam's own end. A larger
  part, such as a rafter in a frame drawn as parts, must lead by contact to a
  column, footing, pedestal, anchor assembly or floor, or stand on its own level
  and be at least 4 ft tall. Contact says nothing about bolts, welds or
  strength: check the connection separately.
- Two beam ends meeting at a corner hold nothing. A beam's end carries another
  only if the beam continues past it, or that end is said to be free.

Physical against analytical, with 10 in. columns 20 ft apart:

| Beam drawn | Result |
| --- | --- |
| centre to centre | connected |
| 6 in. short of each centre (1 in. off each face) | connected |
| 12 in. short of one centre (7 in. off the face) | `steel_connectivity` error |
| on the line, 18 in. above the column tops | `steel_connectivity` error |
| 4 in. short of the girder's face, with a clip that touches both | connected |
| the same, with the clip 1/16 in. clear of either | `steel_connectivity` error |
| parallel, 30 in. to one side | `beam_end_unsupported` warning |

**A beam end on a wood plate** (a level beam laid flat, up to 4 in. thick) is
followed down to what carries the plate. A stud, wall, slab or beam right under
the end, or one within 4 ft on each side, is accepted by position. Each phase
the end stands in is read, and the finding names a phase that leaves it open. No check here
looks at the plate's bending or crushing, and no code limit is applied: the
engineer confirms that the plate can span there. A sloped plate, or one that
stands on parts, isn't followed.

**Settings** (`checks.configureRules`): `connection_tolerance_in` on
`struct.steel_connectivity` (default 2 in., a modeling default, not a code
limit); `check_steel: true` on `struct.bearing_length`
measures every steel end as a seat.

**Statements on a beam** (instance or type values):
`struct.end_condition_start` / `_end` (`seated` or `free`),
`struct.start_support` / `struct.end_support` (a support's id, the same value the gravity load path reads, subject to the same geometric tolerance as an inferred connection),
`struct.separation_group` (different names never connect), and
`struct.boundary_condition: "Cantilever"` (one free end is expected when the other end is supported).

**Limits.** The model has no analytical nodes, rigid links or connection offset
vectors. Naming a support resolves ambiguity. An offset outside the configured tolerance still gets flagged for review. A connected
node is not moment restraint, capacity or a designed connection. Whether the
support is itself carried is not checked here. A separation joint narrower than
the tolerance is crossed unless `struct.separation_group` says otherwise.
Lines within 10 degrees of parallel connect only as one split line. The gravity load
path sends a beam end into a girder only where `struct.start_support` or
`struct.end_support` names that girder, and this rule reads the same value; a
plan crossing alone is neither a support there nor a connection here. Steel is
recognised by what the model states; a steel beam that states nothing is held to
the precast rule.

## Steel shapes catalogue

Typed section properties for every shape family of the AISC Shapes Database
(v16.0, which its readme states is consistent with the AISC Steel Construction
Manual, 16th Edition, 1st printing): `W`, `M`, `S`, `HP`, `C`, `MC`, `L`,
`2L`, `WT`, `MT`, `ST`, `HSS` (rectangular, square and round) and `PIPE`,
2299 shapes in all. It lives in `src/steel-catalogue/` and holds section
properties only: yield and tensile strength, modulus of elasticity and code
criteria are other records, and nothing here assigns one from a designation.

**Support by family** (catalogue means the property record and lookup; the
other columns are what already existed and were not changed):

| Family | Catalogue | Modeled geometry | IFC profile | Strength check |
| --- | --- | --- | --- | --- |
| W | yes | the eight bundled rows only (`sectionById`) | as before | none yet |
| M, S, HP, C, MC, L, 2L, WT, MT, ST, HSS, PIPE | yes | none | none | none |

A catalogue shape does not resolve through `sectionById` or
`memberSectionById`, so no model, drawing, schedule, load path or IFC result
changes because the catalogue exists. Drawing a new family is its own change.

**Getting the catalogue.** The package ships the schema, the importer and the
lookup; the shape data is imported on your computer from the AISC workbook:

```bash
node --import tsx tools/steel-shapes/import-aisc-shapes.ts path/to/Aisc-shapes-database-v16.0.xlsx \
  --report .steel-catalogue/summary.json
```

The import checks the header against the property glossary, refuses (and
writes nothing) on any blank cell, unknown family, missing or unexpected
property for a family, duplicate designation, or customary/metric cell that is
a dash in one block and a number in the other, and prints a summary: row
reconciliation, unique designations, the HSS forms, double-angle
configurations, how many metric cells agree with the converted customary cells
to the printed precision, and tabulated identities (`Ix = A·rx²`,
`ho = d − tf`, `rts²`). It writes `.steel-catalogue/aisc-shapes.json`
(git-ignored). Every imported property starts unverified; the CLI has no
catalogue-wide attestation option.

**Publishing into the existing library.** The importer can publish the
converted table into an existing `.mutinylib.json` scope through
`FileLibraryProvider`:

```bash
node --import tsx tools/steel-shapes/import-aisc-shapes.ts path/to/Aisc-shapes-database-v16.0.xlsx \
  --library path/to/firm.mutinylib.json --scope firm:acme
```

Use `--scope project:<id>` for a project library file. The target file must
already be a valid library bundle; the importer does not create a second store.
It publishes one `lookup_table` with slot `struct.steel_sections`, typed
customary and metric property columns, per-property verification evidence,
and the source citation. The standard `lookupTable` resolver selects a project
table over the firm's. A project table replaces the catalogue for that slot as
a whole. The importer reports each warning and never marks workbook data
verified.

**Recording a property review.** An engineer can record evidence for one
shape-property using the Structural add-on API:

```ts
const reviewed = recordSteelPropertyVerification(catalogueFile, "W16X26", "Ix", {
  method: "printed_reference",
  reference: "AISC Steel Construction Manual, 16th Edition",
  location: "Table and page checked by the reviewer",
  checkedBy: "Reviewer name",
  checkedAt: "2026-01-01T00:00:00.000Z",
  note: "Compared the printed customary and metric property values.",
});
```

This records an explicit assertion; the file format does not authenticate the
reviewer or establish professional licensure. The source value strings remain
unchanged, and the evidence is bound to both customary and metric strings. If
the designation, family, property key, unit/kind, source publication/release,
or either value changes later, the evidence becomes stale and the property is
refused until it is reviewed again. The current evidence records all of those
identity fields. Legacy v1 catalogue-wide attestations and v2 property records
without identity are retained as non-authorizing history; each property must
be explicitly reviewed again.

**Using a library table in a calculation or script.** A host that already has
the firm/project `EditorFirmLibraryPort` can list the existing `lookup_table`
items, select `struct.steel_sections`, and pass the selected table to the
calculation. The `ctx.calc` input accepts the same explicit payload:

```ts
ctx.calc({
  calc: "struct.simple_beam",
  inputs: {
    span_ft: 20,
    uniform_plf: 500,
    elastic_modulus_ksi: 29000,
    steel_section: { designation: "W16X26", catalogue: selectedTable },
  },
});
```

The calc validates the slot, table rows, property column units, and provenance,
then requires a verified `Ix`; E remains explicit. A missing, malformed or
unverified section property is a refusal. If a caller supplies both a selected
table and an explicit `moment_inertia_in4`, the calc refuses the ambiguous
inputs. `steelCatalogueFromSources` chooses an explicit inline table first,
then uses the kernel's project-over-firm rule; an invalid inline table is not
replaced by a library table. Scripts can receive a selected table as explicit
input, and the runnable `beam-steel-deflection` example demonstrates that
boundary with clearly fabricated, non-design data.

The shared ScriptContext does not currently expose the firm/project library to
every `ctx.calc` call, and model-driven Inspector/field-provider reads do not
carry a library policy context. Automatic library resolution in those shared
paths remains an open architecture question tracked by #1009. This change
leaves those shared contracts unchanged.

**Using it.**

```ts
import { loadSteelCatalogue } from "@permitzip/bim-pack-structural";

const catalogue = loadSteelCatalogue(JSON.parse(readFileSync(".steel-catalogue/aisc-shapes.json", "utf8")));
const req = catalogue.require("W16X26", ["d", "tf", "Zx", "Cw"], { verified: true });
if (!req.ok) return incomplete(req.message); // names each property and why: unknown, not_applicable, not_tabulated, unverified
const { Zx } = req.values; // { quantity (typed), raw ("38.4" as the source writes it), unit: "in3", verified, source }
```

- A **designation** is found by the manual label (`HSS10X8X1/4`), the EDI name
  (`HSS10X8X.250`) or either metric name, ignoring case, spacing and `×`. A
  manual label always finds its own shape. Any other name two shapes answer to
  (the source has two pipe names that do) is refused with both candidates.
- **One shape, two unit blocks.** The source's metric columns describe the same
  shape; they are kept as text beside the customary value and compared, never
  imported as a second shape. Values are stored as the source writes them
  (three significant digits) and typed through `@permitzip/bim-units`; the
  warping constant has its own kind, `warping_constant` (`mm6`, `cm6`, `in6`).
- **Not applicable is not zero.** The source's dash means a property does not
  apply to the shape; it is not stored, and asking for it refuses by name. Only
  the properties a family uses are required (`STEEL_FAMILY_SPECS`; an HSS adds
  `HSS_FORM_SPECS` for its form).
- **Double angles** keep their back-to-back spacing and orientation
  (`parseDoubleAngle`): equal legs, long legs back to back (`LLBB`), short legs
  back to back (`SLBB`), each spacing a shape of its own.
- **Validation status.** Each property is unverified until it has its own
  recorded evidence. The importer's cross-checks are consistency checks
  between two blocks of one source, not a comparison with the printed Manual.
  Warnings remain on the import report; source values are not corrected or
  verified automatically. Disagreement outside the importer’s rounding limits
  prevents verification, including when a table carries matching evidence text.
- `T_F` is the source's special-note flag, kept as given (`specialNote`): for
  `W` and `WT` it marks a flange thicker than 2 in., for `M` and `MT` a sloped
  flange. It is `null` for families that do not carry it.

A strength check asks for the properties it needs through `require`, turns a
refusal into an incomplete result (never a pass), and brings its own material
and criteria records.

## Limits

- One service-level load case. No load factors or combinations (scenarios,
  round 6), no live-load reduction, no lateral loads in the load path (the
  seismic base shear calc above takes its inputs as given).
- Deflection only when both E and I are given (never a default): elastic
  bending, constant EI, small deflections, no shear deformation, positive
  down. Live deflection uses the modeled live load only; total deflection uses
  dead + live + equipment. Ratios are calculated L/Δ values, not code limits.
  Missing stiffness omits deflection values. A beam carrying no live-loaded deck
  reports zero live deflection; a beam carrying a deck with missing or unknown
  occupancy omits live deflection and reports incomplete live loading rather
  than reporting zero. A girder carrying such a beam is incomplete too. No
  deflection limit is checked.
- Each beam's `deflection_input_status` (the Beam Schedule's INPUT STATUS
  column, and `deflectionInputStatus` in the load path read) says how far its
  deflections can be read. `Modeled`: both came from the modeled inputs.
  `Live incomplete`: part of the live load is unknown, so the total covers only
  the known loads and there is no live value. `Live unavailable` and `Total
  unavailable`: that one couldn't be calculated. `Unavailable`: neither could,
  or no load was counted. `Modeled` does not mean the loads are complete:
  one-way decks omit any weight not stated on the deck or its type. The load
  path names every missing self-weight. A metal deck also reports missing
  superimposed dead load. Foundation weights are omitted.
- A beam end bears on a column whose top, with its offsets, comes up to the
  beam's underside or within 50 mm below it, or a column that runs on past it.
  Only a beam that states no depth is given more: 600 mm below its height.
- A beam end bearing on a precast ledger beam's side ledge (an inverted tee on
  either side, or an L-beam on its left side) transfers its end reaction as a
  point load at that station onto the carrier girder, which is solved after the
  members it carries. Its underside must match the ledge top within 50 mm, and
  it must overlap the ledge positively; circular beam-support dependencies are
  blocked and reported in `problems`.
- A non-flanged beam (such as a spandrel panel) whose inner face meets a
  column's side face eccentrically (aligned longitudinally with the column,
  transversely within column half-size + member half-width + 50 mm, and with
  the column reaching the member's underside within 50 mm) bears on that column.
- Where other beams fill the gap, the column carries the end through them. A
  rafter on a stud wall's double top plate comes down on the stud under it. A
  sloped rafter need only meet the plate somewhere across its width. The stud
  must still be under the end in plan, within its own size and 50 mm. It then
  takes the whole reaction.
- Of several studs near an end on a wood plate, the one right under it takes it
  all: the stud whose body covers the end's centre line, else the only one under
  the beam's width. Stored positions are rounded, so it must cover by more than
  3 mm. Studs that overlap there can't be told apart: none gets the load.
- An end on a wood plate with no single stud under it is shared between the
  nearest stud on each side by distance, with the plate as a simple span: 4 in.
  from one stud and 8 in. from the other gives them two thirds and one third.
  `startSupport` or `endSupport` is then `{ kind: "plate", id, columns }`, whose
  shares add up to 1. Both studs must carry the plate, be within 4 ft of the end
  and stand together with it. If different phases or separation groups have
  different pairs, nothing is shared and `problems` says so. A stud or pair that
  stands in only one of the end's phases still gets its whole load, and `problems`
  names the phase with no support. The plate's bending
  and strength are not checked: check that it can carry the load to the studs.
- Every member on the way down must stand on the next: up to 3 mm apart counts
  as touching, because stored sizes are rounded. A wider gap, such as a missing
  plate, ends the path. Each must also be one structure with the beam and the
  members between: no two different `struct.separation_group` names, and phases
  that stand at the same time. The load path and the bearing checks share this
  test, and columns carry their compatible loads down to footings, pedestals,
  lower columns or transfer beams.
- The column's base also has to be at least 100 mm
  below the beam end's height (exactly 100 mm counts), so a post standing on the
  beam doesn't carry it. The 100 mm is a modelling guard, not a code requirement,
  and passing it says nothing of the connection's capacity. A shared level alone
  is not a bearing: the end is reported in `unsupportedBeamEnds` and no load
  passes down.
- One-way rectangular decks; beams square to the span; simple spans only.
- Footing and pedestal self-weight are omitted. Floor slabs and decks count
  their own weight where stated on the element or type, never from thickness.
  `problems` names each missing self-weight, plus missing superimposed dead load
  on metal decks.
- A post standing on a beam: when a column's base meets a single measured beam's
  top face (centre within 50 mm and never past the post's edge, outlines
  overlapping in plan, base within 1 in. above or 1/2 in. below the beam top),
  the gravity load path transfers the post's counted loads into that beam as
  point loads at its plan station before solving the beam. When multiple beams
  with resolved dimensions cross under the post, transfer is withheld and
  reported in `problems` (an unmeasured crossing beam without stated dimensions
  is noted and ignored in favour of a measured carrier). `struct.column_on_beam`
  still warns and names the beam(s): the warning is about position and transfer
  review, not strength. A post on a slab over a beam, or set deeper into one,
  still gets the `struct.footing_unsupported` error.
- `struct.prestressed_member`: gross (uncracked) sections; a lump-sum
  long-term loss with elastic shortening computed; one depression point at
  midspan or straight strands; normalweight concrete; no Vci / Vcw, stirrup
  design, horizontal shear at the topping, strain compatibility, mild steel,
  sections inside the development length, ledges, bearing, connections or
  handling. Section properties are typed until precast sections are in the
  catalogue (#1209); load factors are plain numbers (no combination engine).
- `struct.arm_stress`: elastic beam stress in welded steel boxes, held still,
  one ram to a link, in one upright plane. It leaves out the weight of the rams
  and hangers, hydraulic limits, brackets, welds, pins, shock, slewing,
  buckling, fatigue and tipping. A box's weight is taken as steel. The peak is
  sampled every 50 mm and at each place a force enters. Not a rating.
- `struct.wood_beam`: dead plus one live load, and dead load alone at a load
  duration factor of 0.9; no other combinations. The full shear at the support
  is used. No posts or axial load, uplift, notches, holes, connections, ply
  fastening, bearing under point loads, vibration or fire, and no sloped,
  continuous or overhanging members. The engineer states CF or CV, CM and the
  deflection limits. Written to the 2018 NDS, not compared with later editions.
- Beam ends are network nodes of their own (`<beamId>@start`), because one
  edge factor can't split a beam's loads case by case. Open gaps are listed in
  the internal design note, "Foundation gaps found".
