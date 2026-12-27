# Residential wood structures

What MutinyBIM does for a light-frame wood house, and what it refuses. Every
answer is read off the model when you ask, so it follows an edit. Nothing here
is for construction, and nothing here replaces the engineer who states the
loads, properties and capacities.

Start with the example. It takes one two-story house from its walls to its
lumber list, then changes the house and reads it again:

```bash
npm run example -- residential-wood-house
```

The same house is on Showcase sheets S-615 to S-618.

## The order of work

1. Record the codes: NDS 2018, SDPWS 2021, IRC 2021 and ASCE 7, each with its
   source ([Code of Record](STRUCTURAL-CODE-OF-RECORD.md)). A check whose
   edition isn't confirmed is refused. No edition stands in for another.
2. Frame the walls, floors and roof: `structural.frameWall`, `frameFloor`,
   `frameRoof`. Openings get headers, jacks, trimmers and cripples.
3. Check members: `structural.designWallStud`, `designWallHeader`,
   `designFloorMember`, `designRoofMember`.
4. Carry loads down: `structural.gravityTransfer`, then
   `structural.lateralSystem` for wind and seismic.
5. Brace by rule where the house allows it: `structural.wallBracing`. It is an
   alternative to designed shear walls, not an addition.
6. Connect it: `structural.connectors`, `checkWoodConnection`,
   `checkWoodBearing`.
7. Coordinate it: `structural.fireBlocking`, `structural.framingCuts` and
   `checks.clashes`.
8. Order it: `structural.woodCutList`, and the schedules on sheets.

## What works, and where it stops

| Subject | Works | Refused, or not looked at |
| --- | --- | --- |
| Walls | Studs, plates, corners, backing, headers, jacks, sills and cripples round openings; stud and header checks by the NDS | Lateral load on studs; fire design |
| Floors | Joists, girders, posts, rims, blocking, headers and trimmers at holes | Openings hosted in the slab; cantilevers; vibration |
| Roofs | Gable, hip and shed roofs; ridge board or beam; birdsmouth seats; openings; placed trusses checked for fit | Valleys, dormers and other non-convex roofs; truss design; hip member design |
| Members | Sawn lumber, glulam with its volume factor, composite lumber and I-joists on stated values for simple spans. Shear at up to three declared I-joist web holes using the maker's reference resistance before load duration | Continuous and cantilevered members, web holes without ratings, NDS 2024 |
| Gravity | Reactions from roof to footing, with equilibrium shown and posts still needed listed | Load combinations, live load reduction, trusses; a bearing is a place, not a strength |
| Shear walls | Segmented, perforated and force transfer round openings; unit shear, aspect, chords, hold-downs, sill, collectors | Deflection with force transfer; two faces of sheathing; gypsum and other panels |
| Diaphragms | Unit shear, chords, sloped chords, open fronts, deflection of a solid rectangle | Deflection with an opening or another shape; high-load diaphragms |
| Stories | Drift of walls and diaphragm together, story-to-story strength, torsional irregularity | Forces: the engineer states them. Drift where either part above is refused |
| Prescriptive bracing | R602.10.1 to R602.10.5: lines, spacing, panels, partial credit, adjustments, ends | Portal frames and alternate panels (R602.10.6), veneer above the first story, cripple walls, angled walls |
| Connections | Nails, screws, lag screws and bolts by NDS Chapters 11 and 12; bearing by 3.10; stated product capacities against the reaction at the real end | Any manufacturer's catalog; anchors in concrete; the wood member at a connector |
| Services | Each straight run against the member it cuts, by R602.6, R502.8, R802.7 and P2603.2.1 | Flexible runs, device boxes, truss members, engineered wood |
| Fire blocking | R302.11 places and blocks, R302.12 draftstops on request, services through a block | Chimneys, soffits without framing, stair stringers; any fire rating |
| Lumber | Cuts by size, stock to buy, pieces too long for stock | Waste, sheathing, fasteners, trusses |

## Meant to touch, or a clash

A rafter seated on a plate, a hanger on its header and a pipe in a hole within
the limits are meant to touch, and the wood checks don't report them. The
shared service clash check still lists every run inside the framing. What the
wood checks do report: a hole or notch past the limit, a member cut right
through, and framing that stands in another wall's studs or plates. Each
says what the trade can do and what the engineer can do. Nothing is moved or
cut for you.

## Where the numbers come from

The clauses are cited on each calculation and schedule. The standards' tables
of design values, nominal unit shears and bracing lengths, and every
manufacturer's ratings, are typed by the engineer with a source. They are not
in the code.
