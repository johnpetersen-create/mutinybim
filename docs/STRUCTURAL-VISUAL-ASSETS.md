# Structural visual library

Detailed 3D pieces for wood framing, engineered wood, trusses, connection
hardware, steel and foundations. Each is an ordinary built-in part you can
place, resize, save and inspect. In 3D it is drawn in detail, from its own
sizes.

**Every piece is a generic illustration.** None is a maker's product. None
states a capacity, a nailing schedule, an approval or an equivalence. The five
trusses show how a truss looks and are not designed.

![A framed slice of building with trusses, joists, a beam and footings, drawn in detail](images/structural-visuals-detailed-light.webp)

## Use it

1. Open **Library**, then **Visual assets**.
2. Choose **Structural**. Narrow the list by category, material or component,
   or search.
3. Choose **Place**, then click in the model.

**Attach to Selected** gives a part type you already have the detail of a
library piece. It is refused, with the reason, when the type lacks a size the
piece is drawn from, or when its body differs from the piece by more than 25 mm.

In a script, `rendering.visualAssets(ctx, { domain: "structural" })` lists them
and `equipment.place` places them by `partTypeId`. See the example
`structural-visual-assets`. The Showcase has them on sheet S-660.

## What is in it

| Category | Pieces |
| --- | --- |
| Dimensional lumber | 22: studs, plates, treated sill, joists, rafters, ridge, headers, posts, built-up members, blocking, bridging, collar ties, purlins and struts, a framed opening |
| Engineered wood | 12: LVL, PSL, LSL, glulam, I-joists (plain, stiffened, with round and duct openings), rim board |
| Trusses | 5: fink, scissor, mono, parallel-chord floor, and a connector plate |
| Connection hardware | 14: hangers, ties, angles, hold-down, strap, post base and cap, anchors, plate washer |
| Steel | 6: W-section beam and column, HSS beam and column, pipe column, base plate |
| Foundations | 4: pad footing and pedestal, strip footing and stem wall, column anchorage, wall dowels |
| Masonry | 8: concrete block (full, half, corner, bond beam, lintel), clay brick, a running-bond wall section, a precast lintel |
| Reinforcement | 5: straight bar, bar with a 90° hook, closed tie, flat mat, column cage |
| Cold-formed steel | 7: lipped stud, track, joist, hat channel, strap, clip angle, a two-stud wall bay |

## Two shapes, two jobs

A part has a plain body and a detailed model.

- **The plain body is the part.** Clash checks, quantities, schedules, drawings,
  IFC and fabrication read it. So do checks and calculations that read a part.
- **The detailed model is only a picture.** Nothing reads it back. Drawing a
  hold-down doesn't tell a check that the wall has one.

Wireframe and hidden line views show the plain bodies. Shaded and realistic
views show the detail. A sheet prints plain bodies. Guests get plain bodies.

When a size falls outside what a piece was drawn for, or its sizes can't go
together, the part shows its plain body. So does a part whose piece is missing,
for instance when the structural add-on is off.

## Sizes, origins and holes

Lengths are millimetres, z is up. Each piece says where its origin is, for
example "The middle of the seat against the face that carries it". The mesh is
made again for each size, never scaled: a longer strap has more nail holes, and
a hole stays round. Parts of equal size share one mesh.

## Add a piece

Pieces are in `packages/bim-pack-structural/src/visual-assets`. Describe one
with its parameters, plain body, origin and a `draw` function, using the shared
shapes in `sculpt.ts` and the paints in `stock.ts`, and add it to its list. The
tests then check its winding, its bounds against the plain body, its words and
that no other piece has its shape. A new kind of detail in another trade can use
the same `kernel.part_visual` add-on point.

A piece stands for a maker's product only with that maker's permission and a
source for each size. Its asset then says `dimensionBasis: "verified_product"`.
None does today.

## Limits

- Native beams, columns, walls and footings keep their own shapes. This library
  adds parts; it doesn't dress those elements.
- W-section and HSS sizes are illustrative.
- In a model of more than a few thousand solids, a part shows its detail only when the camera is near it, and its plain body from afar. On S-660, "Beam, Hangers and Post Cap" shows the detail; the wide views mostly show plain bodies.
- A part drawn in detail costs its own draw calls. The framed slice on S-660
  cost about 10% more draw calls than its plain bodies when everything was drawn in detail. A whole building of such parts was not measured.

[Decisions and their reasons](structural-decisions/visual-assets.md).
