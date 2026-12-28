# Box-fill calculation sources

The NEC pack uses the individual numerical inputs required by its calculations. It implements the counting procedure in the project's own code. Neither the rule text, illustrations, page layout, editorial annotations nor a reproduction of the published table is included.

## What can be checked

- The [Minnesota Department of Labor and Industry 2023 residential inspection checklist, item 046](https://www.dli.mn.gov/sites/default/files/pdf/eli_inspection_checklist2023NEC.pdf) provides an independent check for 14, 12 and 10 AWG. The test in `bim-pack-electrical/__tests__/box-fill.test.ts` exercises its 28 in³ example through the public calculator. A fifth equipment ground adds 0.5 in³ in that example.
- The original contributor identified IRC E3905.12 and an October 2022 Electrical Contractor article as secondary references. For all seven wire sizes, the numerical inputs also agree with the independently maintained [electrician-calc-mcp calculation data at 250a5146](https://github.com/andronaft/electrician-calc-mcp/blob/250a5146c83e81c47915189a6f66168da9339d65/electrician_calc_mcp/core.py#L275-L276). That comparison uses no code from the other project. Its [license statement](https://github.com/andronaft/electrician-calc-mcp/blob/250a5146c83e81c47915189a6f66168da9339d65/README.md#licence) covers its code.
- For a project, verify the edition and local amendments. The references above do not establish that any jurisdiction has adopted the 2020 or 2023 requirements without amendment.

## Basis for using individual numerical inputs

[17 USC §102(b)](https://www.copyright.gov/title17/92chap1.html#102) distinguishes a procedure or method of operation from the text that explains it. The [US Copyright Office Compendium, §707.1, pp. 8–9](https://www.copyright.gov/comp3/chap700/ch700-literary-works.pdf) distinguishes individual numbers from an original compilation. The pack needs one operand per supported gauge to perform the calculation. Gauge order follows conductor size so that the calculator can compare sizes. The source and tests use their own presentation.

This is the basis for using these individual inputs in an independently written calculation. It does not confer permission to republish NFPA or ICC material.
