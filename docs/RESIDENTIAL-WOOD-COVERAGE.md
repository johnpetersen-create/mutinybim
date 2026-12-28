# Residential wood coverage

One row per capability. Read [Residential wood structures](RESIDENTIAL-WOOD.md)
first. Update a row in the same change that alters it.

**Status** is Complete (built and tested within the limits named), Partial, or
Not started. Every decision here is the implementing agent's and is
**proposed** until the owner approves it. Independent engineering check: none
recorded.

## Loads and members

| Capability | What there is, and its tests | Status | Limits | Decision and why |
| --- | --- | --- | --- | --- |
| Concentrated loads on walls | `gravity-transfer/`, stud packs in `wood-framing/`; `gravity-transfer-model`, `gravity-path-members` | Complete | Plies share a centred load. A load off the pack's centre is a warning, and the engineer states the eccentricity | The path proposes a pack and never assumes one stud carries the load |
| Studs, posts and packs with bending | `struct.wood_beam_column`; `wood-beam-column` | Complete | Rectangular sections | One calc for studs, jacks and packs, so they can't disagree |
| Truss reactions | `truss-reactions.ts`; `gravity-path-members`, `showcase-load-path-s624` | Complete | Horizontal reactions stop at the bearing, with a finding | Entered as the supplier states them, by case. None is worked out |
| Truss analysis | `wood-engineering/truss-analysis.ts`, kept by `struct.wood_engineering`; `wood-truss-analysis`, `wood-engineering-model` | Partial | A plane truss, on loads and lumber values the engineer states. Plates are compared only with stated values; with none it is incomplete, never a pass. No plate area, tooth or heel joint check, no permanent or handling bracing | Its reactions go to a truss in the model only when asked, and the check warns once the two differ. See [Trusses](#trusses) |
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
| Wall details | `wood-framing/`; `wall-framing`, `wall-framing-details` | Partial | Rake walls; a pocket's beam load isn't in the gravity path (use a stud pack) | Corner, tee, splice, backing and pocket details are framed only as stated |
| Floor openings | `wood-floor/`; `floor-framing`, `gravity-cantilever` | Partial | Curved edges, sloped floors, edges nearly along the joists; framing to a skewed hole's own edges | |
| Roof shapes | `wood-roof/`; `roof-framing-members`, `joined-roofs`, `joined-roofs-model` | Partial | One gable, hip or shed per roof element, joined where they cross. Dormer walls standing on rafters aren't carried and are reported. A valley rafter and jacks go into the gravity path; the skew in their hangers isn't checked | Crossing roofs are framed as one set, by valley rafters or built over on plates |
| Hips, ties and purlins | `rafter-ties.ts`, `gravity-transfer/`; `rafter-ties`, `joined-roofs-model` | Partial | Tie force leaves out the overhang's relief, so it is high. A tie check isn't saved as a design record. Axial force along a sloped member is its own calculation ([above](#loads-and-members)), run on stated geometry. A purlin under a roof on a ridge board isn't split, with a warning | Collar ties are never counted as rafter ties |
| Prescriptive bracing | `wall-bracing/`; `wall-bracing`, `bracing-construction`, `alternate-panels` | Partial | Panel connections (R602.10.8) and supports (R602.10.9) are compared as the engineer states them, not read from the framing; a stem wall's reinforcement is the engineer's word. SDC E, wind of 140 mph or more, a townhouse in SDC D with veneer above the first story | Portal frames, veneer, cripple walls and angled walls come from the portal frame branch |

## Wind and seismic

| Capability | What there is, and its tests | Status | Limits | Decision and why |
| --- | --- | --- | --- | --- |
| Shear walls and diaphragms | `lateral/`; `lateral-engine`, `lateral-sdpws`, `lateral-stories`, `lateral-extensions`, sheet S-645 | Partial | SDPWS 2021. Forces and nominal values are the engineer's. No deflection of a diaphragm with an opening or another shape. A semi-rigid floor is the larger of the flexible and rigid answers, not a stiffness analysis. SDPWS gives no method for the forces round an opening, so they are statics | A drift with a part missing is refused, since half a drift looks like a pass |

## Connections, spaces and services

| Capability | What there is, and its tests | Status | Limits | Decision and why |
| --- | --- | --- | --- | --- |
| Connectors and fasteners | `connectors/`, `struct.wood_connected_member`, `wood-engineering/fastener-group.ts`; `connectors`, `connector-model`, `wood-connected-member`, `wood-fastener-group` | Partial | The wood member is checked where the engineer states it. An off-centre group goes to its worst fastener by statics; the group action factor is taken for rows, not for the turning. A pull across the grain is never given a strength | The worse of the product and the wood counts. A connection whose wood nobody stated is never called good on both sides |
| Anchors in concrete | `struct.wood_anchorage`, `aci-anchors.ts`; `wood-anchorage`, `connector-model`, `showcase-wood-products-s626` | Partial | ACI 318-19, strength level. Hooked bolts, off-centre groups, SDC C to F (17.10) and post-installed anchors, each on what the engineer states, else named as missing. Brittle steel isn't checked. The clauses are from reproduced and secondary copies, not compared with the licensed text | It shares the pad footing assembly's equations. An evaluation report's values are never assumed. ASD loads are never converted |
| Fire blocking | `fire-blocking/`; `fire-blocking`, `concealed-spaces` | Partial | No rating is worked out: a listed assembly you supply is compared with what it is for. The lining's joints, fasteners and finish. A knee wall is checked as any framed wall | Spaces with no element are stated by the engineer, never guessed |
| Services through framing | `framing-cuts/`; `wood-framing-cuts`, `wood-service-contacts`, `showcase-service-coordination-s627` | Partial | A sawn member's strength at a cut is [its own check](#loads-and-members), saved for the members you pick; a wall solid modeled beside its framing still clashes | One name for each contact, given by the wood check. The shared clash check asks it which pairs are settled, so no trade is named there |
| Holes in engineered wood | `framing-cuts/hole-rules.ts`, `hole-rules-from-catalog.ts`; `wood-service-contacts`, `wood-products` | Partial | Judged only by the maker's rows, stated or taken from a product catalog. A member that runs past a support or over a middle one is left as insufficient. A new catalog revision doesn't change rows already on a framing set | Where a hole table measures differently, the safe side is taken; a zone given in words is left out and named |
| Services through trusses | `framing-cuts/truss-contacts.ts`; `wood-service-contacts` | Partial | A truss redrawn by hand stays with the shared clash check | Any contact with a member or plate is refused and names the supplier |
| Route suggestions round framing | `kit-service-routes.ts`; `wood-service-routes` | Partial | One straight run with fixed ends and square turns; no riser, branch or flexible run | Reuses the kernel's path search and route command. Nothing is applied without a person's approval |
| Framing across two models | `shared-site-clashes.ts`; `wood-shared-site` | Partial | I-joist floors, saved parts and round runs by a box; linked IFC services not compared with members | |
| Lumber to buy | `lumber-order/`, `wood-order/`; `stock-plan`, `lumber-order-model`, `wood-framing-cuts` | Complete | Lengths only. Not in the procurement ledger, which refuses lines tied to model elements | One cutting planner, for sawn and engineered wood. The quick list and the order can't disagree; the order keeps species, grade and treatment apart |
| Sheathing, subfloor and roof deck panels | `wood-panels/`; `panel-layout`, `wood-panels-purchase-model`, `showcase-wood-panels-s641` | Complete | Panels at their nominal size on flat faces. Whether a panel spans its supports, its rating, adhesive and tape. Curved and stepped walls. The cutting plan is close to the least and says how close | Every panel is a cut from the real face, never an area divided by a sheet. A piece keeps its strength axis. A joint with nothing behind it is given as a length and gets no nails |
| Fasteners | `wood-purchase/fastening.ts`, `wood-panels/`; the same tests | Complete | Counted only from a stated schedule. Nails that come fixed to a product, and a truss's own | Panel nails come from the layout, member nails from the schedule, connector nails from the connector set. An end in a hanger is left to the hanger, so none is counted twice |
| Purchase list and prices | `wood-purchase/`; the same tests | Complete | Tax, delivery, labour and returns. No link to a supplier's system | No price is built in. List prices, estimates and quotations are added apart. A quotation for another quantity, or past its day, is out of date and left out of the total |

## Drawings, status and quantities

| Capability | What there is, and its tests | Status | Limits | Decision and why |
| --- | --- | --- | --- | --- |
| Sheets and schedules | S-608 to S-618, S-624 to S-645 and their Showcase tests | Partial | Fabrication details, truss shop drawings and nailing schedules aren't drawn | A refused calculation prints INCOMPLETE and its reason, never a ratio or a zero |
| Status of a whole house | `wood-house/house-status.ts`; `wood-house-model`, `showcase-wood-house-status` | Complete | It repeats what each set and check says and works out nothing itself. A stage passes only for what was modelled | The worst state counts for the house. A stage nobody started, and a house with no services modelled, are not passes |
| Material takeoff | `wood-house/house-takeoff.ts`; the same two tests | Complete | Truss plates and concrete. Waste is only the spare the lumber order, panel layout or purchase list states | It repeats the lumber order's and panel layout's plans instead of counting again. Hardware listed by two sets at one place is counted once. What can't be counted is listed with its reason |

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

## Compared with the open-source plugins

Read as source on 2026-12-26, for ideas only. No code or table was copied. All
are under the MIT licence. `kruschdev/pascal-plugin-structural` couldn't be
reached, so the copy that names it as author was read.

| | [Bones](https://github.com/pascalorg/plugin-bones) at `cdd3dab0` | [Pascal Structural](https://github.com/Juanmaes83/pascal-plugin-structural) at `470f5bea` | Here |
| --- | --- | --- | --- |
| What it is | A framing drafter that labels its limits | Beam arithmetic on loads it assumes | Checks on loads and values the engineer states, with their sources |
| Framing a house in one step | Yes, always worked out from the walls | Yes. Running it again deletes edits | Proposed with reasons, stored when approved; what is framed is kept |
| Roofs | Valleys, hips, collar ties | Ridge and rafters in 3D | Valleys, hips, jacks, ties and purlins, and their loads |
| Member design | None. Spans from tables | Bending, shear, deflection and column buckling | NDS 2018 and 2024, several spans, uplift, axial load with bending |
| Loads to the ground | None | Connections only, with set reactions | Each load case from roof to footing, with equilibrium shown |
| Wind and seismic | Lists braced panels, and says lengths aren't verified | A percentage with no source; set hold-down forces | Prescriptive bracing on stated table lengths, and SDPWS walls and diaphragms |
| Connections | Uplift hardware placed | Capacities listed, not compared with demand | Product, wood and anchor each checked against the reaction |
| Lumber, panels, fasteners, hardware and prices | Stock lengths and waste. Sheets as area over 32 sq ft plus 10%. Nails by the pound from a table | Priced list, with unit costs built in | Stock lengths and panels each cut by a plan, nails counted where they go, and only the prices you enter, with their date |
| Light-gauge steel, masonry | Yes | No | Outside this wood program |

The same author's plumbing, HVAC and electrical plugins, at `5715b42c`,
`a9d6d186` and `359ce3b9`, share a routing kernel at `73ee7767`. It keeps runs
inside stud bays and plenums, and prices the parts of every trade in one list.
In the parts read, framing bores get sleeves, plates and a note. Here each hole is
measured against the member it goes through, and an engineered member against
its maker's rows. **They route whole systems by themselves. Here one straight run at a
time gets another way round the framing, for a person to approve.** Their
surfaces plugin (`e0f2deb0`) and catalog (`69125ec6`) hold finishes and
furnishings and were only listed.
