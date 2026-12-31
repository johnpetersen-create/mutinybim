# @permitzip/bim-pack-civil

The MutinyBIM civil proof pack (Apache-2.0). It exists to prove that a whole discipline can be
added through the add-on contract (`@permitzip/bim-pack`) with no edit to the kernel; CI holds
it to that (`packages/bim-kernel/__tests__/c5k-proof-pack-isolation.test.ts`).

## What it does

- **Classes** (`civil.*`, each with an IFC 4.3 hint): storm inlet, manhole, outfall, storm
  pipe, alignment, catchment.
- **Model.** Inlets, manholes and outfalls are parts of the pack's structure types (pipe
  connectors, rim and invert parameters); storm pipes are the kernel's run segments routed
  between them on a `civil.storm` system in reinforced concrete pipe (`civil.rcp`); catchments
  are outlined zones with C or a surface in `values`; the system carries the design storm and
  minimum slope. An alignment is a path placement with stations, arcs and a vertical profile.
- **Runoff.** The rational method Q = C·i·A, exact in SI (the US habit of reading ac·in/h as cfs
  is 0.83 % low; the calc shows both). C comes from the catchment, or from its surface type.
- **Network.** A network to total on the adapter point: the kernel's `serviceNetworkTotals`
  carries runoff inlet → pipe → manhole → outfall; pipe direction comes from the network, not
  the drawing; the fall check is the kernel's gravity regime; one catchment edit re-totals only
  its path to the outfall.
- **Checks and calcs.** Lint rules `civil.inlet_overloaded` and `civil.slope_below_minimum`;
  calcs `civil.rational_runoff`, `civil.manning_full_capacity`, `civil.surface_cut_fill`, and
  `civil.culvert_hydraulics` (FHWA HDS-5 circular/box inlet & outlet control headwater,
  roadway overtopping/freeboard, outlet velocity, and live `CALC_SHEET_POINT` block).
- **Stationing.** Station of a point, point at a station, `10+00.00` / `1+000.000` labels, on the
  kernel's published placement math.
- **Grading surfaces.** LandXML 1.2 TIN surfaces (`Pnts` + `Faces`) for existing and proposed
  ground, stored as `civil.grading_surface` elements. Cut, fill and net over the plan overlap.

## Grading surfaces and earthwork

For a georeferenced provider bundle, `ingestSiteContextBundle(bundle, origin)` returns a
visual-context patch and optional grading surface. It throws before projection if any layer
is marked as simulated, including a mixed live and synthetic response. To inspect an offline
fixture, use `previewSiteContextBundle(bundle, origin)`. Its `previewOnly` result carries
attribution, massing, imagery and a terrain mesh without a grading role or model identity.

`civil.import_landxml_surfaces` reads a LandXML 1.2 file and writes one element per TIN. A
point's text is **northing, easting, elevation** (LandXML order). Easting is plan x and northing
is plan y, the same frame as the rest of the model. The length unit comes from `<Units>`
(`foot` → `ft`, `meter` → `m`, and the other LandXML 1.2 length tokens bim-units knows).

**US survey feet** (`USSurveyFoot`) are not a bim-units length. They are converted to metres at
the defined ratio 1200/3937 and stored as metres. The international foot is a different length,
so a survey-foot file is not stored as `ft`. The import note says so.

A surface named like "Existing" or "EG" is marked existing; "Proposed", "FG", "finish" or
"design" is marked proposed. Pass `roles` to say so yourself. Anything else stays unassigned
until you do.

**Temporary ground.** Save an open cut or a stockpile as a proposed surface, then set the phase
it is dug in and the phase it is filled in (`building.setPhases` in a script, or the
`set_element_phases` command). Plans of its own phase draw it. Checks of the finished design
(pipe cover, storm rims, slopes, accessible stalls, pad drainage and ponding) leave it out.
A demolished inlet or basin cannot drain or explain away a pocket in the finished ground.

**Volume.** `civil.surface_cut_fill` (and `cutFillBetween`) reports cut, fill and net in cubic
yards and cubic metres, plus the overlap area. Net is fill minus cut: positive is material to
haul in, negative is material to haul off.

The method is the prismoidal volume on the composite TIN. Every triangle of one surface is
clipped, in plan, against every triangle of the other. Each piece of that overlay lies in one
triangle of each surface, so both are planes there. The signed volume of that prism is

```text
V = A · (Δz1 + Δz2 + Δz3) / 3
```

