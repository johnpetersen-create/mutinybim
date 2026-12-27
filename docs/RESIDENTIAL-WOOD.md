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

A second example starts from a truss supplier's reactions and follows them to
the footings, designing the stud packs, post and girder on the way (Showcase
sheet S-624):

```bash
npm run example -- residential-wood-load-path
```

## The order of work

1. Record the codes: NDS 2018 or 2024, SDPWS 2021, IRC 2021 and ASCE 7, each with its
   source ([Code of Record](STRUCTURAL-CODE-OF-RECORD.md)). A check whose
   edition isn't confirmed is refused. No edition stands in for another.
2. Frame the house: state the lumber and spans, read
   `structural.proposeHouseFraming` and store it with `applyHouseFraming` (in
   the editor, **Set up house framing**). Or frame one at a time:
   `structural.frameWall`, `frameFloor`, `frameRoof`. Openings get headers, jacks, trimmers and cripples.
3. Check members: `structural.designWallStud`, `designWallHeader`,
   `designFloorMember`, `designRoofMember`, and `designRafterTies` where rafters
   push on a ridge board.
4. Carry loads down: `structural.gravityTransfer`. Put packs under the
   concentrated loads with `proposeStudPacks` and `setStudPacks`, and design
   what the path loads with `designPathMember`. Then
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
| Walls | Studs, plates with stated laps and splices, corner and tee details, backing for fixtures, beam pockets, headers, jacks, sills and cripples round openings; stud and header checks by the NDS; stud packs under concentrated loads, with wind on the wall | Fire design |
| Floors | Joists, girders, posts, rims, blocking, headers and trimmers at holes (drawn or hosted), stated cantilevers, edges at an angle | Curved edges; sloped floors; vibration |
| Roofs | Gable, hip and shed roofs; gables that cross, on valley rafters or built over; rafter and collar ties; purlins; ridge board or beam; birdsmouth seats; openings; placed trusses checked for fit, with the supplier's reactions by load case | Dormer walls standing on rafters; truss design; the skew at a hip or valley hanger |
| Members | Sawn lumber, glulam with its volume factor, composite lumber and I-joists on stated values, by NDS 2018 or 2024. Beams over any number of supports, with overhangs, live load patterns and uplift. Studs, posts and packs with axial load and bending together. ASD, and LRFD where the values are stated for it. Shear at up to three declared I-joist web holes in `struct.wood_floor_member`, using the maker's reference resistance before load duration | Web holes without ratings; tapered and curved members; `struct.wood_beam` is still NDS 2018 only |
| Gravity | Reactions from roof to footing, one load case at a time, with equilibrium shown and posts still needed listed. Truss reactions enter as the supplier states them. The ASCE 7-16 and 7-22 basic combinations and live load reduction are applied when a member is designed | Wind, snow and seismic loads that nobody stated; the sideways half of a truss reaction goes no further than its bearing, and is reported |
| Shear walls | Segmented, perforated and force transfer round openings; unit shear, one or both faces sheathed, aspect, chords, hold-downs, sill, washers, collectors | Deflection with force transfer; sheathing other than wood structural panels, but for gypsum wallboard opposite them |
| Diaphragms | Unit shear, chords, sloped chords, open fronts, deflection of a solid rectangle | Deflection with an opening or another shape; high-load diaphragms |
| Stories | Drift of walls and diaphragm together, story-to-story strength, torsional irregularity | Forces: the engineer states them. Drift where either part above is refused |
| Prescriptive bracing | R602.10.1 to R602.10.5: lines, spacing, panels, partial credit, adjustments, ends, mixed methods, walls at an angle. R602.10.6: portal frames, alternate panels and veneer above the first story, on stated hold-down and strap forces, with each panel's construction compared with its figure. R602.9 and R602.10.10: cripple walls. A line designed as a shear wall instead | Panel connections (R602.10.8) and supports (R602.10.9), SDC E, wind of 140 mph or more, a townhouse in SDC D with veneer above the first story |
| Connections | Nails, screws, lag screws and bolts by NDS Chapters 11 and 12; bearing by 3.10; stated product capacities against the reaction at the real end | Any manufacturer's catalog; anchors in concrete; the wood member at a connector |
| Services | Each straight run against the member it cuts, by R602.6, R502.8, R802.7 and P2603.2.1 | Flexible runs, device boxes, truss members, engineered wood |
| Fire blocking | R302.11 places and blocks, R302.12 draftstops on request, services through a block. Stated by the engineer and measured against the framing: soffits, blocks placed between stair stringers, chimneys (R1003.18, R1003.19), chases, two-family cornices, the lining of a space under a stair (R302.7). A listed assembly you supply is checked against the rated shaft or wall it is for | Finding a chimney, chase or soffit nobody stated; working out any fire rating; reading a listing for you; the lining's joints, fasteners and finish |
| Lumber | Cuts by size, stock to buy, pieces too long for stock | Waste, sheathing, fasteners, trusses |

## Meant to touch, or a clash

A rafter seated on a plate, a hanger on its header and a pipe in a hole within
the limits are meant to touch, and the wood checks don't report them. The
shared service clash check still lists every run inside the framing. What the
wood checks do report: a hole or notch past the limit, a member cut right
through, and framing that stands in another wall's studs or plates. Each
says what the trade can do and what the engineer can do. Nothing is moved or
cut for you.

## When a design goes out of date

A saved design keeps the loads, spans and stud spacing it was made for. Move a
wall, change a truss revision or edit a load, and each design it reaches says
STALE with the reason. The others don't. A design with something missing says
INCOMPLETE and prints no ratio.

## Where the numbers come from

The clauses are cited on each calculation and schedule. The standards' tables
of design values, nominal unit shears and bracing lengths, and every
manufacturer's ratings, are typed by the engineer with a source. They are not
in the code.
