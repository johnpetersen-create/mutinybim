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

The next frames what isn't square: a gambrel roof, a floor with a curved edge
and an angled stair, a sloped floor, and a wall raked to a shed roof. Then it
carries a dormer and a chimney down the rafters (sheets S-646 to S-648):

```bash
npm run example -- residential-complex-framing
```

Check a rafter pair with the tie that holds it, and a hip, with their axial
force (sheet S-651):

```bash
npm run example -- residential-sloped-members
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
   `structural.lateralSystem` for wind and seismic. State each story force, or
   state pressures, weights and a coefficient in `options.loads` and let the
   house's own sizes give the forces.
5. Brace by rule where the house allows it: `structural.wallBracing`. It is an
   alternative to designed shear walls, not an addition.
6. Connect it: `structural.connectors`, `checkWoodConnection`,
   `checkWoodBearing`. Then the wood it fastens to,
   `structural.connectionMember`, and the anchors in the concrete,
   `structural.connectorAnchorage`. Keep a maker's document as a catalog with
   `structural.connectorCatalog`, search it with `findConnectors`, and try its
   products on a connection with `compareConnectors`.
7. Coordinate it: `structural.fireBlocking`, `structural.serviceContacts` and
   `checks.clashes`. State the maker's hole rows for engineered wood with
   `structural.holeRules` (`structural.catalogHoleRules` takes them from a
   product catalog). For a run that cuts too much, ask
   `structural.suggestServiceRoutes` for another way.
8. Order it: `structural.lumberOrder` for the sticks and
   `structural.woodPanels` for the sheathing, subfloor and roof deck. Then
   `structural.woodPurchase` puts them in one list with the nails, connectors
   and anchors. A plan or elevation at fine detail draws each panel nail
   (S-655). Add prices with `structural.woodPrices`, or send the list out
   as CSV and read it back. `structural.woodTakeoff` is the same count with no
   prices.
9. Keep the checks that belong to one member or joint with
   `structural.woodEngineering`: a sawn member at its holes, a group of
   fasteners, a truss. Each is run again on every read. Hand a truss's
   reactions to the load path with `trussReactions`.
10. Cut it: `structural.woodPieces` lists each piece with its length, end cuts,
    notches and holes, and keeps an issue of the list so a later change shows
    on each piece. `structural.woodSchedulesOf` lists every schedule of the
    house with its source and state.
11. At any point, ask `structural.woodHouseStatus` what is done and what isn't.

### Reusing a house framing setup

In **Set up house framing**, enter the specified lumber and spans and select
**Remember these settings for this model during this editor session**. Select
**Propose framing** to save the settings. Reopening the dialog previews the
current model with those settings already selected. Review the reasons and
select **Frame what is ticked** to make one undoable edit.

Once saved, **Apply saved house framing** makes one undoable edit from a fresh
proposal. It applies only ready items without warnings, leaves existing framing
alone, and reports how many items need review. Open **Set up house framing** to
review those items or choose a different selection.

The settings stay in this editor session for the current model copy, branch
and unit system. Switching copies or units requires a matching setup. A changed
model must be previewed again. Check the save status after submitting an edit.
The setup does not select sizes or check strength. To change the settings,
edit them and propose again. Clear the checkbox to forget them.

### Truss fabrication handoff

Save a `structural.woodEngineering` check with kind `truss_fabrication`.
Its input includes the truss analysis, one stated pair of end cuts per member,
and a plate layout on both faces of each joint. The project supplies the NDS
edition. This workflow supports straight, single-ply sawn members only.

End insets are measured along the member from the end joint toward the member.
At transverse offset `y`, the cut positions are `start_inset + y*tan(start_angle)`
and `length - end_inset + y*tan(end_angle)`. Positive `y` points left when
looking from the first joint to the last. Plate offsets are in the truss's
global x and y axes, relative to the named joint. Angles are in degrees.
The stock length encloses all four cut corners. Adjacent pieces can meet
at their edges. If the cut outlines overlap in the truss plane, export stops.

Read `fabrication_basis` from the check's values. The external designer's
record must identify this SHA-384 digest and supply joint and bearing checks,
deflection, bracing and handling references. Changing the analysis or layout
invalidates the record. The digest identifies the inputs, and does not
authenticate the designer or the source documents.

`structural.trussFabricationSchedule` returns cut and plate CSV schedules and a
planar SVG layout only when the saved handoff is current and all recorded checks are within limits.
The tool does not size metal connector plates, verify plate teeth or source
documents, design bracing, generate machine instructions, or authorize
production. See the synthetic `wood-engineering-checks` example and sheet S-657.

## What works, and where it stops

| Subject | Works | Refused, or not looked at |
| --- | --- | --- |
| Walls | Studs, plates with stated laps and splices, corner and tee details, backing for fixtures, beam pockets, headers, jacks, sills and cripples round openings; stud and header checks by the NDS; stud packs under concentrated loads and beam pockets, with wind on the wall; tops that slope along the wall, with bevelled studs | A top or base that steps or curves; fire design |
| Floors | Joists, girders, posts, rims, blocking, headers and trimmers at holes (drawn or hosted), stated cantilevers, edges at an angle, curved edges with a rim in straight pieces, headers along an angled opening edge; sloped floors, as a plane of rafters | A rim bent from thin plies; how curved rim pieces are spliced; edges nearly along the joists; vibration |
| Roofs | Gable, hip, shed, flat, gambrel, mansard, Dutch hip and arched roofs (an arch in straight pieces), with beams on posts where the pitch changes; gables that cross, on valley rafters or built over; rafter and collar ties; purlins; ridge board or beam; birdsmouth seats; openings; placed trusses checked for fit, with the supplier's reactions by load case | Curved rafters; the studs in a gablet; drainage of a flat top; a truss's plates without stated values; the skew at a hip or valley hanger |
| Members | Sawn lumber, glulam with its volume factor, composite lumber and I-joists on stated values, by NDS 2018 or 2024. Beams over any number of supports, with overhangs, live load patterns and uplift. Studs, posts and packs with axial load and bending together. Sawn members on what a hole or notch leaves of them. Rafters, hips and valleys with the push along them, their rafter ties and collar ties. ASD, and LRFD where the values are stated for it. Shear at up to three declared I-joist web holes in `struct.wood_floor_member`, using the maker's reference resistance before load duration | Web holes without ratings (the maker's rows still say where a hole may go); a hole in sawn lumber that isn't round or is past the IRC's limits; curved members |
| Gravity | Reactions from roof to footing, one load case at a time, with equilibrium shown and posts still needed listed. Truss reactions enter as the supplier states them. The ASCE 7-16 and 7-22 basic combinations and live load reduction are applied when a member is designed. A dormer's walls and point loads such as a chimney go onto the rafters under them | Wind, snow and seismic loads that nobody stated; the sideways half of a truss reaction goes no further than its bearing, and is reported |
| Shear walls | Segmented, perforated and force transfer round openings; unit shear, one or both faces sheathed, aspect, chords, hold-downs, sill, washers, collectors; gypsum board alone, on a stated nominal value; deflection with force transfer | Sheathing other than wood structural panels and gypsum board |
| Diaphragms | Unit shear, chords, sloped chords, open fronts, deflection of a solid rectangle; shear and ties beside an opening; rigid, flexible or the larger of the two; high-load diaphragms on stated values | Deflection with an opening or another shape |
| Story forces | Wind on the projected walls and roof, and seismic by weight and height, worked out from the pressures, weights and coefficient you state | Looking up a wind speed, map, zone, coefficient or least load; roof uplift; shelter from the building in front |
| Stories | Drift of walls and diaphragm together, story-to-story strength, torsional irregularity | Drift where either part above is refused |
| Prescriptive bracing | R602.10.1 to R602.10.5: lines, spacing, panels, partial credit, adjustments, ends, mixed methods, walls at an angle. R602.10.6: portal frames, alternate panels and veneer above the first story, on stated hold-down and strap forces, with each panel's construction compared with its figure. R602.9 and R602.10.10: cripple walls. A line designed as a shear wall instead. Panel connections (R602.10.8) and supports (R602.10.9), as you state them | SDC E, wind of 140 mph or more, a townhouse in SDC D with veneer above the first story |
| Connections | Nails, screws, lag screws and bolts by NDS Chapters 11 and 12; bearing by 3.10; stated product capacities against the reaction at the real end; the wood member there (net section, tear-out, shear near the end); groups loaded off their centre; anchors in concrete by ACI 318-19 at strength level, hooked, off centre, in Seismic Design Category C to F, or post-installed on their report's values | Any manufacturer's catalog; a strength for wood pulled across its grain; brittle anchors |
| Services | Runs, flexible runs, bends, fittings, boxes and other placed parts against each member, by R602.6, R502.8, R802.7 and P2603.2.1. Engineered wood by the maker's hole rows you state. Trusses by their own chords, webs and plates. Other ways for one straight run, or for whole systems with their risers, branches and fittings. Straight pipes and ducts in a linked IFC file | Any cut in a truss; a maker's hole chart nobody stated; moving a flexible run or equipment |
| Quantities and prices | Panels cut from each real face, by a cutting plan; nails counted where they go; one purchase list with your prices, kinds kept apart, and a quotation that goes out of date when the house changes | A price nobody gave; tax, delivery and labour; whether a panel spans its supports |
| Fire blocking | R302.11 places and blocks, R302.12 draftstops on request, services through a block. Stated by the engineer and measured against the framing: soffits, blocks placed between stair stringers, chimneys (R1003.18, R1003.19), chases, two-family cornices, the lining of a space under a stair (R302.7). A listed assembly you supply is checked against the rated shaft or wall it is for | Finding a chimney, chase or soffit nobody stated; working out any fire rating; reading a listing for you; the lining's joints, fasteners and finish |
| Lumber and quantities | Cuts by size, stock to buy with the spare you state, pieces too long for stock; faces to sheathe, connectors, anchors and fire blocks | Truss parts, concrete |
| Pieces and schedules | Each piece with its length, plies, end cuts, bevels, birdsmouths, hip and valley cuts, and each hole or notch for a service with its size and where it is; drawn piece by piece; what changed since an issue, holes included; one register of schedules | A file for a saw; a truss's own shop drawing |

## Two product catalogs, kept one way

A wood member catalog holds lumber, glulam, composite lumber and I-joists. A
connector catalog holds hangers, ties, straps and hold-downs. Both start empty
and work the same way:

| | Wood members | Connectors |
| --- | --- | --- |
| Read a table (CSV) | `woodProductRecords` | `connectorRecords` |
| Keep it, with its document, revision and terms of use | `woodProductCatalog` | `connectorCatalog` |
| Write it out again | `woodProductRecordsCsv` | `connectorRecordsCsv` |
| Search | `findWoodProducts` | `findConnectors` |
| Compare on a real member or connection | `compareWoodProducts` | `compareConnectors` |
| See what a new revision changes, before writing it | `woodProductChanges` | `connectorCatalogChanges` |
| Take a record into a design | `woodProductValues` | `adoptConnector`, then `chooseConnector` |

Each record says whether its values were compared with the document, and on what
day. A design keeps its own copy of the record it used. When the document is
revised, dropped or superseded, or somebody edits the copy, the design says so
and keeps its numbers until you choose again. Recording a comparison date
changes no design.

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
check lists those pairs again. A wall modeled as one solid beside its own
framing is judged by the framing: a pipe in permitted holes isn't a clash with
the wall as well. A wall with a fire rating is still listed.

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

`structural.suggestNetworkRoutes` takes whole systems, up to several together:
mains, branches, risers, bends and drains. It raises, lowers or shifts runs
with everything joined to them, or takes one run round, and moves two trades as
one change where they need it. Joints, falls and the ends at equipment are
kept. Each way says what it adds, which holes the framer would bore, what else
it touches and what limited the search. A way is clear, never called the best.
`structural.useNetworkRoute` puts one in the preview, and refuses it once the
model has changed. Showcase sheet S-649 shows one way used.

It doesn't move flexible runs or equipment, or give a drain a second slope. It
doesn't check hangers, pressure, trap arms or a bored member's strength.

## Two models

`mutiny site-clashes` measures a framing set's own members against another
native model, through both models' origins and true north, by their real shapes where
those are stated ([how](guide/shared-site-clash-evidence.md)).

`structural.linkedServiceContacts` reads the pipes and ducts of a linked IFC
file against wood framing, where the link is placed, with the names above. A
straight round or rectangular run is measured by its own shape. A fitting, a
unit or anything else is known only by its box, so where that box meets a
member the answer is insufficient information. Each finding gives the file's
revision and the element's IFC id. Pass an earlier answer's `basis` back as
`since`, and `stale` says which file, place or framing has changed.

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

## One house from start to finish

`npm run example -- residential-whole-house` builds a synthetic two-story house
with a wing, a stair, I-joists on a girder, crossing roofs and a trussed
garage. It runs each step above, then widens a window, revises a truss and
respaces the rafters. The footings, orders and piece list follow, and each
saved design it reaches says it is stale. Where a linked IFC services file is
in the project, its pipes and ducts are read against the framing too.

## Where the numbers come from

The clauses are cited on each calculation and schedule. The standards' tables
of design values, nominal unit shears and bracing lengths, and every
manufacturer's ratings, are typed by the engineer with a source. They are not
in the code.
