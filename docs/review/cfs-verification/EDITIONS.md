# AISI edition gaps, by clause

What would change if the program covered the editions it refuses today. Written
2026-12-29 for planning. No 2020 strength is built. The edition is tracked: a result
says which one it used, and a change of edition makes an acceptance stale.

**Read:** AISI's own published copies of S100-16 with S2-20 and with S3-22, S240-15 and -20, S400-15 with S1-16 and -20, and SFIA's copies of the 2026 editions. They are copyrighted, so nothing is quoted. **Not read:** the IBC itself. That IBC 2024 references S100-16 (2020) with S2-20, S240-20 and S400-20 comes from ICC's Chapter 35 page as shown in search results. For IBC 2021 it comes from secondary sources. An adopting state or city can amend either.

## Conclusion

| Standard | Program | IBC 2021, 2024 | Gap |
| --- | --- | --- | --- |
| S100 | 2016 (2020) with S2-20 | the same | **None** |
| S240 | 2015 | 2020 | Moderate. Few numbers move, several checks are added |
| S400 | 2015 | 2020 | Small in extent, **large in effect**: how the wall's expected strength is worked out |
| S230 | 2019 | 2019 | None known. S230's limits were not read |

## Strap walls: more force under S400-20

S400 makes the chords, hold-downs, anchors and collector stronger than the strap,
so the strap yields first. The two editions work out that strap force differently:

- **S400-15 E3.3.3, in the program:** the strap's yield strength times Ry.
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
same for all of them, and the strap's own connections are open.

Sheathed walls go the other way. The program takes a flat 1.8 (1.5 for gypsum
and fiberboard). S400-20 gives 1.2 to 1.8 for wood and steel sheet, and keeps 1.5.
Its rule fits only [some sheathed walls](S400-20-WALLS.md#sheathed-walls).

**So 2015 results are not a safe stand-in on a project under the 2020 editions.**
A strap wall's chords and hold-downs could be under strength. The program is
right to refuse the 2020 records.

- **For issue 147:** S400-20 can't be added by accepting its name. It needs a new
  stated input, the finish strength with its source, and its own rule. Strap
  walls should come first in that work. Issue 270 tracks it.
- **For issue 144:** strap walls were read against S400-15 only, and have no
  independent number. Nothing recorded there carries over to S400-20.

## S240-15 to S240-20

| Clause (2020) | Change | Effect | Files | Size |
| --- | --- | --- | --- | --- |
| A1.2.4 | Rule for conflicts between documents | Text on the calculation | report notes | S |
| A5, Table A5-5 | 150 track flange added | Product data | `cfs-catalog.ts` | S |
| B1.2.3, C3.4.3, C3.4.4 | No change in substance | None | - | - |
| B1.5.1.3.1 | Screw edge distance falls from 3 to 1.5 diameters | Less strict. S100 J4.2 already gives 1.5 | `cfs-member.ts` | S |
| B1.6 | Web crippling for webs with h/t from 200 to 260 | New capability; refused now | `cfs-strength.ts` `webCrippling` | S |
| B2.2.1 | Up to 15% more bending for floor joists under stated conditions | New option, off by default. Conditions must be confirmed by the user | `cfs-deck-design.ts` | M |
| B3.2.5.1 | Bearing length follows the track flange, up to 2-3/8 in, for one interior stud | More stud end strength; needs track flange width as an input | `cfs-strength.ts`, `cfs-member.ts` | S |
| B3.3 | Header rules now refer to S100-16. L-headers use local-buckling strength | None. The program has box and back-to-back headers and no L-headers | - | - |
| B1.2.4, B5.4 | Steel deck diaphragm references | Out of scope now | - | - |
| B5.2 | Effective strip method worked per unit length; blocking thickness cap removed | Not in the program (strengths are typed) | `cfs-shear-wall.ts` | - |
| B5.3.1 | Strap walls 2 or more times as tall as long need a frame analysis with fixed joints. S240-15 asks for it only past 2 | A wall of exactly 2 to 1 needs a frame under 2020 and not under 2015. The program asks past 2, which is right for 2015. Seismic walls ask past 1.9 in both editions | `cfs-strap-wall.ts` | S: "past" becomes "from" for 2020 only |
| C4.1.4, D | Overdriven screws; inspection | Notes only | - | S |

S201 was folded in, and Appendix 2 tests moved to S921.

## S400-15 with S1-16 to S400-20

| Clause (2020) | Change | Effect | Files | Size |
| --- | --- | --- | --- | --- |
| E1.3.3, E2.3.3 | Expected strength factor for wood and steel sheet: 1.1 plus finish strength over nominal, from 1.2 to 1.8 | Design force falls or stays | `cfs-shear-wall.ts:146` | M: **new input**, finish strength with its source |
| E3.3.3 | Strap walls: Ry plus finish strength over nominal, at least Ry + 0.2, at most 1.8 | **Design force rises** | `cfs-strap-wall.ts:130` | M: same new input |
| E6.3.3 | Gypsum and fiberboard stay at 1.5 | None | `cfs-shear-wall.ts` | - |
| B3, E1.4.1.2, E2.4.1.2, E3.4.2, E6.4.1.2 | One name, "capacity protected component", for what must outlast the wall. The rule for its force moved to B3 | The parts are the same. For strap ends the force is [open](S400-20-WALLS.md) | labels, `cfs-strap-wall.ts` | S |
| E1.4 | Drift under masonry or concrete goes to the building code; blocking thickness cap removed | Small | `cfs-shear-wall.ts` | S |
| F3 | Bare steel deck diaphragm | Out of scope | - | - |

## Later editions, not needed for IBC 2021 or 2024

**S100-16 with S3-22.** Tempting because new tools use it, wrong for these codes. Worked out from its text:
- Web shear is one new curve, factor 1.67 in place of 1.60. For six example webs nominal strength moves from -7% to +45%. Slender webs gain, webs near the old middle range lose.
- Pull-out: a thickness term and a 2.80 factor. ASD strength moves from -8% at 0.028 in to +16% at 0.102 in.
- Screw shear in tilting and bearing: 2.80 in place of 3.00, 7% more in ASD.
- Built-up columns are generalized. Bimoment interaction (H4) changes.

**S100-24, S240-26, S400-26.** Published with the 2027 IBC in mind. S240-26 refers to S100-24, so they come as a set. Main items: track flange performance, more tabulated shear walls, serviceability clauses, drift by design thickness (nearly the same value), and strap connection Ry. Record them, build none until a jurisdiction adopts them.

## How it could be built

1. Keep one rule set per edition. In a model, choose it from the Code of Record. **Done:** `cfs-edition.ts` reads it, and a result says which. A calculation run by itself takes `edition`, 2015 where left out.
2. Refuse a mixed set, such as S240-20 with S400-15, and name the conflict. **Done.** It stops seismic panels only: nothing else uses S400.
3. Take the finish strength as a stated input with a source, or a stated "none". **Done as an input.** Leaving it out is refused, not filled in with the least value or the 1.8 cap: neither says what is on the wall.
4. Keep every 2015 result unchanged. **Checked:** 1,109 saved results compared before and after the edition was tracked, with no change to a number, status, clause or digest.
5. Test each changed clause with a hand-worked case. The published 2020 examples were not found, so this evidence would be weaker than for S100.

Errata: the two for S240-15 and one for S3-22 were obtained. Errata for S240-20 and S400-20 were not found, which does not prove there are none.
