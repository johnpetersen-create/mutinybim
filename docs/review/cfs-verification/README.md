# Cold-formed steel: calculations worked out apart from the program

This compares the steel engine (`packages/bim-pack-structural/src/cfs`) with
work that shares no code with it. It is a coding agent's arithmetic and an
automated test. It is not an engineer's approval of these calculations.

- `independent.py` works out section properties, a finite strip buckling
  analysis and a sheathed wall's movement. It never reads the program.
- `results.json` is what it printed (Python 3, numpy, scipy 1.18).
- `packages/bim-pack-structural/__tests__/cfs-verification.test.ts` holds the
  program to those results and to the printed examples below.

To run it again, from this folder: `python3 independent.py > results.json`,
then `npx jest packages/bim-pack-structural/__tests__/cfs-verification`.

## Editions and sources

The program follows AISI S100-16 (reaffirmed 2020) with S2-20, S240-15,
S400-15 and S230-19. The published numbers come from:

| Source | Used for | Read |
| --- | --- | --- |
| AISI Cold-Formed Steel Design Manual, 2002: Examples I-8, II-6, III-1 | effective section, column, beam-column, punched web | open copy, Missouri S&T Scholars' Mine |
| AISI Direct Strength Method Design Guide, 2006: Figures 4 and 5 | elastic buckling of 9CS2.5x059 | the same |
| CFS-NEES Building Structural Design Narrative RR01b, 2012: Appendix 3, sheet 3 | movement of OSB walls | Johns Hopkins University |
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
| Six sections: distortional buckling in bending | finite strip | closed form | -4 to -13% | +1%, -15% |
| Six sections: distortional buckling in compression | finite strip | closed form | +2 to +19% | see finding 1 |
| Wall, 9 ft x 8 ft, 400 lb/ft, OSB: movement, in | 0.2388 | 0.2388 | 0.0% | 4 decimals |

The finite strip program was tested first. For 9CS2.5x059 it gives local and
distortional buckling at 0.124 and 0.27 of yield in compression, and 0.673 and
0.855 in bending. AISI's guide prints 0.12, 0.27, 0.67 and 0.85. The wall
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
2. **Warping constant with square corners.** The program takes square corners
   for Cw and the shear centre, as the published tables do. True rounded corners
   give 4 to 8% less Cw, which is most of the difference in whole-member
   buckling above. It errs on the high side, by up to 6.5% in elastic
   buckling stress at 10 ft and less for longer members. Under 10 ft the
   section also changes shape as it buckles, and the closed forms run higher:
   62% for 9CS2.5x059 at 6 ft, where the strip's lowest mode is distortional.
   The program checks that mode apart.

3. **Growth of the moment, 2001 against 2016.** The example prints 0.867. It
   grows the moment with the safety factor, 1.80. S100-16 C1.2.1.1 uses 1.6 for
   ASD, which gives 0.861 by hand and in the program.

No finding is a departure from the standard. The first two are kept as decisions
CFS-V1 and CFS-V2 in the pull request's ledger.

## Checked elsewhere, by hand arithmetic in the tests

The same agent wrote these and the code, so they are weaker evidence.

- Screws, pull-out, pull-over, strap walls, Type II walls: `cfs-strength`,
  `cfs-systems`, `cfs-connector`.
- Twist with other loads: 928 cases against a separate solution of the
  governing equations, in `cfs-twist-combined`.
- Continuous spans, girders, tied rafters: statics written apart from the
  program, in `cfs-beam-solver`, `cfs-deck-loads`, `cfs-roof-ties`.

## Not verified against anything independent

- Web crippling of built-up sections, slip track, and stud ends beside openings.
- Built-up columns with their interconnection, and flange or web holes in
  distortional buckling.
- The strengths of S400 systems. The engineer types the tabulated strength, and
  the program compares it with nothing.
- The S230 limits, whose table spans are typed in as well.
- S100's clauses against a licensed copy of the current manual (AISI D100-17).
  It was not available.

## For an engineer who looks at this

Start with finding 1, then the list above. Record your name, the date, what you
looked at and what you left out in issue 144. Until then, treat every steel result as
provisional.
