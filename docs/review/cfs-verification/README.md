# Cold-formed steel: calculations worked out apart from the program

This compares the steel engine (`packages/bim-pack-structural/src/cfs`) with
work that shares no code with it. It is a coding agent's arithmetic and an
automated test. It is not an engineer's approval of these calculations.

- `independent.py` works out section properties, a finite strip buckling
  analysis and a sheathed wall's movement. It never reads the program.
- `results.json` is what it printed (Python 3, numpy, scipy 1.18).
- `buckling_study.py` takes the buckling differences apart: mesh, corner shape,
  length, and how far the section changes shape. `buckling-study.json` is what
  it printed.
- `short_columns.py` finds where a closely braced column reads high, over 225
  sections. `short-columns.json` is what it printed.
- `outside_programs.py` and `AisiS100Check.cs` run the same cases in three
  programs by other people. `outside-programs.json` is what they gave.
- `buckling_catalog.py` works out local buckling of 225 standard sections for the
  Direct Strength Method, plain and beside the usual web hole. It writes
  `buckling-catalog.json` and, from it, the table the program reads.
  `catalog_pycufsm.py` runs the same sections in pyCUFSM.
- `direct_strength.py` works out Direct Strength Method strengths and the
  properties of members with holes. `DirectStrengthCheck.cs` runs its curves in
  AISIS100.cs.
- `connections.py` works out braces, bearings, stiffeners and strap joints from the
  standard's equations, in plain Python. It writes `connections.json`.
- `packages/bim-pack-structural/__tests__/cfs-verification.test.ts`,
  `cfs-direct-strength.test.ts`, `cfs-connection-checks.test.ts` and `cfs-outside-programs.test.ts` hold the program to those results and to the
  printed examples below. They read the saved files, so running the tests needs
  no Python, .NET or other program.

To run it again, from this folder: `python3 independent.py > results.json`,
then `npx jest packages/bim-pack-structural/__tests__/cfs-verification`. The
other scripts say at the top how to run them and which versions were used.

[PERFORMANCE.md](PERFORMANCE.md) records how long framing takes at 1,000 to
25,000 members, before and after results were kept between reads.

Beside it:

- [BUILDING-FRAMING.md](BUILDING-FRAMING.md): how gravity loads are carried down through a steel building, and how
  its framing is chosen together.
- [FRAMING-OPTIONS.md](FRAMING-OPTIONS.md): how lighter framing is looked for, and what of that
  was checked.
- [CAPABILITIES.md](CAPABILITIES.md): every member and connection check, with its clause,
  factors, limits and tests, and what is missing.
- [matrix.csv](matrix.csv): every comparison, one row each, with the reference,
  both numbers, the tolerance and what it leaves out. `matrix.mts` writes it.
- [EDITIONS.md](EDITIONS.md): what S240-20, S400-20 and later editions change, clause
  by clause, and what the program does with each.
- [SWAY.md](SWAY.md): what a wall says of the building's lean (B2), and what the
  program does with it.
- [S400-20-WALLS.md](S400-20-WALLS.md): which force each part of an S400-20 wall
  has to hold, and how its rule is applied to each kind of wall.
- [EXTERNAL-PROGRAMS.md](EXTERNAL-PROGRAMS.md): the outside projects looked at,
  their licenses and what each was used for.

## Editions and sources

The program follows AISI S100-16 (reaffirmed 2020) with S2-20, S240-15 or -20,
S400-15 or -20, and S230-19. The published numbers come from:

| Source | Used for | Read |
| --- | --- | --- |
| AISI Cold-Formed Steel Design Manual, 2002: Examples I-8, II-6, III-1 | effective section, column, beam-column, punched web | open copy, Missouri S&T Scholars' Mine |
| AISI Direct Strength Method Design Guide, 2006: Figures 4 and 5, and the worked example | elastic buckling of 9CS2.5x059, and its strengths and stiffness by that method | the same |
| CFS-NEES Building Structural Design Narrative RR01b, 2012: Appendix 3, sheet 3 | movement of OSB walls | Johns Hopkins University |
| CUFSM's stored curves for 9CS2.5x059 (github.com/thinwalled/cufsm-git, MIT) | the finite strip analysis, at 99 lengths in each action | commit 8f105f4 |
| sectionproperties 3.10.2 and Pynite 3.4.0 (MIT) | section properties; beams and frames | PyPI |
| AISIS100.cs (github.com/runtosolve/AISIS100.cs, MIT) | S100's equations for buckling, web crippling and screw shear | commit dd6d888 |
| SFIA and SSMA product tables | properties, moment, shear, web crippling (in `cfs-strength.test.ts`) | makers' trade tables |

