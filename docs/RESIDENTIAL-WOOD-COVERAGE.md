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
| Truss analysis | None | Not started | Members and plates aren't checked | See [Trusses](#trusses) |
| Load combinations | `wood-member/load-combinations.ts`; `wood-member` | Complete | ASCE 7-16 and 7-22, 2.3.1, 2.4.1 and 2.4.5. No official copy of 7-22 was read; compare it | The two winds are separate cases, so an uplift never cancels a downward wind |
| Several supports, overhangs, patterns | `beam-analysis.ts`; `beam-analysis`, `gravity-continuous` | Complete | Prismatic, on rigid or stated spring supports | Stiffness method, checked against closed-form answers |
| Engineered wood | `member-material.ts`; `wood-member` | Partial | Holes and tapers aren't checked. All values are stated | No maker's table is in the code |
| NDS 2024 | `nds-cite.ts`, `nds-edition.ts`; `wood-design-calcs`, `wood-connection` | Partial | `struct.wood_beam` takes 2018 only and refuses 2024 | Each edition cites its own clauses. Neither stands in for the other |
| Product library | Connectors only | Partial | Lumber and engineered wood products aren't in it | |

## Framing

| Capability | What there is, and its tests | Status | Limits | Decision and why |
| --- | --- | --- | --- | --- |
| Whole-house setup | None | Not started | Each wall, floor and roof is framed by its own call | |
| Wall details | `wood-framing/`; `wall-framing` | Partial | Beam pockets, laps | |
| Floor openings | `wood-floor/`; `floor-framing` | Partial | Openings hosted in the slab; cantilevers | |
| Roof shapes | `wood-roof/`; `roof-framing` | Partial | Valleys and dormers | |
| Hips, ties and purlins | None beyond geometry | Not started | | |
| Prescriptive bracing | `wall-bracing/`; `wall-bracing`, `alternate-panels` | Partial | Veneer above the first story, cripple walls, angled walls | |

## Connections, spaces and services

| Capability | What there is, and its tests | Status | Limits | Decision and why |
| --- | --- | --- | --- | --- |
| Connectors | `connectors/`; `connectors` | Partial | The wood member at the connector isn't checked | |
| Anchors in concrete | None for wood framing | Not started | | |
| Fire blocking | `fire-blocking/`; `fire-blocking`, `concealed-spaces` | Partial | Under-stair protection; no rating is ever stated | |
| Services through framing | `framing-cuts/`; `framing-cuts` | Partial | Engineered wood, trusses, flexible runs, boxes | |
| Route suggestions round framing | None | Not started | | |

## Trusses

Nothing here checks a truss's members or plates. The analysis itself is
ordinary, but a member check needs the supplier's lumber values, and a plate
check needs the plate maker's tested values and the truss plate standard. The
project holds neither. An analysis with no plate check would look like a truss
design and not be one, so the truss stays the supplier's.
