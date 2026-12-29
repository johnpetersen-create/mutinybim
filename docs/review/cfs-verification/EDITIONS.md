# AISI editions, by clause

What the 2020 editions change, and what the program does with each change. Written
2026-12-29. S240-20 and S400-20 are worked out for what the program already covered
under 2015: alone, and in a model by its Code of Record. A result says which edition
it used, and a change of edition makes an acceptance stale.

**Read:** AISI's own published copies of S100-16 with S2-20 and with S3-22, S240-15 and -20, S400-15 with S1-16 and -20, and SFIA's copies of the 2026 editions. They are copyrighted, so nothing is quoted. **Not read:** the IBC itself. That IBC 2024 references S100-16 (2020) with S2-20, S240-20 and S400-20 comes from ICC's Chapter 35 page as shown in search results. For IBC 2021 it comes from secondary sources. An adopting state or city can amend either.

## Conclusion

| Standard | Program | IBC 2021, 2024 | Gap |
| --- | --- | --- | --- |
| S100 | 2016 (2020) with S2-20 | the same | **None** |
| S240 | 2015 and 2020 | 2020 | None in what the program covers. [What is left out](#s240-15-to-s240-20) |
| S400 | 2015 and 2020 | 2020 | None in what the program covers: strap walls and sheathed walls. The expected strength differs most |
| S230 | 2019 | 2019 | None known. S230's limits were not read |

## Strap walls: more force under S400-20

S400 makes the chords, hold-downs, anchors and collector stronger than the strap,
so the strap yields first. The two editions work out that strap force differently:

- **S400-15 E3.3.3:** the strap's yield strength times Ry.
- **S400-20 E3.3.3:** the same, plus the strength of the wall's finish. The
  finish counts for at least 0.2 of the wall's nominal strength, and the total
  stops at 1.8 times nominal.

| Strap's Ry | 2015 factor | 2020 factor, at least | Least increase |
| --- | --- | --- | --- |
| 1.1 | 1.1 | 1.3 | 18% |
| 1.3 | 1.3 | 1.5 | 15% |
| 1.4 | 1.4 | 1.6 | 14% |
| 1.5 | 1.5 | 1.7 | 13% |

This holds where the strap's strength sets the force. Where the load times the
overstrength factor is less, it sets the force in both editions and there is no
increase. A stronger finish raises it further, up to 1.8: 64% more than 2015 for
a Ry of 1.1. [Which parts carry the finish's share](S400-20-WALLS.md) is not the
same for all of them: the strap's own connections hold the strap alone.

Sheathed walls go the other way. S400-15 is taken as a flat 1.8 (1.5 for gypsum
and fiberboard). S400-20 gives 1.2 to 1.8 for wood and steel sheet, and keeps 1.5.
[How it is worked out on each kind of wall](S400-20-WALLS.md#sheathed-walls).

**So 2015 results are not a safe stand-in on a project under the 2020 editions.**
A strap wall's chords and hold-downs could be under strength. A model's record
decides which is used, and nothing is worked out where S240 and S400 are of
different years.

## S240-15 to S240-20

Every S240 clause the program checks was compared, and each says the same in 2020
under the same number unless it is in the second table. `SAME_IN_2020` in
`cfs-edition.ts` is that list. A check citing any other S240-15 clause is left open
under 2020, and `cfs-2020.test.ts` holds that.

**The same:** B1.2.2 and B1.2.2.4 (studs braced by sheathing), B1.2.3 (loads in line with
studs), B1.3.1 and B1.3.2 (pairs of studs), B3.2.1.1(b) (sheathing screws), B3.2.5.2 (slip
track), B3.3.1 and B3.3.2 (box and back-to-back headers), B3.4.1 (2% bracing force), B3.5
(deflection), B5.2 (sheathed walls: factors, chords, anchorage, drift), C3.4.3 (seat gaps),
and the tolerances that settle whether a stud fits its track (Table A5-1, now A5-3).

| Clause (2020) | Change | What the program does |
| --- | --- | --- |
| B3.2.5.1 | Bearing length is the track's leg, up to 2-3/8 in, for one stud away from openings. It was 1-1/4 in for all | **Built.** The leg comes from the track in a model, and from `flangeIn` alone. 1-1/4 in where it isn't stated. A leg outside 1-1/4 to 2-3/8 in is refused. The factors are the same in both editions, and two studs had the wrong one under 2015: [corrected](#the-2015-correction-for-two-studs-in-track). [Jambs back to back](#two-studs-back-to-back-at-a-jamb) were left out under both. CFS-P2-21, -26 |
| B5.3.1 | A strap wall from 2 to 1 up needs a frame analysis. It was past 2 to 1 | **Built.** Exactly 2 to 1 asks for `frame` under 2020 and not under 2015. Seismic walls ask past 1.9 in both. CFS-P2-23 |
| B5.2, B5.3 commentary | The building's lean grows chord, hold-down and anchor forces | **Built.** Every wall says how. [SWAY.md](SWAY.md) |
| B1.6 | Web crippling for webs with h/t from 200 to 260 | Not used. Those webs are refused in both editions: S100's own limit for bending is 200. CFS-P2-22 |
| B2.2.1 | Up to 15% more bending for floor joists under stated conditions | Not used, so a joist reads the same or lower. CFS-P2-22 |
| B1.5.1.3.1 | Screw edge distance falls from 3 to 1.5 diameters | No change. The program already asks for S100 J4.2's 1.5 |
| B3.3 | L-headers use local-buckling strength | Not covered in either edition |
| A5, Table A5-5 | A 150 track flange is listed | No change. Sections are read from their designation |
| B5.2 | Effective strip method per unit length; no blocking thickness cap | Not covered in either edition. Strengths are typed in |
| A1.2.4, C4.1.4, D | Conflicts between documents; overdriven screws; inspection | Not checked |
| B1.2.4, B5.4 | Steel deck diaphragms | Not covered |

In both editions the program doesn't ask for the track flange, track yield, screw size
and slip track end distance the stud end's tests were limited to (CFS-P1-17, issue 271).
Under 2020 it does hold the track flange, because the strength now counts it.

S201 was folded in, and Appendix 2 tests moved to S921.

### The 2015 correction for two studs in track

B3.2.5.1 gives a stud's end 1.70 (0.90 LRFD) for one arrangement: a single stud away from openings. The rest of its table, two studs among them, takes 1.90 (0.85). Both editions say so. The program gave two studs the single stud's factor under 2015.

| Two studs, away from openings, S240-15 | Was | Now | Change |
| --- | --- | --- | --- |
| Two 600S162-54, ASD | 1,938 lb | 1,734 lb | -10.5% |
| The same, LRFD | 2,965 lb | 2,800 lb | -5.6% |

By hand: 3.7 x 0.0566² x 50 x (1 - 0.19√(0.0849/0.0566)) x (1 + 0.74√(1.25/0.0566)) x (1 - 0.019√(5.717/0.0566)) is 1.647 kips a web. Two are 3,295 lb, over 1.90 or times 0.85.

**What moves:** the check of the ends' push on the track, in

- a member calculated as two studs with an end in track, alone or from a script or a list of sizes to choose from;
- a two-stud chord in track of a wall strapped on one face, alone or as a panel in a model. Only a chord that bends pushes on its track, so straps on both faces don't reach it.

That is where each stud has 200 lb of axial load or less. With more, S100 G5 is lower and still governs in track as thick as the stud. In thinner track the change is smaller, down to nothing.

**What doesn't:** one stud, studs beside an opening, headers (they sit on a bearing), sheathed walls' chords, floors, roofs and everything under 2020. Of 22,016 cases run before and after, 659 changed, all of them these. Every one went down, none changed any other check, and none of the 16,512 with one stud or under 2020 moved.

### Two studs back to back at a jamb

Item (c) of the same clause, alike in both editions, gives a curtain wall's jamb of two studs back to back a second limit: the track can punch through, 15.2 t² Fu for the pair. The lesser of that and the webs is over 2.10, or times 0.75, whichever of the two it is. A track end now says how its two studs are put together:

| `pair` | Checked by |
| --- | --- |
| `back_to_back_jamb`, or `back_to_back` with `place` beside an opening | (c). Only in track as thick as the studs, with a 1-1/4 in leg, stated. Anything else is refused |
| `back_to_back`, away from openings | (a), 1.90 or 0.85 |
| `toe_to_toe` | (a), 1.90 or 0.85, with the lower coefficient beside an opening |
| not said | Not checked, unless S100 G5 is lower however they are put together |

| Two studs, 50 ksi, in track as thick | Away from an opening, ASD / LRFD | Jamb, ASD / LRFD | Change |
| --- | --- | --- | --- |
| 600S162-54, 65 ksi track | 1,734 / 2,800 lb | 1,507 / 2,374 lb | -13% / -15% |
| 600S162-54, 45 ksi track | 1,734 / 2,800 lb | 1,043 / 1,643 lb | -40% / -41% |
| 600S162-68, 65 ksi track | 2,587 / 4,179 lb | 2,341 / 3,687 lb | -9% / -12% |

By hand, for the first: 15.2 x 0.0566² x 65 is 3,165 lb, under the webs' 3,295. In 68 mil the webs' 4,916 is under the track's 5,023.

**What moves, in both editions:** two studs with an end in track, as a member or as the chord of a wall strapped on one face, alone or in a model.

- Those that don't say `pair` go from a number to not checked, or keep S100 G5's number.
- Two studs in thinner track are refused under S240-15 too. No item covers them.
- Past 200 lb on a stud, the item is taken as well as S100 G5, and the lower governs. The clause itself stops at 200 lb.
- In a model, a panel whose chords are an opening's king studs is refused if it says they stand away from one.
- A wall accepted before this stays accepted, and its results say what isn't checked. Saying `pair` changes its inputs, so it has to be accepted again.

**What doesn't:** one stud, headers, sheathed walls' chords, floors and roofs. The model's own king and jack studs are checked one at a time, each as a single stud. Two kings on a side are not taken as back to back.

The screws aren't asked for. The clause needs No. 10 or larger through both legs, and the result says it takes them as there.

Of the 22,016 cases, 11,008 have two studs, and none of them says `pair`. Before, 5,776 of those had a number for the end. Now 4,632 have none, 12 are lower and 1,132 keep S100 G5's. Nothing went up, no other check moved, and none of the 11,008 with one stud changed.

### LRFD ends of one stud

Two ends are the lower of two rules, in both editions. The program picked by the ASD values for both methods, and the factors aren't in the same proportion. It now picks by the method in use.

| End | The two rules, ASD and LRFD factors | LRFD could read high by, from the factors alone |
| --- | --- | --- |
| In track beside an opening, over 200 lb | B3.2.5.1: 1.90, 0.85. S100 G5: 1.75, 0.85 | 8.6% |
| In track away from one, over 200 lb | B3.2.5.1: 1.70, 0.90. S100 G5: 1.75, 0.85 | 2.9% |
| In a slip track | B3.2.5.2, the leg: 2.80, 0.55. S100 G5, flanges unfastened: 1.85, 0.80 | 4.1% |

What moves, all LRFD and all down:

| One stud | Was | Now | Most it falls |
| --- | --- | --- | --- |
| 68 mil beside an opening, lips to it, in 68 mil track, over 200 lb. 600S162-68, 50 ksi | 1,570 lb | 1,451 lb | 7.5% |
| 68 mil away from openings in 33 mil track, over 200 lb. 400S162-68, 50 ksi, 65 ksi track | 1,521 lb | 1,513 lb | 0.5% |
| 43 mil in a slip track. 350S162-43, 33 ksi, 68 mil 50 ksi track, 1 in gap, 12 in spacing | 394 lb | 380 lb | 3.6% |
| 54 mil in a slip track. 600S162-54, 33 ksi, 54 mil 33 ksi track, 1/4 in gap, 12 in spacing | 557 lb | 553 lb | 0.7% |

In a model that is the king studs of a bearing wall, any upright under a slip track, and a one-stud chord in track of a wall strapped on one face. Of 165,008 cases run before and after, 998 changed. No ASD result, other check or two-stud end moved, and nothing went up.

**An accepted wall isn't invalidated.** Its acceptance is tied to its inputs, and a corrected rule isn't one. The wall reads its new numbers each time, so one that is now over says so and names the check, while its acceptance still reads as current. In one LRFD wall with 600S162-68 kings, an end accepted at 0.96 reads 1.04. Look again at any LRFD wall accepted with 68 mil kings, or with a slip track.

The same choice by ASD is left in S100's tension check, where LRFD reads at most 0.2% high: CFS-P2-28.

## S400-15 with S1-16 to S400-20

| Clause (2020) | Change | Effect | What the program does |
| --- | --- | --- | --- |
| E1.3.3, E2.3.3 | Expected strength of wood and steel sheet: 1.1 plus finish over nominal, from 1.2 to 1.8 | Design force falls or stays | **Built.** Needs `finish`. [Each kind of wall](S400-20-WALLS.md#sheathed-walls) |
| E3.3.3 | Strap walls: Ry plus finish over nominal, at least Ry + 0.2, at most 1.8 | **Design force rises** | **Built** |
| E6.3.3 | Gypsum and fiberboard stay at 1.5 | None | **Built** |
| B3, E1.4.1.2, E2.4.1.2, E3.4.2, E6.4.1.2 | One name, "capacity protected component", for what must outlast the wall. The rule for its force moved to B3 | The parts are the same. For strap ends the force is [the strap's own](S400-20-WALLS.md#the-straps-own-ends) | **Built** |
| E1.4.1.1, E2.4.1.1 | Framing, screw and shape limits | The same, except that blocking may be thicker | Checked from the typed row, as in 2015 |
| E1.4 | Drift under masonry or concrete goes to the building code | Small | The limit is stated, in both |
| F3 | Bare steel deck diaphragm | - | Not covered |

## Later editions, not needed for IBC 2021 or 2024

**S100-16 with S3-22.** Tempting because new tools use it, wrong for these codes. Worked out from its text:
- Web shear is one new curve, factor 1.67 in place of 1.60. For six example webs nominal strength moves from -7% to +45%. Slender webs gain, webs near the old middle range lose.
- Pull-out: a thickness term and a 2.80 factor. ASD strength moves from -8% at 0.028 in to +16% at 0.102 in.
- Screw shear in tilting and bearing: 2.80 in place of 3.00, 7% more in ASD.
- Built-up columns are generalized. Bimoment interaction (H4) changes.

**S100-24, S240-26, S400-26.** Published with the 2027 IBC in mind. S240-26 refers to S100-24, so they come as a set. Main items: track flange performance, more tabulated shear walls, serviceability clauses, drift by design thickness (nearly the same value), and strap connection Ry. Record them, build none until a jurisdiction adopts them.

## How it is built

1. One rule set per edition, chosen in a model by the Code of Record. `cfs-edition.ts` reads it. A calculation run by itself takes `edition`, 2015 where left out.
2. S240 and S400 of different years are refused together, by name. That stops seismic panels only: nothing else uses S400, so the framing is still checked to its S240.
3. The finish is a stated input with a source, or a stated "none". Leaving it out is refused, not filled in.
4. 2015 results are unchanged, but for [two studs in track](#the-2015-correction-for-two-studs-in-track). **Checked:** 1,109 saved results before and after, with no change to a number, status, clause or fingerprint. Sheathed walls gained one line under what they still need.
5. Each changed clause has a case worked by hand. No published 2020 example was found, so this evidence is weaker than for S100: it shows the rule is built as read, not that it is read right.

Errata: the two for S240-15 and one for S3-22 were obtained. Errata for S240-20 and S400-20 were not found, which does not prove there are none.