The 2002 examples follow the 2001 specification. Only results whose rule is
the same in S100-16 are compared. The 2001 edition had no distortional check,
so that check is left out of the comparison and tested on its own.

## Results

Units are inches, kips and ksi unless said.

| Case | Independent | Program | Difference | Tolerance in the test |
| --- | --- | --- | --- | --- |
| 9CS2.5x059: A, Ix, Iy, m, Cw | 0.881, 10.3, 0.698, 1.048, 11.9 | the same | within print | printed digits |
| Effective section modulus at 55 ksi | 1.89 | 1.889 | 0.0% | 2 decimals |
| Effective area at 37.25 ksi | 0.515 | 0.5146 | -0.1% | 3 decimals |
| Column, 240 in, Pn | 19.2 | 19.17 | -0.2% | 1 decimal |
| Bending with local buckling only, Mn | 104 | 103.9 | -0.1% | 1 decimal |
| Compression with bending, sum | 0.861 (0.867 printed, see finding 3) | 0.861 | 0.0% | 2 decimals |
| 400S162-68 punched: neutral axis, I, S | 2.03, 1.32, 0.648 | 2.029, 1.315, 0.648 | -0.4% at most | 2 decimals |
| 400S162-68 shear, solid and beside a hole | 7.79, 2.17 | 7.793, 2.169 | 0.0% | 2 decimals |
| 550S162-33 punched, effective area at 21.91 ksi | 0.194 | 0.1941 | 0.0% | 3 decimals |
| Six sections: A, Ix, Iy, J, shear centre, Cw | numerical | closed form | under 0.001% | 0.001% |
| Six sections: whole-member buckling, 10 to 16 ft | finite strip | closed form | 0 to +6.5% in compression, +1 to +4.1% in bending | +7%, +4.5% |
| Six sections: whole-member buckling, 4 to 8 ft | finite strip | closed form | see finding 2 | see finding 2 |
| Six sections: distortional buckling in bending | finite strip | closed form | -4 to -13% | +1%, -15% |
| Six sections: distortional buckling in compression | finite strip | closed form | +2 to +19% | see finding 1 |
| Six sections: A, Ix, Iy, centroid | sectionproperties | closed form | 0.2% at most | 0.4% |
| Six sections: J | sectionproperties | closed form | +0.3 to +0.5% | 2% |
| Six sections: Cw and shear centre, square corners against the true shape | sectionproperties | closed form | Cw +4.5 to +8.0%, xo +0.2 to +1.3% | +9%, 1.5% |
| Six sections: Fcre in compression and bending, 5 to 16 ft | AISIS100.cs | closed form | 0.0% | 0.001% |
| Six sections: web crippling, two bearings, seven cases, two back to back among them | AISIS100.cs | Table G5-1, G5-2 | 0.0% | 1e-9 |
| Screw shear by tilting and bearing, 18 cases | AISIS100.cs | J4.3.1 | 0.0% | 1e-9 |
| Three continuous beams and a pinned frame | Pynite | stiffness method | 0.0% | 1e-6 |
| Wall, 9 ft x 8 ft, 400 lb/ft, OSB: movement, in | 0.2388 | 0.2388 | 0.0% | 4 decimals |

The finite strip program was tested first. For 9CS2.5x059 it gives local and
distortional buckling at 0.124 and 0.27 of yield in compression, and 0.673 and
0.855 in bending. AISI's guide prints 0.12, 0.27, 0.67 and 0.85. Against
CUFSM's own stored curves it is within 0.01% at all 99 lengths in compression
and all 99 in bending. The wall
movement script gives the NEES narrative's printed totals for six walls to
within 0.001 in.

## Findings

