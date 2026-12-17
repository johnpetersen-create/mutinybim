# Review and carry two synthetic campus footprints

## What the merged campus already does

Reviewed Showcase on upstream `fa46bbb6`, which contains the #537 merge
`09d7aa6d`. The live synthetic seed produced revision 1852 with 2,136 records.
The retained ground footprints were about 17.32 × 8.79 m and 36.83 × 24.64 m
for Studio and Data Hall respectively. The flagship seed was not changed.

| Scope | Existing executable evidence | Boundary |
| --- | --- | --- |
| Building A, Design Studio | `slab-l1-main`, native L1 and L2 studio spaces and drawings, mounted studio equipment and native routes, and the `zone-thermal-rtu1` native thermal zone | A real model seed, not a generic studio recipe or evidence that every discipline can export by building |
| Building B, Data Hall | `slab-dh-l1`, ten native `sp-210` through `sp-219` spaces, a structural framing sheet (S-151), the plan and campus context (A-151), and E-152/M-152 for data/electrical and cooling routes | The tray and busway are explicit route domains. Busway is a coordination envelope, not an electrical rating or a connected circuit. The independent `data-hall-route-review` script checks bounded route continuity |
| Shared site and project | Native grading and site figures, one shared local datum and campus overview, shell/MEP stage attribution and aggregate activity/cost/deliverable sheets | Existing A and B ground slabs both point to `L1`. Views can use crops, but a crop is not a building ownership boundary. The current native IFC writer makes a single `IfcBuilding` |
| Deliberate draft evidence | `det-campus-b-slab-ocr-draft` is a draft geotechnical reading | Do not use it as design capacity, sign-off or approval |

See the [existing data hall route limits](DATA-HALL-ROUTING.md) for what the
route script does and does not check.

## Reuse the footprint handoff

1. Run `campus-footprint-handoff` on the synthetic Showcase. It returns the
   exact source model and saved revision, common local datum, and only the
   named building footprints. The original ground level ID can be shared.
   The reported storey key adds the known building slug so the two grounds
   do not become one simply because `L1` matches.
2. In a separate synthetic test model, use a known local level as the common
   datum. Copy each reported building ID, type label, bounds and thickness
   into the `footprints` constant, checking the target coordinates. Update
   the example's target datum ID if needed. No site CRS or real scan is copied.
3. Run without the stage parameters to review the bounded plan on that
   target. Add the reported model ID and revision to preview the edits, then
   use the ordinary approval. Read the target levels, slabs and named IDs.
   Distinct deterministic levels and slab IDs are created at the common
   datum, but only when their scopes do not overlap. On repeat, exact native
   records stay unchanged. Unexpected or partial saved geometry is refused.

The scaffold covers the explicitly copied slab footprints, not building
certification, discipline handoffs, a new native Building kind, grouped IFC
export, survey transforms, drawing issuance or engineering loads. Building
type is a reviewer-supplied label in the handoff, not a restriction on shapes
or a new native metadata field. This copies no walls, equipment, systems,
determinations or private notes, and does not run an engineering analysis.

## Carry a named discipline scope into review

`campus-discipline-handoff` is a read-only follow-up on the existing
Showcase. Supply explicitly named native levels, an anchor footprint, and
selected spaces, structural anchors, equipment, zones, and system members
for each synthetic building. A record is not in scope just because its
level name agrees. The report checks its actual level ID and the existing
insertion point, straight axis, fitting ports, or drawn space outline in the
building rectangle. This is plan-anchor evidence, not solid containment.

The Studio example checks the named ground zone's four spaces and exact
serving RTU. If a member or the serving unit is missing or out of scope,
that relationship stays unresolved. The Data Hall example identifies one
cooling leg that begins outside its building footprint and does not invent
a hall thermal zone. Tray runs are marked as coordination only. Omitted
systems, flex curves, other shapes, clearance, complete loop topology and
building analytics are not inferred. A partial system is not split, copied or
converted into a building-only system.

Keep the exact model ID, saved revision and separately named building/storey
keys with the report. An `expected` pin refuses after the model changes.
These facts can inform a later scoped thermal model and replay through the
existing EnergyPlus compiler, but are not prepared epJSON, a zone-load result,
or evidence that any equipment runs in EnergyPlus. Separate run evidence is
already tracked by #474/#513. No model or worker change happens here.
