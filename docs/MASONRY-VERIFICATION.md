# Masonry verification cases

This page is for anyone who wants to check the masonry calculations. It lists
cases worked by hand, how the application compares, and what it won't calculate.

**This is not an independent engineering check.** The same automated agent
wrote the application code and the arithmetic below. The arithmetic is a
separate program that imports nothing from the application, so it catches
slips, not a shared misreading of a provision. Nobody else has compared it with
the standards. Copies of TMS 402 and ACI 318 are not in this repository, and
the clause numbers come from published guides, drafts and worked examples.

To repeat it:

```bash
python3 docs/review/masonry-verification/cases.py
```

```bash
npx jest packages/bim-pack-structural/__tests__/masonry-verification
```

## Cases

All use 8 in units (7.625 in actual), f'm 2,000 psi and Grade 60 bars unless
stated. Every load is a sample. TMS 402 means the 2016 edition. The tolerance
is 0.1%.

| Case | Inputs | Provisions | Hand result | Governs | Boundary tested |
| --- | --- | --- | --- | --- | --- |
| M1 Slender wall, out of plane | Solid, 16 ft, No. 5 at 24 in, fr 163 psi, 1,000 plf at 1.5 in, 81 psf wall, 60 psf wind | TMS 402 9.3.5 | Mu 2,051 lb-ft, with the deflection's own moment; φMn 2,896 lb-ft | Bending, 0.71 | Passes at 83.2 psf, fails at 83.4 |
| M2 Shear wall segment | Solid, 96 in long, 10 ft high, No. 6 at the ends and two No. 5 between, No. 5 at 32 in across, 20,000 lb down | TMS 402 9.3.4, 9.3.2 | c 8.57 in, φMn 366,598 lb-ft, φVn 99,249 lb | Bending, 0.27 of what is worked here. Sliding, at 0.33, is not | Passes at 366,500 lb-ft, fails at 366,700 |
| M3 Lintel | 96 in clear, 23.625 in deep, bars 20 in down, two No. 5, 1,500 plf | TMS 402 5.2.1, 9.3.4.2, 9.1.8 | Mu 14,083 and φMn 51,546 lb-ft; Vu 6,000 and φVn 12,276 lb; bearing 115 psi | Shear, 0.49 | Passes at 3,068 plf, fails at 3,070 |
| M4 Development | No. 5, 6 and 8 at mid-thickness | TMS 402 Eq. 6-1 | 19.5, 37.1 and 79.0 in | | |
| M5 Allowable stress, bending | Solid, 10 ft, No. 5 at 16 in, 20 psf | TMS 402 8.3 | Steel 3,804 psi, masonry 117 psi | Masonry stress, 0.13 | |
| M6 Unreinforced segment | Solid, 72 in long, 8 ft, 6,000 lb down, 2,000 lb along, 8,000 lb-ft | TMS 402 8.2 | Tension 3.64 psi, combined 0.046, shear 5.46 of 64.9 psi | Shear, 0.08 | With no tension allowed: passes at 6,000 lb-ft, fails at 6,010 |
| M7 Headed bolt in tension | 5/8 in, A36, 6 in deep, mid-wall, nothing near | TMS 402 9.1.6.3.1 | Cone 84.9 in², breakout 7,594 lb, steel 7,322 lb | Steel | Passes at 7,320 lb, fails at 7,325 |
| M8 Hooked dowel | No. 5, f'c 3,000 psi, bars well apart | ACI 318-19 25.4.3 | 7.87 in | | Fails at 7.8 in |
| M9 Strip footing | 60 x 14 in, D 1,200 and L 300 plf, No. 5 at 10 in, f'c 4,000 psi, soil 2,000 psf | ACI 318-19 13.2, 22.2, 7.6.1 | Soil 475 psf, Mu 12,628 and φMn 209,196 lb-in, least steel 0.81 of what is there | Least steel, 0.81 | No. 4 at 10 in fails |
| M10 Arching geometry | 64 in opening, 8 in bearings, 52 psf wall | CMHA CMU-MAN-007 5.2 | 44 in of masonry needed over it; triangle 468 lb | | 43 in is not enough |

## Published examples

These numbers were printed by others and are repeated in the test files.

| Source | What agrees | Tolerance |
| --- | --- | --- |
| NCMA TEK 14-1B, section properties of 8 in walls | Net area, inertia and radius at six grout spacings | 0.2% on inertia |
| A published slender wall example, 20 ft, No. 5 at 32 in | Mu 22,571 and Mn 30,410 lb-in a foot, deflection 2.04 in | 1%; 2% on deflection |
| The concrete masonry lintel manual, example 1 | Mn 65,100 lb-in | 0.2% |
| Published lap lengths, No. 4 to No. 8 in an 8 in wall | 12.2, 19.5, 37.1, 51.4 and 79.0 in | To the tenth |
| A published pair of bolts 6 in apart | Projected area 90.98 in² | To the tenth |
| The Masonry Society's worked shear wall, 16 ft long | The formula only, 51.9 psi of masonry shear, on the example's own area | 0.5 psi |

## Discrepancies

- The published slender wall example differs from the application by up to 2%
  on the deflection. Rounding in the example is the likely cause; that was not
  confirmed.
- M7's steel strength differs by 0.001%: the hand case rounds the threaded
  area to 0.226 in².
- The first strip footing sample had No. 4 bars at 10 in. The application
  failed it: 0.240 in² a foot is under the 0.302 the standard asks for. The
  hand check agreed, so the sample was changed and the case kept as a failure.
- No case found an error in the application's arithmetic.

## What is not calculated, and why

| Subject | What happens | What would settle it |
| --- | --- | --- |
| Shear friction under TMS 402-13 | Not checked. The 2013 edition has no such section in the sources found | A licensed copy of the 2013 edition |
| Special walls and least steel under TMS 402-22 | Not checked where the published change list says the rule moved | A licensed copy of the 2022 edition |
| Second-order effects in the plane of a wall | Not included, and the calculation says so. The published method covers bending out of plane | A verified method with its limits |
| Arching over an opening | The geometry is reported. No load is taken off a lintel, because the thrust on the masonry beside it is not worked out | A verified thrust check, with its movement joint and support rules |
| Curved walls | Refused. The kernel stores a wall as a straight line and draws it as a straight box, so there is no arc for units to follow | An arc on the wall itself, for every trade that reads walls |
| Corners that aren't square | Refused. Units there need special shapes or cuts that the engineer or the maker has to choose | A stated corner detail with its units |
| Bond patterns other than running and stack | Not laid. A pattern counts as running bond only where head joints are offset by a quarter of the unit or more; anything less has stack bond's limits | A layout and coursing rule for each pattern |
| Built-up lintels, tied junctions and category D and up in stack bond | Refused or not checked | A verified provision for head joints that line up |
| Seismic height limits and response factors | Not checked. Only whether the kind of wall is allowed in the category | ASCE 7 for the edition on record |
| Loads that turn a strip footing | Not checked. The footing calculation takes an even load | A footing calculation with moment |

## Checking it

A reader with the standards can compare these first, in this order:

1. The moment growth in M1 and the choice between cracked and uncracked.
2. The shear cap in M2 between M/(Vd) of 0.25 and 1.0.
3. Which categories each kind of shear wall is allowed in: plain in A and B,
   ordinary and intermediate reinforced to C, special in all. This came from a
   public draft.
4. The strengths used in M7 and their factors.