where A is the plan area and Δz is proposed elevation minus existing elevation at the three
corners. Where Δz changes sign inside a triangle, the triangle is split on the zero contour so
cut and fill are not netted in one prism. On planar facets this is exact: a fine grid approaches
the same quantity and adds a cell-size error this overlay does not. The code comment on
`cutFillBetween` says the same thing.

Only the ground **both** surfaces cover is in the volume. Ground only one of them covers is
reported as no overlap and adds nothing. A vertical face has no plan area and adds nothing.

**Worked example: partial overlap.** Two synthetic 10 ft × 10 ft pads, both flat. The existing
pad covers x = 0 to 10 ft, the proposed pad covers x = 5 to 15 ft, both cover y = 0 to 10 ft,
and the proposed pad is 1 ft higher.

| Quantity | Value | Why |
| --- | --- | --- |
| Existing area | 100 ft² | 10 ft × 10 ft |
| Proposed area | 100 ft² | 10 ft × 10 ft |
| Overlap area | 50 ft² | the strip x = 5 to 10 ft, 5 ft × 10 ft |
| Fill | 50 ft³ | 50 ft² × 1 ft |
| Cut | 0 ft³ | the proposed pad is nowhere below the existing one |

Fill is 50 ft³, not the 100 ft³ of a whole pad. The other half of each pad has ground from only
one surface, so there is no height difference to measure there. It is left out of the volume. It
is not measured as zero depth. Check the reported overlap area against the area you meant to
grade before you use the volume. The test `counts only the overlap, not either surface's full
area` in `__tests__/c5v-landxml-cutfill.test.ts` holds these numbers.

**Worked example: topsoil stripping + subgrade excavation.** For a staged earthwork walkthrough on
a synthetic 10 m × 10 m pad (`0.20 m` strip = `20 bank m³`, plus `0.50 m` subgrade cut below the
stripped surface = `50 bank m³`, total `70 bank m³` rather than `90 bank m³`), including bank vs.
loose/compacted volume notes and a missing-coverage check, see
[`docs/guide/topsoil-stripping-subgrade.md`](../../docs/guide/topsoil-stripping-subgrade.md).

**Preliminary.** This calculation is not for a permit set or a bid. Check the surfaces, the
overlap area and the volumes first. The calc repeats the warning on every run.

**Not in this slice.** Spot elevations and slopes as their own objects, contours, corridors,
mass haul, a shrink or swell factor, and drawing the TIN in plan or 3D. A 2D uniform grid and
per-triangle AABB prefilter prune non-overlapping triangle pairs, and each surface stays under
8,000 triangles (`MAX_TIN_FACES`) and 16,000 vertices (`MAX_TIN_POINTS`). LandXML 1.2 invisible
faces (`i="1"`) are skipped with a note. That pass is on demand; it is not an edit of the
building model and it does not scan the other elements. Overlapping triangles inside one surface
are counted twice — a TIN shouldn't do that, and this slice doesn't check.

## Bucket cuts

`civil.bucket_cut` takes one bucket bite out of a proposed surface. In a script, use
`civil.bucketCut`. The bite is a rectangle square to the model axes. It tapers from nothing at its
rim to full depth at its centre, so it holds width × length × depth / 3. The surface is cut and
joined back up: no gaps, no overlaps, and the same outer edge.

**Haul.** You give the swell range, the density in place, and one truck's payload and body volume.
Nothing is assumed. The surface keeps each bite. The `civil.grading_surfaces` read totals them by
label, phase and truck, in `haul`. Loads are rounded up after the bites are added together.
Building the surface again under the same id starts from uncut ground, with no bites on it.

**Rebuilding ground.** Keep the original uncut proposed surface record. Each new receipt
stores its centre, width, length and depth in model millimetres under `replay`. Its version 1
id uses the surface id and version, cut number, resolved phase and geometry. Two passes in
the same spot each remove their full depth, even in one batch.

In BIMScript, save `const original = ctx.model.get(surfaceId)` before the first cut.
After digging, `civil.replayBucketCuts(ctx, original)` reads the live receipts and
returns terrain points in `linearUnit` and zero-based triangles. The original has to
match the first recorded surface version. C-109 checks this reconstruction against
every point and triangle in the excavated pad.

From this package, call `replayBucketCuts(originalRecord, bucketReceipts(savedRecord))`.
It returns `{ ok: true, surface }` with a decoded grading surface. It applies a complete
history or prefix in saved cut-number order, even when the rows were shuffled. The order
matters because different triangle splits can reach the mesh limit at different times.
An invalid, repeated or missing intermediate receipt stops the whole rebuild. Older receipts
without geometry still count toward haul. The grading read includes a `replayWarning` for
them, and replay returns `{ ok: false, legacy: true, reason }` explaining why they can't be
replayed. Reconstruction makes no model edits. New cuts still need the current surface
version and all the checks below.

