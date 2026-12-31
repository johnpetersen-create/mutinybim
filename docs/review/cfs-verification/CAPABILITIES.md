# Which member and connection checks there are

Every strength check on cold-formed steel, what it takes, what it refuses, what
tests it and what stays open. It covers lipped C-sections and their track unless a
row says otherwise. Written 2026-12-30.

- **Checked**: built, and compared with a number from outside this program or a
  published example.
- **Limited**: built and tested, but compared only with the standard's text or a
  separate script by the same coding agent, or it leaves out cases the row names.
- **Missing**: a source gives the rule and it isn't built.
- **No evidence**: nothing this project may use supports a number.
- **Elsewhere**: not part of member and connection checks.

"New" is this phase's work, "corrected" is a check whose answer it changed. All
of it is one coding agent's. [What was compared with what](README.md) has the
numbers and [matrix.csv](matrix.csv) has every one. The test names are files in
`packages/bim-pack-structural/__tests__`. Issue numbers are this repository's
fork's, `vibhanshu-mishra/mutinybim`; #144, separate verification, is open for
every row.

Each result names its clause, its method and its edition. S100 is AISI S100-16
(2020) with S2-20. S240 and S400 are 2015 or 2020, and a clause is the same in
both unless a row says so. ASD divides the nominal strength by the first factor
and LRFD multiplies it by the second.

## Compression

| Check | Clause | Factors | State | Covers and needs | Refuses or leaves open | Tests |
| --- | --- | --- | --- | --- | --- | --- |
| Whole-member buckling: bending either way, twist, and both | S100 E2, App. 2 2.3.1.1 | 1.80, 0.85 | Checked | Lx, Ly and Lt stated, with the bracing's source | Reads high for closely braced columns. The result says so on single studs, not on pairs: CFS-P1-05, -P2-25, #268 | `cfs-verification`, `cfs-outside-programs` |
| Local buckling with it, Effective Width | S100 E3.1, App. 1 | 1.80, 0.85 | Checked | Solid webs, and web holes | - | `cfs-strength`, `cfs-verification` |
| Local buckling with it, Direct Strength | S100 E3.2 | 1.80, 0.85 | Checked | 225 standard sections, or a stated stress | Built-up, track, headers, minor axis: CFS-DSM-07 | `cfs-direct-strength` |
| Distortional buckling | S100 E4, App. 2 2.3.1.3 | 1.80, 0.85 | Checked | Rotation held by sheathing, if stated | Up to 9.1% high in strength: CFS-P1-05 | `cfs-verification` |
| Punched studs | S100 App. 1 1.1.3, E3.2.2, App. 2 | 1.80, 0.85 | Limited | One line of holes in the web | No published punched column to compare: CFS-DSM-06 | `cfs-direct-strength`, `cfs-verification` |
| Two studs back to back | S100 I1.2 | 1.80, 0.85 | Limited | Joint action only when the fasteners' spacing, strength and end groups pass | Lips to lips, unequal pairs, three or more | `cfs-systems`, `cfs-outside-programs` |
| Compression with bending, one way or both | S100 H1.2, C1 | from each | Checked | Second-order moment included | - | `cfs-strength`, `cfs-verification` |
| Compression, bending both ways and twist | S100 A1.2(c), by analysis | 2.00, 0.80 | Limited | Single, pinned, steady load | S100 has no equation for it | `cfs-twist-combined` |

## Bending

