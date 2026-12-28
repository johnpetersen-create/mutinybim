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

Wood products and connections have two of their own (Showcase sheet S-626): a
catalog of design values and what a new revision does to a design, and the
anchors in concrete under sills, hold-downs and posts:

```bash
npm run example -- wood-product-catalog
npm run example -- wood-anchors
```

Another sorts the services through two floors and finds another way for a pipe
that cuts the joists (Showcase sheet S-627):

```bash
npm run example -- wood-service-coordination
```

The last asks how far a house has got and what it is built from, then changes
a window and asks again (Showcase sheet S-639):

```bash
npm run example -- wood-house-status
```

The next lays a house's sheathing, counts its nails and lists what to buy with
made-up prices, then widens a window (sheets S-641 and S-642):

```bash
npm run example -- wood-panels-and-purchase
```

One more keeps engineering checks with the model: a joist at the pipes through
it, bolts loaded beside their centre, a truss and a rafter pair (Showcase sheets
S-643 and S-644):

```bash
npm run example -- wood-engineering-checks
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
   push on a ridge board. Keep the design values in a
   `structural.woodProductCatalog`, and take a copy with `woodProductValues`.
4. Carry loads down: `structural.gravityTransfer`. Put packs under the
   concentrated loads with `proposeStudPacks` and `setStudPacks`, and design
   what the path loads with `designPathMember`. Then
   `structural.lateralSystem` for wind and seismic.
5. Brace by rule where the house allows it: `structural.wallBracing`. It is an
   alternative to designed shear walls, not an addition.
6. Connect it: `structural.connectors`, `checkWoodConnection`,
   `checkWoodBearing`. Then the wood it fastens to,
   `structural.connectionMember`, and the anchors in the concrete,
   `structural.connectorAnchorage`.
7. Coordinate it: `structural.fireBlocking`, `structural.serviceContacts` and
   `checks.clashes`. State the maker's hole rows for engineered wood with
   `structural.holeRules` (`structural.catalogHoleRules` takes them from a
   product catalog). For a run that cuts too much, ask
   `structural.suggestServiceRoutes` for another way.
8. Order it: `structural.lumberOrder` for the sticks and
   `structural.woodPanels` for the sheathing, subfloor and roof deck. Then
   `structural.woodPurchase` puts them in one list with the nails, connectors
   and anchors. Add prices with `structural.woodPrices`, or send the list out
   as CSV and read it back. `structural.woodTakeoff` is the same count with no
   prices.
9. Keep the checks that belong to one member or joint with
   `structural.woodEngineering`: a sawn member at its holes, a group of
   fasteners, a truss. Each is run again on every read. Hand a truss's
   reactions to the load path with `trussReactions`.
10. At any point, ask `structural.woodHouseStatus` what is done and what isn't.

## What works, and where it stops

| Subject | Works | Refused, or not looked at |
| --- | --- | --- |
| Walls | Studs, plates with stated laps and splices, corner and tee details, backing for fixtures, beam pockets, headers, jacks, sills and cripples round openings; stud and header checks by the NDS; stud packs under concentrated loads, with wind on the wall | Fire design |
| Floors | Joists, girders, posts, rims, blocking, headers and trimmers at holes (drawn or hosted), stated cantilevers, edges at an angle | Curved edges; sloped floors; vibration |
| Roofs | Gable, hip and shed roofs; gables that cross, on valley rafters or built over; rafter and collar ties; purlins; ridge board or beam; birdsmouth seats; openings; placed trusses checked for fit, with the supplier's reactions by load case | Dormer walls standing on rafters; a truss's plates without stated values; the skew at a hip or valley hanger |
| Members | Sawn lumber, glulam with its volume factor, composite lumber and I-joists on stated values, by NDS 2018 or 2024. Beams over any number of supports, with overhangs, live load patterns and uplift. Studs, posts and packs with axial load and bending together. Sawn members on what a hole or notch leaves of them. Rafters, hips and valleys with the push along them, their rafter ties and collar ties. ASD, and LRFD where the values are stated for it. Shear at up to three declared I-joist web holes in `struct.wood_floor_member`, using the maker's reference resistance before load duration | Web holes without ratings (the maker's rows still say where a hole may go); a hole in sawn lumber that isn't round or is past the IRC's limits; curved members |
| Gravity | Reactions from roof to footing, one load case at a time, with equilibrium shown and posts still needed listed. Truss reactions enter as the supplier states them. The ASCE 7-16 and 7-22 basic combinations and live load reduction are applied when a member is designed | Wind, snow and seismic loads that nobody stated; the sideways half of a truss reaction goes no further than its bearing, and is reported |
| Shear walls | Segmented, perforated and force transfer round openings; unit shear, one or both faces sheathed, aspect, chords, hold-downs, sill, washers, collectors; gypsum board alone, on a stated nominal value; deflection with force transfer | Sheathing other than wood structural panels and gypsum board |
| Diaphragms | Unit shear, chords, sloped chords, open fronts, deflection of a solid rectangle; shear and ties beside an opening; rigid, flexible or the larger of the two; high-load diaphragms on stated values | Deflection with an opening or another shape |
| Stories | Drift of walls and diaphragm together, story-to-story strength, torsional irregularity | Forces: the engineer states them. Drift where either part above is refused |
| Prescriptive bracing | R602.10.1 to R602.10.5: lines, spacing, panels, partial credit, adjustments, ends, mixed methods, walls at an angle. R602.10.6: portal frames, alternate panels and veneer above the first story, on stated hold-down and strap forces, with each panel's construction compared with its figure. R602.9 and R602.10.10: cripple walls. A line designed as a shear wall instead. Panel connections (R602.10.8) and supports (R602.10.9), as you state them | SDC E, wind of 140 mph or more, a townhouse in SDC D with veneer above the first story |
| Connections | Nails, screws, lag screws and bolts by NDS Chapters 11 and 12; bearing by 3.10; stated product capacities against the reaction at the real end; the wood member there (net section, tear-out, shear near the end); groups loaded off their centre; anchors in concrete by ACI 318-19 at strength level, hooked, off centre, in Seismic Design Category C to F, or post-installed on their report's values | Any manufacturer's catalog; a strength for wood pulled across its grain; brittle anchors |
| Services | Runs, flexible runs, bends, fittings, boxes and other placed parts against each member, by R602.6, R502.8, R802.7 and P2603.2.1. Engineered wood by the maker's hole rows you state. Trusses by their own chords, webs and plates. Other ways for one straight run | Any cut in a truss; a maker's hole chart nobody stated; another way for a riser, a flexible run or a run with branches |
| Quantities and prices | Panels cut from each real face, by a cutting plan; nails counted where they go; one purchase list with your prices, kinds kept apart, and a quotation that goes out of date when the house changes | A price nobody gave; tax, delivery and labour; whether a panel spans its supports |
| Fire blocking | R302.11 places and blocks, R302.12 draftstops on request, services through a block. Stated by the engineer and measured against the framing: soffits, blocks placed between stair stringers, chimneys (R1003.18, R1003.19), chases, two-family cornices, the lining of a space under a stair (R302.7). A listed assembly you supply is checked against the rated shaft or wall it is for | Finding a chimney, chase or soffit nobody stated; working out any fire rating; reading a listing for you; the lining's joints, fasteners and finish |
| Lumber and quantities | Cuts by size, stock to buy with the spare you state, pieces too long for stock; faces to sheathe, connectors, anchors and fire blocks | Prices, panel layout, nails and other fasteners, trusses, concrete |

## Meant to touch, or a clash

A rafter seated on a plate, a hanger on its header and a pipe in a hole within
the limits are meant to touch, and the checks don't report them. Every meeting
of a service with wood framing gets one name, the same in the checks, the
script kit and on sheets:

| Name | When |
| --- | --- |
| Intended bearing or attachment | It touches a member and cuts nothing |
| Permitted penetration | A hole or notch within the code's limit or the maker's, or an open web passed at the clearance you state |
| Physical clash | It runs along inside a member, or stands in one |
| Prohibited cut | Past a limit, right through, into an I-joist's flange, or onto a truss's chord, web or plate |
| Clearance problem | Nothing is cut, but it is nearer than the clearance you state |
| Review required | Allowed only with something the model doesn't show, or an open web with no clearance stated |
| Insufficient information | What it takes to judge isn't stated. The missing document is named |

The shared clash check leaves out each pair these checks have settled, so
nothing is listed twice. Turn `struct.framing_cut_limits` off and the shared
check lists those pairs again. It still lists a run through a wall that is
modeled as one solid beside its framing.

A fitting or a box is read by its modeled shape. Where only a box round it or
a bend's centreline is known, the finding says so. The checks also report
framing that stands in another wall's studs or plates. Nothing is moved or cut
for you.

## Another way for a run

`structural.suggestServiceRoutes` takes one straight run and keeps both of its
ends. It tries permitted holes, the bay beside, a truss's open web and under
the framing. Each way is built on a copy, then read against the framing, the
clearance you state, the clash rules and the routing zones. It changes
nothing, and gives the reasons when it finds no way. That doesn't show there
is none: the search is limited to its reach, its bends and square turns.

`structural.useServiceRoute` puts the one you pick in the preview for approval
and reads it again. A drain keeps falling between its two ends, at its
system's least slope or more. Structure and other trades' work never move.

## Two models

`mutiny site-clashes` measures a framing set's own members against another
native model, through both models' origins and true north. An I-joist floor, a
set saved as parts, and round pipes and ducts are compared by a box round them
([how](guide/shared-site-clash-evidence.md)). A linked IFC model's pipes and
ducts are not compared with framing members: bring the services in as a native
model for that.

## When a design goes out of date

A saved design keeps the loads, spans and stud spacing it was made for. Move a
wall, change a truss revision or edit a load, and each design it reaches says
STALE with the reason. The others don't. A design with something missing says
INCOMPLETE and prints no ratio.

## One list for the whole house

`structural.woodHouseStatus` reads every stage of a house from the sets and
checks that own it. The worst state counts for the house.

| State | When |
| --- | --- |
| Pass | Each check made is within its limit. It is not an approval |
| Fail | A check is over its limit |
| Stale | The model has changed since the parts or design were saved |
| Incomplete | Something isn't stated, or isn't worked out |
| Unsupported | The house has something no rule here covers |
| Review required | A person has to decide |
| Not started | Nothing describes this stage |

`structural.woodTakeoff` counts what the house is built from. It uses the lumber
order's own plan, and never counts one place twice. What it can't count is
listed with the reason, never as zero.

## Where the numbers come from

The clauses are cited on each calculation and schedule. The standards' tables
of design values, nominal unit shears and bracing lengths, and every
manufacturer's ratings, are typed by the engineer with a source. They are not
in the code.
