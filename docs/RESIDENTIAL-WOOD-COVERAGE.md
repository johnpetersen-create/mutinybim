# Residential wood coverage

One row per capability. Read [Residential wood structures](RESIDENTIAL-WOOD.md)
first. Update a row in the same change that alters it.

**Status** is Complete (built and tested within the limits named), Partial, or
Not started. Every decision here is the implementing agent's and is
**proposed** until the owner approves it. Independent engineering check: none
recorded. [What each calculation was compared with](WOOD-VERIFICATION.md) is
listed apart.

## Loads and members

| Capability | What there is, and its tests | Status | Limits | Decision and why |
| --- | --- | --- | --- | --- |
| Live load on some spans, in the gravity path | `gravity-transfer/transfer-patterns.ts`; `gravity-continuous`, `gravity-cantilever` | Complete | Each support takes the heaviest it can get. Beams take every load landing on them at its heaviest together | [Decisions](structural-decisions/gravity-pattern-loads.md). Wind and earthquake cases have no patterns |
| Concentrated loads on walls | `gravity-transfer/`, stud packs in `wood-framing/`; `gravity-transfer-model`, `gravity-path-members` | Complete | Plies share a centred load. A load off the pack's centre is a warning, and the engineer states the eccentricity | The path proposes a pack and never assumes one stud carries the load |
| Studs, posts and packs with bending | `struct.wood_beam_column`; `wood-beam-column` | Complete | Rectangular sections. Tension with bending on both axes extends 3.9.1, which prints one axis | One calc for studs, jacks and packs, so they can't disagree. See [the decisions](structural-decisions/wood-members.md) |
| Truss reactions | `truss-reactions.ts`; `gravity-path-members`, `showcase-load-path-s624` | Complete | Horizontal reactions stop at the bearing, with a finding | Entered as the supplier states them, by case. None is worked out |
| Truss analysis | `wood-engineering/truss-analysis.ts`, kept by `struct.wood_engineering`; `wood-truss-analysis`, `wood-engineering-model` | Partial | A plane truss, on loads and lumber values the engineer states. Plates are compared only with stated values; with none it is incomplete, never a pass. The force on a plate is the whole force it hands a member. No plate area, tooth or heel joint check. Bracing the lumber counts on is listed with its force, and designed apart. Sag is of the joints, against a stated limit, without slip or creep. No handling bracing | Its reactions go to a truss in the model only when asked, and the check warns once the two differ. See [Trusses](#trusses) |
| Truss fabrication handoff | `wood-engineering/truss-fabrication.ts`, kept by `struct.wood_engineering`; `wood-truss-fabrication` | Partial | Straight, single-ply sawn members, with stated cuts and plates. No splice, no saw program, no plate design. Nothing goes out without outside design records that match | Cut, plate and bracing schedules and a drawing with joint, member, revision and input digest. Bracing is where the lumber's check counts on it, at equal spaces |
| Load combinations | `wood-member/load-combinations.ts`; `wood-member` | Complete | ASCE 7-16 and 7-22, 2.3.1, 2.4.1 and 2.4.5. No official copy of 7-22 was read; compare it | The two winds are separate cases, so an uplift never cancels a downward wind |
| Several supports, overhangs, patterns | `beam-analysis.ts`; `beam-analysis`, `gravity-continuous` | Complete | Prismatic, on rigid or stated spring supports | Stiffness method, checked against closed-form answers |
| Engineered wood | `member-material.ts`; `wood-member` | Partial | A hole in an I-joist or composite member stays with its maker's rows ([below](#connections-spaces-and-services)). All values are stated | No maker's table is in the code |
| Sawn members at holes and notches | `wood-engineering/cut-section.ts`, `engineering-record.ts`; `wood-cut-section`, `wood-engineering-model`, sheet S-643 | Partial | Net section in bending and shear, and the NDS limits on notches. A hole that isn't round, or is past the IRC's limits, leaves it incomplete: the NDS has no method for a hole. A sloped end cut is taken as a square notch of the same depth | The services' cuts are read from the model on every read, so a moved pipe puts the check out of date |
| Sloped rafters, hips and valleys | `wood-engineering/sloped-member.ts`; `wood-sloped-member` | Partial | One pair or one member, on stated geometry and loads. Not deflection, bearing or the ridge board | Push, bending and shear together through `struct.wood_beam_column`. A collar tie never counts as a rafter tie, and an overhang's relief counts only by choice |
| NDS 2024 | `nds-cite.ts`, `nds-edition.ts`; `wood-beam`, `wood-design-calcs`, `wood-connection` | Complete | `struct.wood_beam` run with no edition stated uses 2018 and says so | Each edition cites its own clauses, in every wood calculation. Neither stands in for the other |
| Product library | `wood-products/`; `wood-products`, `wood-products-model`, `showcase-wood-products-s626`. A catalog keeps lumber and engineered wood values with their document, revision and terms | Complete | Every value is entered by the project; none is in the code. A new revision marks each design that used it stale and changes none | A design keeps its own copy of a record, so a catalog edit can't change a finished calculation |

## Framing

| Capability | What there is, and its tests | Status | Limits | Decision and why |
| --- | --- | --- | --- | --- |
| Whole-house setup | `house-framing/`; `house-framing`, `house-framing-dialog`, `showcase-house-setup-s625` | Complete | Sawn stock at the stated sizes; the longest joist is the engineer's number. A post that stands in no wall needs a footing, which is named and not added. Corners drawn face to face are left to frame by hand | It tries arrangements with the readers that draw and check framing, so a proposal can't pass and then fail to frame. What is framed already is kept |
| Wall details | `wood-framing/`; `wall-framing`, `wall-framing-details` | Partial | Rake walls. A beam pocket carries gravity reactions through its studs when the beam sits at the stated bearing height | Corner, tee, splice, backing and pocket details are framed only as stated |
| Floor openings | `wood-floor/`; `floor-framing`, `gravity-cantilever` | Partial | Curved edges, sloped floors, edges nearly along the joists; framing to a skewed hole's own edges | |
| Roof shapes | `wood-roof/`; `roof-framing-members`, `joined-roofs`, `joined-roofs-model` | Partial | One gable, hip or shed per roof element, joined where they cross. Dormer walls standing on rafters aren't carried and are reported. A valley rafter and jacks go into the gravity path; the skew in their hangers isn't checked. Rafters and trusses can bear on beams as well as walls (expected level across the seat; beams sloped along a rake are not notched for oblique seats); gravity transfer follows modeled wood and plain rectangular carrying beams through timber posts, wall plates, stud packs, pockets and supporting beams to footings. Nonwood beams and columns without a stated timber material are handed off | Crossing roofs are framed as one set, by valley rafters or built over on plates |
| Splices in a member | `wood-engineering/member-splice.ts`, kept by `struct.wood_engineering`; `wood-member-splice` | Partial | A tie, plate or chord in tension, and one jointed ply of a built-up beam, at forces the engineer states. Where the joint may be, slip and added sag aren't worked out, and the framing's own joints aren't read | A lap with no fasteners stated has no strength. The plies that run through carry the whole moment and shear at the joint |
| Hips, ties and purlins | `rafter-ties.ts`, `gravity-transfer/`; `rafter-ties`, `joined-roofs-model` | Partial | Tie force leaves out the overhang's relief, so it is high. A tie check isn't saved as a design record. Axial force along a sloped member is its own calculation ([above](#loads-and-members)), run on stated geometry. A purlin under a roof on a ridge board isn't split, with a warning | Collar ties are never counted as rafter ties. Under uplift a collar tie pulls at its own height, read from the framing |
| Prescriptive bracing | `wall-bracing/`; `wall-bracing`, `bracing-construction`, `alternate-panels` | Partial | Panel connections (R602.10.8) and supports (R602.10.9) are compared as the engineer states them, not read from the framing; a stem wall's reinforcement is the engineer's word. SDC E, wind of 140 mph or more, a townhouse in SDC D with veneer above the first story: these need every line designed in a lateral system, and are errors until then. In SDC D0 to D2, lines 25 to 35 ft apart need their room stated; its size isn't measured | Portal frames, veneer, cripple walls and angled walls come from the portal frame branch |

## Wind and seismic

| Capability | What there is, and its tests | Status | Limits | Decision and why |
| --- | --- | --- | --- | --- |
| Shear walls and diaphragms | `lateral/`; `lateral-engine`, `lateral-sdpws`, `lateral-stories`, `lateral-extensions`, sheet S-645 | Partial | SDPWS 2021. Forces and nominal values are the engineer's. No deflection of a diaphragm with an opening or another shape. A semi-rigid floor is the larger of the flexible and rigid answers, not a stiffness analysis. Shear is checked at the lines and at every section between them. Collectors are worked out line by line, so two lines on one gridline aren't added up. SDPWS gives no method for the forces round an opening, so they are statics | A drift with a part missing is refused, since half a drift looks like a pass |

## Connections, spaces and services

| Capability | What there is, and its tests | Status | Limits | Decision and why |
| --- | --- | --- | --- | --- |
| Connectors and fasteners | `connectors/`, `struct.wood_connected_member`, `wood-engineering/fastener-group.ts`; `connectors`, `connector-model`, `wood-connected-member`, `wood-fastener-group` | Partial | The wood member is checked where the engineer states it. An off-centre group goes to its worst fastener by statics; a row runs with the load, so a load across the grain reads its rows across it, and one at an angle is read both ways; the group action factor is taken for rows, not for the turning. One or two shear planes only. A pull across the grain is never given a strength | The worse of the product and the wood counts. A connection whose wood nobody stated is never called good on both sides |
| Anchors in concrete | `struct.wood_anchorage`, `aci-anchors.ts`; `wood-anchorage`, `connector-model`, `showcase-wood-products-s626` | Partial | ACI 318-19, strength level. Hooked bolts, off-centre groups, SDC C to F (17.10) and post-installed anchors, each on what the engineer states, else named as missing. Brittle steel isn't checked. The clauses are from reproduced and secondary copies, not compared with the licensed text | It shares the pad footing assembly's equations. An evaluation report's values are never assumed. ASD loads are never converted |
| Fire blocking | `fire-blocking/`; `fire-blocking`, `concealed-spaces` | Partial | No rating is worked out: a listed assembly you supply is compared with what it is for. The lining's joints, fasteners and finish. A knee wall is checked as any framed wall. Services in linked models are read only where the check includes linked models, and nothing says what they are made of. Services through a ceiling are not read | Spaces with no element are stated by the engineer, never guessed |
| Services through framing | `framing-cuts/`; `wood-framing-cuts`, `wood-service-contacts`, `showcase-service-coordination-s627` | Partial | A sawn member's strength at a cut is [its own check](#loads-and-members), saved for the members you pick; a wall solid modeled beside its framing still clashes. The higher stud limits need a wall stated as nonbearing and interior. A linked run typed only IfcFlowSegment isn't judged for shield plates | One name for each contact, given by the wood check. The shared clash check asks it which pairs are settled, so no trade is named there. See [the decisions](structural-decisions/services-in-framing.md) |
| Holes in engineered wood | `framing-cuts/hole-rules.ts`, `hole-rules-from-catalog.ts`; `wood-service-contacts`, `wood-products` | Partial | Judged only by the maker's rows, stated or taken from a product catalog. A member that runs past a support or over a middle one is left as insufficient. A new catalog revision doesn't change rows already on a framing set | Where a hole table measures differently, the safe side is taken; a zone given in words is left out and named |
| Services through trusses | `framing-cuts/truss-contacts.ts`; `wood-service-contacts` | Partial | A truss redrawn by hand stays with the shared clash check | Any contact with a member or plate is refused and names the supplier |
| Route suggestions round framing | `kit-service-routes.ts`; `wood-service-routes` | Partial | One straight run with fixed ends and square turns; no riser, branch or flexible run | Reuses the kernel's path search and route command. Nothing is applied without a person's approval |
| Framing across two models | `shared-site-clashes.ts`; `wood-shared-site` | Partial | I-joist floors, saved parts and round runs by a box; linked IFC services not compared with members | |
| Lumber to buy | `lumber-order/`, `wood-order/`; `stock-plan`, `lumber-order-model`, `wood-framing-cuts` | Complete | Lengths only. Not in the procurement ledger, which refuses lines tied to model elements | One cutting planner, for sawn and engineered wood. The quick list and the order can't disagree; the order keeps species, grade and treatment apart |
| Pieces to cut | `wood-fabrication/`; `wood-pieces-model`, sheets S-652 and S-653 | Partial | Each piece's cuts, and the holes of runs, fittings and boxes in the model, the size of the service itself. No clearance round a pipe, no services from a linked file, no saw file | An issue keeps a digest of each mark's cuts and of its holes. A moved pipe makes the issue out of date. One issued before holes were kept says so |
| Sheathing, subfloor and roof deck panels | `wood-panels/`; `panel-layout`, `wood-panels-purchase-model`, `showcase-wood-panels-s641` | Complete | Panels at their nominal size on flat faces. Whether a panel spans its supports, its rating, adhesive and tape. Curved and stepped walls. The cutting plan is close to the least and says how close | Every panel is a cut from the real face, never an area divided by a sheet. A piece keeps its strength axis. A joint with nothing behind it is given as a length and gets no nails |
| Fasteners | `wood-purchase/fastening.ts`, `wood-panels/`; the same tests and `whole-house-model` | Partial | Counted only from a stated schedule. A seat is counted at a member's ends, not at a support it runs over. Nails that come fixed to a product, and a truss's own | Panel nails come from the layout, member nails from the schedule, connector nails from the connector set. An end in a hanger is left to the hanger, and framing in two purchase lists is nailed once in the takeoff |
| Purchase list and prices | `wood-purchase/`; the same tests and `whole-house-model` | Partial | Tax, delivery, labour and returns. No link to a supplier's system | It buys only for the framing it lists, so two lists can share an order, a panel layout and a connector set. No price is built in. List prices, estimates and quotations are added apart. A quotation for another quantity, or past its day, is out of date and left out of the total |

## Drawings, status and quantities

| Capability | What there is, and its tests | Status | Limits | Decision and why |
| --- | --- | --- | --- | --- |
| Sheets and schedules | S-608 to S-618, S-624 to S-645 and their Showcase tests | Partial | Fabrication details, truss shop drawings and nailing schedules aren't drawn | A refused calculation prints INCOMPLETE and its reason, never a ratio or a zero |
| Status of a whole house | `wood-house/house-status.ts`; `wood-house-model`, `showcase-wood-house-status` | Complete | It repeats what each set and check says and works out nothing itself. A stage passes only for what was modelled | The worst state counts for the house. A stage nobody started, and a house with no services modelled, are not passes |
| Material takeoff | `wood-house/house-takeoff.ts`; the same two tests and `whole-house-model` | Partial | Truss plates and concrete. Anchors stated for a sill count wherever their connector set does. Waste is only the spare the lumber order, panel layout or purchase list states | It repeats the lumber order's and panel layout's plans instead of counting again. Hardware, anchors, panels and nails listed by two sets at one place are counted once. What can't be counted is listed with its reason |

## Trusses

`struct.wood_truss_analysis` gives the forces, the bending in the chords and the
reactions, and checks the lumber on values you state. A plate check needs the
plate maker's tested values and the truss plate standard, and the project holds
neither. So a plate is compared only with a value stated for it, and a truss
with any plate unstated is incomplete. A pass is still not the truss designer's
drawing: plate placement, heels and bracing aren't looked at.

## What is blocked, and by what

| Not built | What it needs |
| --- | --- |
| Working out a truss's plates | The plate maker's tested values and the truss plate standard |
| A strength for wood beside a hole, or pulled across its grain | A published method: the NDS has none for either |
| Any gain from the slope of a tapered end cut | The NDS sends it to other methods and names none |
| Forces round a diaphragm's opening, by the standard | SDPWS 2021 gives no method |
| Comparing the anchor clauses with their source; a post-installed anchor nobody has a report for | The licensed ACI 318-19 text, and each anchor's qualification report |
| Comparing the ASCE 7-22 combinations with their source | An official copy |
| Any manufacturer's ratings in the box | The maker's permission. The catalog takes the values you enter |
