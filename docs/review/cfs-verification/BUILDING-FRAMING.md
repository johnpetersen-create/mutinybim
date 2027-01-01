# Choosing a building's steel framing together

What the program does to carry gravity loads down through a steel building and to choose
its roofs, floors and walls together, what was there before, and what was checked. Written
2026-12-30 by one coding agent. The decisions are
[CFS-P6-01 to -13](../../structural-decisions/steel-verification.md#framing-chosen-together).
The owner approved all of them on 2026-12-31, some with conditions. The same agent wrote the code, its tests and the hand counts below,
so none of this is independent verification, which #144 stays open for.

It adds no strength equation. Each set is framed and checked by the code that does it alone.

## What was there before

| Capability | Before | Now |
| --- | --- | --- |
| Loads by case from framing to walls, posts, beams and footings, with what is lost named | Complete for wood framing and trusses (`gravity-transfer`) | The same engine takes steel floors and roofs |
| A wall over a wall, headers over openings, a wall that stands off the one below | Complete there | As they were |
| A steel floor's or roof's own reactions | Worked out for its own combined load | As they were, and compared with what the path brings |
| Loads on a steel wall's studs, headers and jacks | Stated by hand, one figure for every stud | Stated by hand, or each member's own from the path (`design.takedown`) |
| Uplift through the path | Wood only | Steel walls too, by case and with its sign |
| Lighter framing | One wall, floor or roof at a time (CFS-P5-10) | Several on one path together |
| The same stud for several walls | Missing (CFS-P5-11) | A group the engineer names |
| How wind and seismic force get through floors and roofs to the walls | Missing | Missing, and said wherever a building is compared |

## How a wall gets its loads

1. The path gives each load on the wall by case: what it is from, where it lands, and how much.
2. It goes to the stud in line with it, or to the two either side as a lever along the track. The
   top track is checked for bending there. Nothing is spread along the wall.
3. Over an opening, cripples carry it to the header and the header to the jacks. The header is checked
   for an even load that bends, reacts and sags at least as much as the real ones.
4. An upper wall is read the same way first. Each of its studs and jacks comes down on the wall below
   where it stands, through the floor between, and only against a stated strength for what is there.
5. Live load is also put on some of a continuous member's spans and not others, where that brings more.
6. Each member takes the worst of the ASCE 7 combinations, down and up, for the edition and method the wall states.

Against uplift, only the share of the dead load that is stated as surely there counts (`takedown.leastDead`), and
none of the wall's own. [What dead load is, and where it counts](../../structural-decisions/steel-verification.md#what-dead-load-is-and-where-it-counts).

A wall is left open where any of this can't be read, where its own weight isn't stated or may be in twice, where it
is lifted and no least dead load is stated, or where the same load is stated by hand as well.

## How sets are compared

Sets are taken from the top down, always going on from the lightest total so far, and only while every set
so far passes under what is over it. The first to reach the bottom is the lightest of what was listed. Two
framings that load everything below alike are one to what is below, and the lighter goes on.

- The weight is all the steel of the sets listed, and of every steel set that carries them.
- A group of walls takes only sizes that all of them can have and that pass in each. What agreeing adds is
  given in pounds, and is never added to the weight. Kings, jacks and headers are counted apart.
- 600 checks and 20,000 combinations are made unless `most` says otherwise. Past either, the result says that it
  stopped, and nothing in it is called the lightest.
- What each set would take by itself is shown put together too, passing or not.
- Evidence follows CFS-P5-05 and -06: what is stated for one framing holds for another only where
  someone says so.
- Putting one on is one edit. It is refused if anything it was compared from has changed.

## What was checked

`cfs-takedown`, `cfs-path`, `cfs-building` and `cfs-building-kit` in
`packages/bim-pack-structural/__tests__`, and `showcase-steel-building-s661` in `bim-first-party`.

A hand count of two stories, 16 ft by 12 ft, a tied gable with 12 in eaves, a door in one lower wall. Roof 12 psf
dead and 25 psf snow, floor 15 psf dead and 40 psf live, walls 8 psf:

| Each side | Dead, lb | Live, lb | Snow, lb |
| --- | --- | --- | --- |
| Roof, 9 ft by 12 ft | 1,296 | | 2,700 |
| Upper wall | 768 | | |
| Under the upper wall | 2,064 | | 2,700 |
| Floor, 8 ft by 12 ft | 1,440 | 3,840 | |
| Lower wall with the door, without it | 714, 874 | | |
| On each footing, with the door, without it | 4,218, 4,378 | 3,840 | 2,700 |

The program gives the same at every story, by case, and what is applied is what arrives. S-661 is another
count: 16,025 lb dead, 12,800 lb live and 10,800 lb snow on its two footings.

| Case | What it shows |
| --- | --- |
| Uplift | 0.6 of 30 psf up less 0.6 of the dead load leaves 1,166 lb on the upper wall with all of the dead load counted, 1,361 lb with three quarters and 1,944 lb with none. It stays open until a share is stated, and its screws, ties and hold-downs |
| A wall's weight in twice | A dead line load along a wall that states its own weight is an error until it is said to be something else |
| Opening under loads | Everything over the door reaches the jacks through its header |
| Rafters at 24 in on studs at 16 in | The loads miss the studs, and the track over them is checked for it and fails |
| Every combination, one by one | 32 combinations put on the model and checked in turn. The search finds the same lightest |
| A lighter floor alone | 17 lb lighter by itself. Its joists land between studs and bend the track far past its strength, so the whole fails |
| Same studs | Passes only with a size every wall can take. Where none passes, it says which wall stops each |
| An upper wall that stands in from the lower | The joist under it is named and left open. Its load is never moved to the wall below |
| Walls framed in something else | Their load is listed with what is left to check. Nothing is claimed for them |
| Stopped at the limit | Said, and not called the lightest |
| Something changed after the comparison | Refused |
| An accepted lower wall | Goes stale when what is over it changes, and is current again when that is undone |
| LRFD | Its own combinations and ratios |

## On the Showcase

S-661, synthetic. As first drawn, 2,380 lb. With one stud for each story, 2,145 lb. Each wall with its own
stud, 1,991 lb, so agreeing adds 153 lb. Each set's own lightest, chosen apart, is 1,959 lb and fails at the top
track of the lower walls.

## Not done

- Diaphragms, collectors, torsion and a building's seismic design. Shear and strap panels are still checked
  for the force stated on each. One that passes doesn't show that the building stands sideways.
- Soil, settlement, footings and anchors into them. The loads that reach them are listed.
- A wall that stands on a floor between supports. The joist's load is worked out by the path, and has to be stated on
  that floor for its own check. The transfer isn't designed.
- Trusses and girders that change with the search, and joists turned to bear elsewhere.
- Dead loads are the ones stated and are taken to have the framing's weight in them. They don't
  follow the sizes chosen, so a lighter choice is checked for no less.
- Seismic, rain, flood, soil and ice loads aren't on the path.
- Live load isn't reduced for area. State the reduced load.
- A drift that rests on a wall's stiffness, and floors that share load by theirs.
- Nothing is priced. No wall, opening or support is moved, and no wall is taken to bear that isn't stated to.