| Check | Clause | Factors | State | Covers and needs | Refuses or leaves open | Tests |
| --- | --- | --- | --- | --- | --- | --- |
| Major axis: yielding, sideways buckling, local, distortional | S100 F2, F3, F4 | 1.67, 0.90 | Checked | Both methods, web holes, Cb from the moments | Inelastic reserve isn't counted, which reads low | `cfs-strength`, `cfs-verification`, `cfs-direct-strength` |
| Minor axis | S100 F3.1 | 1.67, 0.90 | Limited | Lips or web in compression | Effective Width only | `cfs-systems` |
| Continuous spans, overhangs, uplift | the same, on a beam analysis | the same | Checked | Every arrangement of the changing load | Prismatic, rigid supports | `cfs-beam-solver` |
| Box and back-to-back headers | S240 B3.3 | the same | Limited | The sum of two sections, with the detail stated | L-shaped headers: see Missing | `cfs-systems`, `cfs-wall-systems` |
| Girders and trimmers of two | the same | the same | Limited | The sum of two sections, with the ties between them checked | No added strength from acting as one | `cfs-built-up-pairs` |
| Track between supports | S100 F3.1, S240 B3 | the same | Limited | Its flat flanges | - | `cfs-systems` |
| Bending with shear | S100 H2 | from each | Checked | At every point along a span | Webs without shear stiffeners | `cfs-strength`, `cfs-outside-programs` |
| Tension with bending, one way | S100 H1.1 | from each | Limited | Net area stated | - | `cfs-strength` |
| Tension: yielding, and rupture at the holes | S100 D2, D3 | 1.67, 0.90; 2.00, 0.75 | Limited | Net area stated. The lower is picked in the method used | - | `cfs-strength` |
| **New.** Tension with bending both ways | S100 H1.1 | from each | Limited | Both inequalities, both bending strengths | Was reported as unsupported | `cfs-connection-checks` |
| Deflection | App. 1, L2 | - | Checked | The stated limit and service load | No limit is assumed | `cfs-verification` |

## Shear and bearing

