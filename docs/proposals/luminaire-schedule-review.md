# Compare luminaire selections against a declared schedule revision

Draft for discussion. The examples below are proposed tests and have not been run.

A shortened symbol can represent a full-length product. A schedule comparison should identify the selected product and the basis of comparison before flagging a discrepancy.

## Proposed behavior

Start from a named schedule revision. Match device category, mark and variant to a unique row, retaining the source row and any approved substitution. Report expected and selected values, original units, comparison basis, affected instance IDs and reason. Keep missing or ambiguous evidence visible. Never replace a selection automatically.

Use a common comparison for the script report and schedule. Preserve the separation of emergency role and supply established by #989. Compare driver requirements independently.

## Proposed acceptance tests

| Synthetic setup | Expected result |
| --- | --- |
| A switch and luminaire share a mark. The luminaire also has an emergency variant. | Match within category and variant. Two eligible rows for the same variant remain ambiguous. |
| A 96 in product uses a 4 ft symbol. A second product is physically 48 in. | Match the first to 8 ft. Flag the second against a single 96 in product requirement. Missing product length stays unknown. |
| Two 4 ft modules form a declared 8 ft assembly. | Compare at assembly level only when the schedule and selection identify that assembly. Adjacent symbols alone cannot be combined. |
| Delivered output is 2,900 or 3,000 lm against an explicit 3,000 lm minimum. | Flag only 2,900 lm. Source lumens, an unset output option or a nominal value without an acceptance rule need review. |
| A fixture on an inverter has no driver record. A second has an explicit incompatible driver. | Keep the first driver unknown and flag the second. Compare emergency output separately from normal output. |
| A substitution applies only to the earlier schedule revision. Three instances share one type. | Reevaluate approval on revision change. Show one type and three distinct instances, even if multiple fields differ. |

Reopen the same selection and compare both reports. Confirm that review leaves selections, exceptions and schedule rows unchanged.