**What stops a bite.**

- Any part of it has no ground under it.
- It passes over a pipe, a pipe fitting, or a part that takes a pipe (a manhole, inlet or valve).
  Depth is not compared, so a deep pipe stops it too. If a pipe has no outer diameter
  (`geometry.outer_diameter_mm`), it counts as twice as wide, because concrete pipe is named by its
  inside size.
- The surface changed since you read it, or doesn't exist in the chosen phase.
- The surface would pass 8,000 triangles. Passes a few centimetres apart get there in about ten
  bites, because each one splits the edges of the last. Passes on a grid don't.

**Not checked.** Cables, ducts, foundations and linked models. A pipe added after the bite. Soil
strength, slope stability, shoring and what a machine can lift or reach.

### Kernel gaps this slice did not paper over by editing the kernel

A civil change must not also modify `packages/bim-kernel` (the proof-pack rule). These are why
the mesh lives on the add-on's element instead of a kernel type:

- A pack parameter (`ParamValue`) is a number, a flag or a string of at most 400 characters
  (`set_element_values`). A TIN does not fit.
- Element-kind shape forms the kernel names are plan `point` and `points` (`Vec2`), not a 3D
  indexed mesh. The open forms `civil.tin_vertices` and `civil.tin_faces` are kept and not
  interpreted. Conflict detection of authored fields sees scalars and plan points, not the mesh.
- `kernel.surface_face` is a horizontal building face (a slab, a ceiling), not terrain.
- bim-units has the international foot and no US survey foot. Conversion at import is the
  workaround; adding `ftUS` would be a units change, not this slice.
- Merging the kind into `AddOnElementTypes` would put `civil.grading_surface` on
  `ElementKind`. The kernel's `ELEMENT_KINDS` list is exhaustive (`MissingKind extends never`
  in `registry/element-kinds.ts`), and a kernel test builds a `Record<ElementKind, …>`.
  Either change is a kernel edit, so this slice doesn't merge the kind. The record is stored
  as a kind the kernel keeps without naming, which is what `elementKindsInForce` already says
  to do.

There is no kernel command that writes an arbitrary add-on shape, so the pack command writes
the record itself through the published edit path (`draftElements` / `finish`). Creating one
still waits until every peer stores add-on shapes (`kinds:addon_shapes`).

## Limits

- One design intensity for the whole network; no time of concentration, so peaks add
  (conservative). Small catchments only (the rational method's usual limit, about 200 acres).
- The slope check uses the structures' inverts; a pipe's own end inverts, drops and a pumped
  flag are not read. Open contract items: the internal design note,
  "Foundation gaps found".
- Grading is TIN-to-TIN cut and fill over the overlap only. No corridors, mass haul, shrink or
  swell, spot-elevation objects, or a drawn surface. See "Grading surfaces and earthwork".
- Earthwork volumes are preliminary.
- Synthetic test data only (`demo-site`).

### Trapped surface water (drafting check)

`civil.water_trapped` warns at proposed grading TIN pockets deeper than the
chosen `minPondingDepthMm` rule parameter (25 mm by default; a drafting choice,
not a code limit), and when a surface/pocket cannot be proved. The
`civil.grading_diagnostics` pack read and `civil.gradingDiagnostics` script helper
return `ponding` per proposed surface with exact model-mm coordinates, spill,
depth, area (mm²), volume (mm³), classification, and excluded checks. Use the
read's `minPondingDepthMm` option to choose its analysis threshold; it defaults
to 25 mm independently of lint session overrides. The existing
`surfaceId` option filters the returned pocket reports, not the overlap check.

A known inlet rim is an outlet elevation, not a hydraulic-capacity proof.
Unknown rim, holes and ambiguous overlapping proposals do not silently
become drains. A simple declared holed-free `civil.basin_base` footprint can
record intended ponding; it does not approve that basin's design. The
`basinId` is a representative (the first fully covering valid supplied outline;
the native model reader supplies ID order). `coveringBasinIds` lists all
fully covering design basin IDs in sorted distinct order. Multiple IDs are not
exclusive storage ownership, and each physical pocket must be counted once. Water
leaving the surface has no verified downstream path. Curbs, walls and other
non-terrain solids, rainfall, capacities and infiltration are excluded.
