# Comparing steel framing by weight

What the program does to find lighter framing for one wall, floor or roof, what was
there before, and what was checked. Written 2026-12-30 by one coding agent. The
decisions are [CFS-P5-01 to -11](../../structural-decisions/steel-verification.md#lighter-framing).
The owner has approved all of them, -11 as work deferred. #144, separate verification, is open for all of it.

It adds no strength equation. A choice is framed and checked by the code that
frames and checks the wall, floor or roof itself.

## What was there before

| Capability | Before | Used here |
| --- | --- | --- |
| Framing a wall, floor or roof from its host | Complete | As it was |
| Member, connection, bracing and deflection checks | Complete within [their limits](CAPABILITIES.md) | As they were |
| Weight, cut list, screws | Complete | As they were |
| Selected products, printed values, roll formers | Partial: no product ships, no machine row is verified | As they were |
| Acceptance that goes stale, kept results | Complete | As they were |
| Choosing one member (`struct.cfs_select`) | Complete. It ranks sections for one span | Left alone. It knows nothing of tracks, headers or spacing |
| Trying named wall options (`structural.steelWallOptions`) | Partial: walls only, listed one by one. **Three faults**, below | Corrected, and kept |
| Making the combinations, for walls, floors and roofs | Missing | Built |
| Spacing, sizes and bridging together, with whole weight | Missing | Built |
| Why each fails, what is close, whether everything was looked at | Missing | Built |
| Preview and apply | Missing | Built |
| Whether a stated load or strength holds for other framing | Missing | Asked for each: [below](#what-goes-with-a-choice-and-what-doesnt) |
| Costs, several sets at once, what reactions do underneath | Missing | [Not done](#not-done) |

`structural.steelWallOptions` had three faults (CFS-P5-09), and each could call something
a fit that wasn't:

- It tried another spacing with the load each stud had at the old one. Studs at 24 in
  that are at 1.10 read as passing. Now the load goes with the spacing, up or down.
- It left out the wall's uplift, and how its header is put together. Both are kept.
- It said "fits" though the wall never said who works out its screws, its anchors or its
  uplift, or though a stated strength was for other sections. Those are open now.

It now lays out, loads and judges an option with the code `structural.optimizeSteelFraming`
uses, so the two can't differ. It takes no evidence, so most options that change
something read as open. To choose one, use the search. Nothing it returned was ever stored.

## How a comparison runs

1. The choices listed are combined. Tracks, rims, headers and trimmers follow the
   studs, joists or rafters unless they are listed too. 500 combinations are made
   unless `most` says otherwise.
2. Each is laid out in full and all of its steel weighed: tracks, headers, jacks,
   kings, cripples, blocking, bridging, posts and beams too.
3. They are checked in full from the lightest up. Checking stops past `closePercent`,
   5% unless stated, over the first that passes. What is left is heavier. 60 are
   checked unless `most` says otherwise.
4. Equal weights go by fewer pieces, then fewer sections, then name, so the order
   the choices are listed in doesn't matter.

| Result | Meaning |
| --- | --- |
| feasible | Framed, every required check passes and nothing is open |
| failed | A check is over, or a product or machine that has to be there isn't |
| incomplete | Nothing is over, and something isn't settled for this choice |
| unsupported | It can't be framed, or a check doesn't cover it |

Only a feasible one is ever recommended or applied. `searched` gives the counts and
says whether anything lighter was left unchecked.

## What goes with a choice, and what doesn't

**Loads do.** A floor's or roof's are per area, and stay as stated. The load on each
joist or rafter is worked out again from its spacing and spans. A stud's own load
goes with the spacing, so the load along the wall is what it was. The choice stays
incomplete until `carries.studLoad` says that it is spread along the wall. A load on
a numbered member is never dropped, and can't be placed at another spacing, so that
choice is incomplete.

**What was stated for the framing as it is doesn't**, by itself (CFS-P5-05):

| Stated | Asked for again when these change |
| --- | --- |
| Bridging and bracing | Member, its spacing, the direction, the bridging |
| A connection's strength | What it joins on either side, and the steel. Not the spacing: that changes its load |
| A product with a document | The same, but the document's least thickness covers a thicker member of the same shape, if it gives one |
| A header's detail, screws, ends and load split between webs | The header, how it is put together, and what holds it |
| Hold-downs, ties, anchors, strapped or sheathed bays | Studs, tracks, and the spacing where it matters |
| Anything settled elsewhere | Any change |

`carries.evidence` says which of these hold, for which choices, and why:

```ts
{ of: ["joist_beam"], for: { joist: { leastMils: 54 }, rim: ["1000T200-54"] }, why: "Detail 7/S-501" }
```

One claim has to cover every part of the change its evidence depends on. Two that
each cover half say nothing of both at once. Heavier steel isn't excused. `for:
"listed"` covers every choice listed, for whoever has worked them all out. Whatever
is left uncovered makes the choice incomplete and is printed by name. A choice put
on by a claim keeps it, and the reason, with the framing. If another search is kept there,
it asks before taking its place.

**Thin steel in strong grades** (CFS-P5-06). Sections of 33 and 43 mil are usually
stocked at 33 ksi. AISI's strength rules don't forbid more, but a framing nobody can buy
isn't an answer. So a generic section thinner than 54 mil in steel over 33 ksi stays
incomplete until that section is confirmed in that grade:

```ts
carries: { steel: [{ section: "600S162-43", fyKsi: 50, fuKsi: 65, source: "Supplier's quote 12" }] }
```

It holds for no other section, thickness or grade, so the track needs its own. A verified
product goes by its maker's document and needs none. One nobody checked does.

## What was checked

All inputs are synthetic. Tests are in `cfs-optimize`, `cfs-evidence`, `cfs-supply` and `cfs-wall-options`.

| Case | What was found |
| --- | --- |
| The lightest fails | A 20 ft wall in 35 psf wind: 33 mil studs at 24 in, 217 lb, fail |
| A heavier one passes | 43 mil at 24 in, 273 lb, against 405 lb as drawn |
| Spacing changes the load | A stud's 900 lb at 16 in is 1,350 lb at 24 and 675 lb at 12: 675 lb a foot each time. A joist's moment goes with its spacing, and the floor's weight on its walls stays within 0.5% |
| Another section | A joist from 54 to 68 mil passes only with a claim for its hanger, bracing and ties. One for 97 mil, or for half of the change, isn't enough |
| Another connection | A changed girder asks for its seat, its posts and the joists' hangers. A changed header asks for its ends, screws and load split. A product's least thickness covers a thicker joist, not a wider one or another header |
| Thin steel at 50 ksi | 43 mil studs and track pass only with a confirmation for each. One for another flange, depth, thickness or grade, or for the stud alone, isn't enough. Ratios and weight are the same either way |
| Missing evidence | A connection with no strength stays open whatever is claimed. New bridging that says nothing of what it holds doesn't get the old bracing |
| Bearing governs | That wall's king studs in their track, 1.13 of what they hold |
| Deflection governs | A floor held to span/720: 68 mil joists at 24 in fail on it alone |
| Bracing governs | A floor's joists pass with three rows of strapping and fail in bending with one. None drawn and still claimed is incomplete |
| A connection governs | A header's hanger at 60 lb rules out every joist |
| A product nobody verified | Named as unverified. Refused where `verifiedProducts` is asked |
| A machine whose limits aren't known | Incomplete, never taken as able |
| Nothing passes | None is recommended, and what stops them is counted |
| Effective Width against Direct Strength | 33 mil at 24 in, 217 lb, by the first. The second puts it at 1.07 and picks 16 in, 261 lb |
| ASD against LRFD | The governing check and its ratio change with the method |

Three checks are about the search and not the strengths:

- Every wall and floor choice was also framed from the start with those sizes and that
  spacing. Weight, member count, result, governing check and ratio are the same.
- Checking everything finds the same framing as stopping early.
- The weight agrees within 5% with member lengths times published areas at 490 lb/ft³.

These show that the search is faithful to the engine. They say nothing new about the
engine's strengths, and the same agent wrote both.

## On the Showcase

Synthetic, like every load there. The schedules compare the choices again from the
model each time they print.

| Sheet | Before | Now |
| --- | --- | --- |
| S-635, floor | 1000S162-68 at 16 in, 2,039 lb | 1000S162-54 at 16 in, 1,709 lb |
| S-637, gable | 800S162-68 rafters, 2,312 lb | 800S162-54 at 24 in, 2,022 lb |
| S-631, south wall | 600S162-54 at 16 in | The same. No choice passes, since how the strapped bay's lean gets into its shear isn't stated |

## Not done

- One wall, floor or roof at a time. Sets chosen together, and the same stud sizes through a
  building, are for Phase 6 to evaluate (CFS-P5-11). Reactions are reported before and after, and
  what is underneath isn't checked. The lightest floor can need a heavier wall.
- Loads are taken as stated. A floor's load per area includes whatever was allowed for
  the framing's own weight, and isn't lowered for lighter framing.
- A claim is somebody's word. The program checks that it covers the choice, not that
  it is right. The gap at a stud's end is taken as the project's tolerance, and stays.
- A confirmation of supply is taken as stated. The program doesn't read the quote.
- A connection's strength is asked about even where the framing has no such joint.
- Nothing is priced, until there are reliable prices to use. Weight, pieces, cuts, sections, screws and waste stay separate.
- Waste packs the longest pieces first into the stock lengths listed, with no saw
  cut. It is an estimate.
- Doors, windows, walls and supports never move. Joists turn only to the directions listed.
- Z-purlins and laps (#203), new strengths, frame analysis, a building's seismic
  design and machine files are other work.