1. **Distortional buckling of some columns.** S100's closed form (Appendix 2,
   2.3.1.3) gives up to 19% more buckling stress than the finite strip for
   deep, narrow sections (9CS2.5x059, 800S162-54, 600S162-54, 1000S200-97),
   where the web's local waves run into the distortional mode. Where the mode is
   distinct (362S162-43, 600S250-68) they agree within 5%. In a column held
   against all other buckling, the difference is worth at most 10% of nominal
   strength. The standard permits the closed form, so the program keeps it.
   An engineer near the limit on such a column can run a finite strip analysis.
2. **Whole-member buckling runs high, most of all in short lengths.** An
   earlier version of this page put most of this down to square corners. That
   was wrong for four of the six sections in compression. There are two causes:

   - **The section changes shape.** S100's closed forms move the section whole.
     The finite strip lets it bend as well, which matters more the shorter the
     length and the deeper and narrower the section. Where weak-axis buckling
     governs (9CS2.5x059, 600S162-54, 800S162-54, 1000S200-97) this is the
     whole difference in compression. Cw isn't in that equation.
   - **Square corners.** The program takes square corners for Cw and the shear
     centre, as the published tables do. The true shape has 4 to 8% less Cw.
     This is most of the difference in compression where twisting governs at
     8 ft and over (362S162-43, 600S250-68), and 1 to 4 points of it in bending.

   Closed form over finite strip, elastic buckling stress, braced at the length
   shown in every direction:

   | Compression | 4 ft | 5 ft | 6 ft | 8 ft | 10 ft | 12 ft |
   | --- | --- | --- | --- | --- | --- | --- |
   | 9CS2.5x059 | +366% | +145% | +62% | +16.5% | +6.5% | +3.2% |
   | 362S162-43 | +5.1% | +4.3% | +3.9% | +3.3% | +2.9% | +2.5% |
   | 600S162-54 | +23.0% | +9.0% | +4.4% | +1.5% | +0.7% | +0.4% |
   | 600S250-68 | +20.6% | +6.9% | +5.6% | +4.6% | +4.1% | +3.7% |
   | 800S162-54 | +64.4% | +24.2% | +11.3% | +3.6% | +1.6% | +0.8% |
   | 1000S200-97 | +65.2% | +25.2% | +12.0% | +3.9% | +1.7% | +0.9% |

   In bending the difference at 5 ft is +4 to +12%, and at 8 ft +2 to +5%.

   Nominal strength moves less, because yielding, local and distortional
   buckling also limit it. This table takes the strip's lowest stress as Fcre.
   That is a reading made here, not a rule in S100: part of that lowest mode is
   distortional, which S100 limits on its own. So these are upper estimates:

   | Compression | 4 ft | 5 ft | 6 ft | 8 ft | 10 ft |
   | --- | --- | --- | --- | --- | --- |
   | 9CS2.5x059 | +81% | +44% | +29% | +13.5% | +5.3% |
   | 362S162-43 | +1.8% | +2.3% | +3.0% | +3.3% | +2.9% |
   | 600S162-54 | +10.1% | +6.0% | +3.6% | +1.3% | +0.6% |
   | 600S250-68 | +3.8% | +2.0% | +2.1% | +3.9% | +3.5% |
   | 800S162-54 | +34% | +18.4% | +8.8% | +2.8% | +1.2% |
   | 1000S200-97 | +23% | +13.1% | +9.0% | +3.1% | +1.4% |

   In bending it is at most 4.3% at any length here. S100 permits the closed
   forms, so the program keeps them. The length is the one between braces, so
   4 and 5 ft are ordinary for a bridged stud, not a rare case. For a deep,
   narrow section braced that closely and near its limit in compression, compare
   with a finite strip analysis.

   The program now says so on the check. `short_columns.py` takes 225 standard
   sections (2-1/2 to 12 in deep, 33 to 97 mil), braced equally every way at 3 to
   10 ft. At 33 and 50 ksi that is 2,112 columns the program checks, and 392 read
   more than 10% high by the same upper estimate. The caution is on a column
   braced within 12 web depths whose web is over 55 thicknesses deep:

   - It is on all 392. The most any column without it reads high is 7.8%.
   - It is on 884, so for more than half of them the difference is under 10%.
   - The limits were fitted to these sections. They are not from a standard, and
     other shapes were not tried. Studs braced by sheathing, two studs acting as
     one, and members held all along don't get it, because they were not compared.
   - It changes no strength, ratio, status or acceptance.

   Splitting the strip's lowest mode into global and distortional parts was
   tried with pyCUFSM 0.2.0's constrained modes. Its results did not agree with
   beam theory for a plain long column, so none are used and the split is open.