| Check | Clause | Factors | State | Covers and needs | Refuses or leaves open | Tests |
| --- | --- | --- | --- | --- | --- | --- |
| Web shear, solid and beside a hole | S100 G2.1, G3 | 1.60, 0.95 | Checked | h/t to 200 | Stiffened webs, tension field: G2.2 | `cfs-verification` |
| Web crippling, single web, four cases | S100 G5, Table G5-2 | by case: 1.65 to 1.85, 0.80 to 0.90 | Checked | h/t to 200, R/t, N/t and N/h limits | A load on both flanges away from the ends on webs under 4-1/2 in is taken as an end one | `cfs-outside-programs` |
| **Corrected.** Web crippling, two webs back to back | S100 G5, Table G5-1 | 2.00, 0.75; interior, one flange 1.75, 0.85 | Checked | A load on one flange by the pair's own rows. On both flanges with the flanges fastened, two single webs by Table G5-2, 1.75 and 0.85, where it is stated that each takes half: provisional, [CFS-P4-03](../../structural-decisions/steel-verification.md#a-back-to-back-header-pressed-from-both-sides) | Left open where that isn't stated. No test of it was found | `cfs-outside-programs` |
| **Corrected.** Which of the four cases a bearing is | S100 G5 | - | Limited | Under 1.5 flat webs to the end and to the load across, read from the wall for its headers ([approved, with its limits](../../structural-decisions/steel-verification.md#where-cfs-p4-02-applies)). 2.5 webs of member past an interior bearing | Where nobody says how far the load is, a member or header by itself takes it as farther and says so. On a span it stays open | `cfs-connection-checks`, `cfs-wall-systems` |
| Beside a hole | S100 G6 | times the reduction | Limited | A hole at a stated distance. **New**: a missing distance is left open | A hole between two loads isn't covered | `cfs-strength`, `cfs-connection-checks` |
| Bending with web crippling | S100 H3(a), H3(b) | 1.70, 0.90 | Checked | One web or two. A nested header has its own rule, S240 B3.3.2.5, at 1.85, 0.85 | - | `cfs-strength`, `cfs-verification` |
| **New.** Under a load on a span, with its bending | S100 G5, H3 | the same | Limited | `bearingIn` on a point load | Loads stated as spread are taken as spread | `cfs-connection-checks` |
| **New.** Bearing stiffener, thick and fitted | S100 F5.1 | 2.00, 0.85 | Limited | Flats stocky enough to yield, tight on the flange | A piece too thin | `cfs-connection-checks` |
| **New.** Bearing stiffener, thin | S100 F5.2 | 1.70, 0.90 | Limited | A load on both flanges, stud or track piece, 3 fasteners, 1-1/2 in bearing | A load on one flange. Pieces outside those limits (F5.3) | `cfs-connection-checks` |
| **New.** Clip angle at a rim track | S240 B2.5.1 | 1.80, 0.85 | Limited | Joists 8 to 12 in and 43 to 97 mils, 1-1/2 in angle, 3 screws a leg | Anything outside the tested range | `cfs-connection-checks` |

## Twist

| Check | Clause | Factors | State | Covers and needs | Refuses or leaves open | Tests |
| --- | --- | --- | --- | --- | --- | --- |
| Twist with bending | S100 H4 | 1.67, 0.90 | Limited | A load off the shear center, brace spacing | Direct Strength with twist and axial load together | `cfs-systems`, `cfs-twist-combined` |
| Pushed off center on a braced member | by its braces, below | - | Limited | - | - | `cfs-connection-checks` |

## Braces

| Check | Clause | Factors | State | Covers and needs | Refuses or leaves open | Tests |
| --- | --- | --- | --- | --- | --- | --- |
| **New.** Force at each flange from bending | S100 C2.2.1 | against a stated strength | Limited | Even and point loads, off center, pushed sideways, uneven braces | Z-sections (another rule), pairs | `cfs-connection-checks` |
| **New.** Force and stiffness for a column | S100 C2.3 | 2.00 and 0.75 on stiffness | Limited | 1% of the load, stiffness from the shortest space | - | `cfs-connection-checks` |
| **New.** Wall stud bridging | S240 B3.4.1 | the same | Limited | 2% of the load, together with C2.2.1 | - | `cfs-connection-checks` |
| **New.** The free flange of a decked joist or rafter | S240 B2.6, B4.5 | the same | Limited | Every 8 ft. The 2020 edition also wants members 24 in apart or less | Deck that isn't stated to meet the clause | `cfs-connection-checks` |
| **New.** Connection, gathering along the line, anchorage | statics | against stated strengths | Limited | Members to one anchorage | Any part not stated is open. **A piece that is only drawn braces nothing** | `cfs-connection-checks` |
| Sheathing on both faces of a stud | S240 B1.2.2 | against a stated axial load | Limited | The same sheathing on both, the load its fasteners can brace, and the stud again with it gone | One face, for curtain walls | `cfs-systems`, `cfs-verification` |

## Screws and straps

Three answers are kept apart: the screw, the sheets it joins, and the assembly.

| Check | Clause | Factors | State | Covers and needs | Refuses or leaves open | Tests |
| --- | --- | --- | --- | --- | --- | --- |
| Sheet in shear: tilting and bearing | S100 J4.3.1 | 3.00, 0.50 | Checked | Two sheets, screws 0.08 to 1/4 in across | - | `cfs-outside-programs` |
| The screw itself, in shear and tension | S100 J4.3.2, J4.4.3 | as its maker states | No evidence | Its strength and source are typed in | No maker's figure ships: #148 | `cfs-strength` |
| Pull-out, pull-over | S100 J4.4.1, J4.4.2 | 3.00, 0.50 | Limited | Washer size stated | AISIS100.cs follows a later supplement, so it can't be compared | `cfs-strength` |
| Shear with pull-over, pull-out or the screw's tension | S100 J4.5 | 2.35, 0.65; 2.55, 0.60; 3.00, 0.50 | Limited | The tested sheets and screws | Equal sheets, for pull-over | `cfs-strength`, `cfs-connector` |
| Tear-out at an edge | S100 J6.1 | 3.00, 0.50 | Limited | The distance toward the edge | - | `cfs-strength` |
| Spacing and edge, S100 | S100 J4.1, J4.2 | limits | Limited | 3 and 1.5 diameters | - | `cfs-strength` |
| **New.** Spacing in light framing | S240 B1.5.1.3 | 80% from 2 to 3 diameters | Limited | `spacingRule: "framing"` | Under 2 diameters. An edge short of 3 diameters in the direction of load | `cfs-connection-checks` |
| **New.** A strap's own yielding and rupture | S100 D2, J6.2 | 1.67, 0.90; 3.00, 0.50 | Limited | Rows, stepped rows, shear lag | Block shear | `cfs-connection-checks` |

## Studs in track

| Check | Clause | Factors | State | Covers and needs | Refuses or leaves open | Tests |
| --- | --- | --- | --- | --- | --- | --- |
| One stud, two together, two back to back at an opening | S240 B3.2.5.1(a) to (c) | 1.70, 0.90; 1.90, 0.85; 2.10, 0.75 | Limited | The lower of web crippling and the track punching through, picked in the method used | Pairs that don't say how they are joined. The factors are as corrected in CFS-P2-21, -26 and -27 | `cfs-2020`, `cfs-wall-systems` |
| **New.** The tested range | S240 Tables B3.2.5.1 | - | Limited | Track 33 to 50 ksi, legs 1-1/4 to 2-3/8 in, screws by stud thickness. Refused outside it. What isn't stated is named in the note | - | `cfs-connection-checks`, `cfs-2020` |
| **New.** Not screwed to both legs | S240 B3.2.5.1(d), (e) | S100 G5's | Limited | Halved beside an opening | Track thinner than the stud | `cfs-connection-checks` |
| Slip track | S240 B3.2.5.2 | 2.80, 0.55 | Limited | Gap, spacing. **New**: No. 10 screws, and half the effective length past the stud | - | `cfs-strength`, `cfs-connection-checks` |

## Clips, hangers, hold-downs and anchors

| Check | Clause | State | Covers and needs | Refuses or leaves open | Tests |
| --- | --- | --- | --- | --- | --- |
| A product by its own document | S100 K2 | Limited | Product, document, evidence, method, steel, screws, edges, gap, installation. A strength counts only inside its limits | No product ships, and none is verified: #148 | `cfs-connector` |
| **New.** The concrete, masonry or wood under it | the material's own standard | Limited | Names the calculation this program has for it, and takes its ratio and source | Until one is given the item is open. An interaction with another load is the engineer's | `cfs-connection-checks` |
| Welds, bolts, power-driven pins | S100 J2, J3, J5 | Missing | - | Take a stated strength | - |

## Missing, and why

| What | Clause | Why it isn't here |
| --- | --- | --- |
| L-shaped headers | S240 B3.3.3 to B3.3.5 | A header made another way, with its own test range. Nothing in the model draws one |
| Strength of a Z, hat, angle or lips-to-lips pair | S100 E to H | The lipped C's equations aren't theirs: #203 |
| Transverse stiffeners for shear | S100 G2.2, G4 | Not used in framing of this size |
| Stiffeners outside F5.1 and F5.2 | S100 F5.3 | Takes tests |
| A member running past an end bearing | S100 G5 | Would raise the strength. Left out, which reads low |
| Slender webs, 15% more joist bending | S240-20 B1.6, B2.2.1 | CFS-P2-22 |
| Welds and bolts | S100 J2, J3 | Stated strengths stand in |

## Elsewhere

Z-purlins and lapped roofs are #203. Drift of unblocked, gypsum, fiberboard and
Type II walls is #127: the standards have no equation for them. Diaphragms, B2 from
a story's drift, the seismic design of a whole building, later editions of S100
(#147) and makers' catalogs (#129) are other work. Comparing framing by weight
uses these checks as they are: [how](FRAMING-OPTIONS.md).
