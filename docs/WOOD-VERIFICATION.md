# Checking the wood calculations

What each wood calculation has been compared with, and what nobody has compared
yet. Read [Residential wood coverage](RESIDENTIAL-WOOD-COVERAGE.md) for what is
built. Change a row here when you change the calculation or compare it with
something new. A passing test isn't a design approval, and every result is
provisional until someone compares it for their project.

**Evidence**, strongest first:

- **Published**: values the standard's own publisher prints, or a published example.
- **Other program**: another author's program.
- **Other method**: the answer reached a different way, by the same author.
- **Hand**: arithmetic written beside the test, by the same author. It finds slips, not a misread clause.

Tests are in `packages/bim-pack-structural/__tests__` unless they say otherwise.
Each test holds its own inputs, expected values, units and tolerance.

## NDS 2018 and 2024

| What | Clause | Evidence | Where | Still to compare |
| --- | --- | --- | --- | --- |
| Beams: bending, shear, bearing, lateral stability | 3.2 to 3.4, 3.10 | Published (two examples); hand | `wood-beam`, `wood-member` | The 2024 text, clause by clause |
| Columns, and bending with axial force | 3.6, 3.7, 3.9 | Hand | `wood-beam-column`, `nds-timber-column`, `wood-design-calcs` | A published example for each case |
| Forces in trusses, ties and rafters | Statics | Other program; closed forms | `wood-verification`, `wood-sloped-member` | A supplier's own truss output |
| Yield limit equations, one fastener | 12.3 | Published (Tables 12C, 12N); other method | `wood-connection`, `wood-verification` | Wood screws and lag screws |
| Group action factor | 11.3 | Published (Table 11.3.6A); other method | Same | - |
| Withdrawal and head pull-through | 12.2 | Published values | `wood-connection` | - |
| Tear-out at a group, and net section | Appendix E | Published (its examples) | `wood-connected-member` | Groups off centre |
| Eccentric fastener groups | Statics | Hand | `wood-fastener-group` | A published example |
| Holes and notches in a member | 3.4.3, 4.4.3 | Hand | `wood-cut-section` | Nothing published covers strength beside a hole |

## SDPWS 2021, IRC 2021, ASCE 7 and ACI 318-19

| What | Clause | Evidence | Where | Still to compare |
| --- | --- | --- | --- | --- |
| Force shared between wall lines, torsion, chords | Statics | Hand | `lateral-engine`, `lateral-overhang`, `lateral-closeout` | A published house example |
| Overturning, and vertical balance through two stories | Statics | Hand; a separate free body | `lateral-equilibrium` | A published example |
| Shear walls and diaphragms: factors, limits, deflection | SDPWS 4.1 to 4.3 | Hand, on synthetic nominal values | `lateral-extensions`, `lateral-stories`, `lateral-sdpws-model` | The SDPWS commentary's worked examples |
| Wall bracing: factors, credits, limits | IRC R602.10 | Compared with the published code text on 2026-12-26; hand | `wall-bracing`, `bracing-construction`, `bracing-details` | A jurisdiction's amendments |
| Load combinations | ASCE 7-16 and 7-22, chapter 2 | Hand | `wood-member`, `gravity-continuous` | **The 7-22 combinations, with an official copy** |
| Roof wind pressure and uplift path | ASCE 7 chapters 26 to 30 | Hand | `roof-uplift-engines`, `roof-uplift-details` | An official copy |
| Sill and hold-down anchors | ACI 318-19 chapter 17 | Hand | `wood-anchorage` | **The anchor clauses, with the licensed text** |

## Known gaps in what was compared

- No licensed copy of the NDS, SDPWS, ASCE 7 or ACI 318 was opened for this page. Clause numbers come from the code and its tests.
- awc.org doesn't serve its publications to automated readers. Someone with a copy has to make the comparisons marked above.
- Open pull requests aren't in these tables. Each should add its own row when it merges.

## When to look again

Compare a row again when its method, edition, inputs or a product report changes.
If a comparison finds a difference, write a test with the right answer first,
then open an issue that links it.

Choices behind this page: [decisions](structural-decisions/wood-verification.md).
Engineering review status: none recorded.
