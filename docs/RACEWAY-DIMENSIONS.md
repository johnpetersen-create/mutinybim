# Raceway dimensions

Run `npm run example -- duct-bank` to compare the full internal areas for 4-inch PVC and preview the bank. The [example](../packages/bim-script/examples/duct-bank.ts) reads `electrical.conduit_products` through the script kit. The read returns a nominal trade size in inches and millimetres, a metric designator, a spacing diameter in millimetres where available, and any supported internal areas in square inches. The metric designator identifies a table row. Never use it as a physical diameter.

| Routed family | Trade sizes in inches | Outside diameter basis | Internal area profiles |
| --- | --- | --- | --- |
| EMT | ½–4 | ANSI C80.3 | EMT |
| RMC | ½–6 | ANSI C80.1 | Unknown |
| IMC | ½–4 | Conservative RMC envelope for clearance only | Unknown |
| Rigid PVC | ½–6 | NEMA TC 2 Schedule 40 | Schedule 40 and Schedule 80, separately |
| FMC | ½–4 | Unknown | Unknown |
| SER and SEU cable | ¾–3 nominal routing sizes | Unknown | Inapplicable |

The [Electrical add-on](../packages/bim-pack-electrical/src/conduit/products.ts) enumerates the discrete sizes and preserves the OD basis and source on each product. Unknown diameters return `null`. An empty `internalAreas` list means no tabulated area is available. The [calculation tables](../packages/bim-calc/src/packs/nec/tables.ts) supply the 100% areas from NEC Chapter 9, Table 4. Check the adopted edition, manufacturer dimensions and allowable fill separately before permit use. These reference values require licensed review.

## Worked check on Showcase E-104

DB-1 specifies Schedule 40 PVC. Each way has a 4-inch trade size (101.6 mm nominal), a 114.3 mm standard OD and a 12.554 in² full internal area. Schedule 80 has 11.258 in² of full area at this trade size. Generic PVC routing stores no schedule selection, so the read presents both profiles. Duct-bank spacing uses the outside envelope and refuses an unknown OD. A 4.25-inch spacing fails for this 4-inch trade size.

The dimensions are available in script reports and in the E-104 note printed with the sheet. The product read does not add schedule selection or measured bore data to saved routes or IFC. It does not establish a product listing, manufactured sweep geometry, connector compatibility or pull-point approval. LFMC, LFNC and ENT require separate dimensional evidence before inclusion.
