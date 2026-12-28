# Editing imported reinforcement

Enable the RC add-on and import the IFC into an editable MutinyBIM model. Use
`ctx.read("rc.bbs_schedule", {})` to find the set's `elementId`. A linked
reference alone has no editable bars.

Straight bars from `building.rebarMat` import as editable paths when the body
is one solid circular extrusion with consistent dimensions. A cut, hollow,
incomplete or conflicting body stays linked. Saving an edited path exports a
swept disk. Missing steel grades appear as **Unspecified** in the schedule
and missing grade and surface attributes stay unset on export.

Inspect the set using `ctx.read("rc.rebar_geometry", { id, index: 0 })`.
The index is zero-based. Coordinates and diameters below are in millimetres.

* **paths** returns the selected physical bar, including its world-space
  centreline, any circular spans, and its layer. This also works for older
  imports without a saved placement frame.
* **parametric** returns the construction spec. Edit spacing, count, dimensions,
  overrides and additions using the ordinary set commands. For example,
  `ctx.edit({ type: "rc.update_rebar_set", id, spacingMm: 175 })`.
  Here a move index identifies a base slot, including any omitted slots.

## Independent IFC paths

The following BIMScript operations assume a set in paths mode. Each operation
is independent. Inspect the preview and the updated schedule before applying.

```ts
// Translate bar 0 without changing its bends or moving the other bars.
ctx.edit({ type: "rc.move_rebar_bars", id,
  moves: [{ index: 0, deltaMm: { x: 0, y: 25, z: 0 } }] })

// Change the section of every bar in the set.
ctx.edit({ type: "rc.update_rebar_set", id, diameterMm: 16 })

// Replace the entire centreline of bar 0 with a new open, filleted path.
ctx.edit({ type: "rc.update_rebar_set", id, pathEdits: [{
  index: 0, filletRadiusMm: 80,
  pointsMm: [{ x: 100, y: 100, z: 100 }, { x: 1100, y: 100, z: 100 },
             { x: 1100, y: 100, z: 500 }]
}] })
```

A replacement designates the mark as custom shape 99. Supply `closed: true`
for a loop without repeating the first point. For a sampled circular path
supply its matching `arcs` (start, end, sweepRad) in place of a fillet radius.
Omitted spans become straight segments. Duplicate indices, invalid curves and
mixed distribution edits reject the whole replacement.

New IFC exports of native sets include their construction layout. On import
the add-on checks each physical sweep, bend, cut suffix and layer before
enabling parametric edits. Missing or stale layout data leaves the independent
paths editable. No spacing or bar array is inferred from the first path.