3. **Growth of the moment, 2001 against 2016.** The example prints 0.867. It
   grows the moment with the safety factor, 1.80. S100-16 C1.2.1.1 uses 1.6 for
   ASD, which gives 0.861 by hand and in the program.

4. **Where AISIS100.cs isn't a reference.** Its shear and pull-out equations are
   those of S100-16 with Supplement 3 (2022), which the program does not follow.
   Its pull-over uses 0.90 for every sheet. Supplement 3 gives 0.90 only for
   thin low-ductility steel and keeps 1.5 for the rest, as Supplement 2 does.
   The program's 1.5 matches the standard's text. These three are left out.

Findings 1 to 3 are not departures from the standard. The first two are kept as
decisions CFS-V1 and CFS-V2. **CFS-V1 is open again:** at 4 to 6 ft between
braces the difference passes the 10% it was to be looked at again for. The
equations have not changed, and the caution doesn't settle it.
[The ledger](../../structural-decisions/steel-verification.md) has both.

## The Direct Strength Method

S100 B4 lets local buckling be worked out by effective widths or by the Direct
Strength Method. A member uses the second when its input has `directStrength`.
Without it nothing changes: 1,109 saved results were the same before and after.
The method replaces E3.1 and F3.1 with E3.2 and F3.2, and the deflection's
effective section with L2. Buckling of the whole member and distortional
buckling (E2, E4, F2, F4) are shared by the two.

**Where the buckling stress comes from.** From a table of 225 lipped C-sections
(2-1/2 to 12 in deep, 33 to 97 mil, the trade's usual lip and bends), or from an
analysis the engineer states with its program, date and source. Either is used only for
the section and the hole it names. Without one the check stays open. The program
runs no solver. The table's value is the first low point of the finite strip
curve. In 21 sections in compression and 20 in bending that point is at a longer
wave than the plates' own, so it has some distortional buckling in it and reads low.
Distortional buckling is still S100's closed form, so finding 1 applies here too.

| Compared | With | Largest difference |
| --- | --- | --- |
| 9CS2.5x059: column 19.4, 19.6 and 15.2 kip, beam 94 and 93 kip-in, 0.96 of inertia | the 2006 design guide | within print |
| Local and distortional curves, 51 points on both sides of each limit | AISIS100.cs | 1e-9. Its F4 curve runs past the yield moment, where S100 stops |
| Table: 900 stresses, plain and beside a hole | pyCUFSM (commit 7e5a25ae) | 0.19% |
| Ten sections, four lengths, two steels, with and without holes: Fcre, Pnl, Mnl | `direct_strength.py` | under 0.2% |

The owner's limit for these differences is 0.2%.

**Beside the Effective Width Method**, nominal strength over the 225 sections, 33
and 50 ksi, braced at 2 to 13 ft:

| | Least | Middle | Most |
| --- | --- | --- | --- |
| Compression, plain | -23% | 0% | +19% |
| Bending, plain | -15% | 0% | +23% |
| Compression, with punchouts | -14% | **+15%** | **+41%** |
| Bending, with punchouts | -27% | 0% | +22% |

The two are different approximations, and S100 permits both. For punched columns the
direct method usually gives more. It takes a hole out of the strength only through
buckling and a cap at yielding of the net section, where effective widths leave
the hole out of the section all along. That increase was checked against the
standard's text and a second program by the same agent. It was not checked against tests or
a published example. Compare a punched stud near its limit with both.

**What it covers.** Lipped C-sections in compression and strong-axis bending, their
combination, and deflection, within Table B4.1-1: h/t to 500 in compression and 300 in
bending, b/t to 160, d/t to 60, R/t to 20, lip to 0.7 of the flange, Fy 25 to 80 ksi.
Shear and web crippling still stop at h/t of 200. S100 E2.5 asks for the holes in
buckling of the whole member when this method is used, so averaged properties are used there.

**What stays with effective widths, or is left out:** tracks, two studs acting
as one, headers as assembled, chords of braced walls, weak-axis bending, a stud's end
bearing in compression, a joist's stiffness for vibration, and twist with an axial load (refused). Cold work of forming and inelastic reserve are
not counted. Each check names its clause, so a result with both methods in it says so.

**Closely braced columns (finding 2)** read high by this method too, because the
closed form for the whole member is shared. Of the same 2,112 columns 357 read more
than 10% high, against 392. The method also takes 588 with thinner webs and flanges.
Eight of those, with flanges over 60 thicknesses wide, got no caution at first. The
caution now reaches 20 flange widths for such sections. The most any column without
it reads high is 7.4%.

## Sections of other shapes

`struct.cfs_section` works out gross properties of a C, Z, hat, angle, strip, tube, pair
or any path bent from one sheet. [`section_shapes.py`](section_shapes.py) puts ten shapes
in two outside programs and keeps the answers in `section-shapes.json`.

| Compared | With | Largest difference |
| --- | --- | --- |
| Nine open shapes: A, Ix, Iy, Ixy, shear center, J, Cw | CUTWP, as CUFSM carries it, run unchanged in GNU Octave | 0.07% |
| Ten shapes, the tube among them: A, Ix, Iy, Ixy | sectionproperties, the steel itself | 0.13% |
| The same: shear center | sectionproperties | 0.002 in |
| The same: J | sectionproperties | 1.04% |
| The same: Cw | sectionproperties | 1.5% (0.06% for the C and the Zs) |
| Channel, Z, equal angle, strip, square tube | closed forms worked in the test | under 1e-9 |

A line has no thickness and a solid has, so J and Cw differ most for the stockiest shapes:
the small hats and lipped angle. A plain angle's Cw is nothing but its thickness warping,
0.0003 in^6, and the program gives nearly zero.

pyCUFSM 0.2.0 carries its own copy of CUTWP. Its Cw is always 0 and its Ixy is wrong
for sloped pieces, so it was not used.

## Two studs back to back

`struct.cfs_built_up_column` had a sign wrong until version 1.2.0
([CFS-SEC-05](../../structural-decisions/steel-verification.md#sections-and-products)).
Each stud warps about the line where the webs touch. A C-section's shear center is behind
its web by m, measured from mid-thickness, so that line is m *less* half a thickness away.
The program added the half.

[`built_up_pairs.py`](built_up_pairs.py) works out nine pairs, 3-1/2 to 12 in deep and 33 to
97 mil, without reading the program. `built-up-pairs.json` keeps the answers.

| Question | Compared with | Result |
| --- | --- | --- |
| The pair's Cw, round bends | CUTWP and sectionproperties | the two agree within 0.07%, and `struct.cfs_section` within 0.1% of CUTWP |
| The stress at which the pair twists, 96 to 192 in | finite strips, with the line of contact held still | with the half off, 0.1% low to 2.6% high; with it added, 4 to 19% high |
| Strength in compression, and Fn in bending, by ASD and LRFD, braced five ways | S100 E2, E3.1 and F2.1 written apart, by the same agent | within 0.2% |

The column check still takes square corners for Cw (CFS-SEC-02, deferred), so its Cw is 2 to
9% over the steel's own.

What moved, over 29 trade studs, 8 to 16 ft high, at 33 and 50 ksi, fastened to act as one:

| | Twist braced no farther apart than the weak axis | Twist braced farther apart |
| --- | --- | --- |
| Compression | none of 5,200 | 1,932 of 3,000, by 4.3% in the middle case and 9.9% at most |
| Strong-axis bending | 1,298 of 2,600, by 2.0% and 7.0% | 730 of 1,500, by 1.4% and 6.0% |
| Compression with bending, the ratio | up by 2.7% at most | up by 10.2% at most |

Nothing rose. ASD and LRFD moved alike. No pair changed between acting as one and as two.
None of the 8,200 counted as two studs moved.

### What to check again

**No design saved in a model holds this result.** Walls, floors, roofs and strap walls don't
use the calculation, so none of their acceptances is affected or goes stale. It is run by a
person, a script or an agent, and the answer lives wherever they put it: a calculation
package, a note, a typed table, or the reason given for accepting an open item.

Run a column again at version 1.2.0 when it was worked out before, the result said the pair
acts together, and either is true:

- its twist bracing is farther apart than its weak-axis bracing, or
- it also carried load across the wall.

In the range above no ratio grew by more than 11%, so none that read 0.90 or less went over
its limit. That is a way to choose what to run first, not a reason to skip the rest.

## Read against the standards' own text

On 2026-12-29 the code was read beside AISI's published copies of S100-16 with
S2-20, S240-15 and S400-15 with S1-16 (buildusingsteel.org). They are AISI's,
and no part of them is copied here. A reading finds a wrong coefficient. It is
not a calculation, and it doesn't show that a clause was the right one to use.

| Clauses | What they cover | Reading |
| --- | --- | --- |
| S100 App. 2 2.3.1.3, 2.3.3.3 | distortional buckling | agree |
| S100 E2, F2 | whole-member buckling | agree |
| S100 E3.2, F3.2, L2, E2.5, Table B4.1-1 (DSM column), App. 2 2.3.2, 2.3.4 | Direct Strength Method, and holes in buckling of the whole member | agree |
| S100 G2.1, G6 | web shear, web crippling beside a hole | agree |
| S100 H3(a), H3(b) | bending with web crippling, one web and two | agree |
| S100 I1.2 | columns of two sections | agree |
| S100 J4.3.1, J4.4.1, J4.4.2, J4.5 | screws | agree |
| S240-15 B3.2.5.1 | stud ends in track, beside openings too | coefficients and stud ranges agree. The factors do since two studs were given 1.90 under S240-15 too (CFS-P2-21). (c), for jambs back to back, was left out until CFS-P2-26. The rule's limits on the track's yield and the screw size are not asked for, nor its flange (1-1/4 to 2-3/8 in) except for those jambs |
| S240-15 B3.2.5.2 | slip track | agree. The stud's least distance from the track's end is not checked |
| S400-15 E1.3, E2.3, E6.3 | seismic factors and expected strength | agree |
| S400-15 E3.4.1 | strap walls: grade, net section, height limit | agree |

S240-20 and S400-20 were then read beside the 2015 ones, for every clause the program
checks. [EDITIONS.md](EDITIONS.md) says which changed. The other clauses are the same.

Not read this way: S230-19, S240-15's L-headers, S400's strength
tables (the program has none: they are typed in), and S100 clauses not listed.

## Checked elsewhere, by hand arithmetic in the tests

The same agent wrote these and the code, so they are weaker evidence.

- Screws, pull-out, pull-over, strap walls, Type II walls: `cfs-strength`,
  `cfs-systems`, `cfs-connector`.
- Twist with other loads: 928 cases against a separate solution of the
  governing equations, in `cfs-twist-combined`.
- Continuous spans, girders, tied rafters: statics written apart from the
  program, in `cfs-beam-solver`, `cfs-deck-loads`, `cfs-roof-ties`.

## Not verified against anything independent

- The tolerances for a maker's printed properties, which are this program's own judgment.
  No real table was compared: none can be kept here.
- Slip track, and stud ends beside openings (read against the standard only).
- The Direct Strength Method for members with holes (compared with the standard's
  text and a program by the same agent only).
- Pull-out, pull-over and web shear at S2-20 (compared with the standard's text
  only; shear also with the printed example above).
- Built-up columns with their interconnection (read against the standard only),
  and flange or web holes in distortional buckling.
- The strengths of S400 systems. The engineer types the tabulated strength, and
  the program compares it with nothing.
- The S230 limits, whose table spans are typed in as well.
- The worked examples in the current manual (AISI D100-17), which was not
  available. S100's clauses above were read from the standard itself.

## For an engineer who looks at this

Start with finding 1, then the list above. Record your name, the date, what you
looked at and what you left out in issue 144. Until then, treat every steel result as
provisional.
