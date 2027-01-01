# Decisions: wood takeoff and purchase list

What a quantity is counted for, and how it is counted once. The code is in `packages/bim-pack-structural/src/wood-house/house-takeoff.ts`, `wood-purchase/` and `wood-panels/panels-from-model.ts`. Issue: vibhanshu-mishra/mutinybim#214.

| ID, date | Decision | Why, and what was rejected | Consequence | Status | Reopen when |
| --- | --- | --- | --- | --- | --- |
| TK-1, 2026-12-31 | A purchase list buys only for the framing it lists. A shared lumber order or panel layout is cut again for that part | Two lists that shared an order each bought all of it. Rejected: a share of the whole order by length, which is no cutting plan | Two lists can buy a few more sticks or panels than one list would, since offcuts aren't shared | Proposed | Offcuts are to be shared between lists |
| TK-2, 2026-12-31 | Framing in two listed orders, layouts or purchase lists is counted once, in the first, and the repeat is reported | It was bought twice, with an error only for orders. Rejected: refusing the list | The purchase list goes by the order written in it. The takeoff goes by ID | Proposed | - |
| TK-3, 2026-12-31 | A connector or anchor on framing that another set frames is left to that framing's list | A connector set usually covers a whole house | One on framing that no set frames is still counted | Proposed | - |
| TK-4, 2026-12-31 | A roof member's end is a seat where it has a seat length. With none it is nailed to a ridge board or another rafter, and hangs from anything else | A rafter on a ridge beam was nailed twice as a seat, and its hanger's nails came on top | Fewer rafter nails where there is a ridge beam. Nails at a ridge board stay in rows counted per end | Proposed | A ridge beam connection other than a hanger is stated in the model |
| TK-5, 2026-12-31 | A truss line is told apart by mark, supplier, span and plies | A quotation held after the truss changed span or plies | Prices stored against the old keys read as for nothing in the list, and have to be entered again | Proposed | The truss drawing's revision is wanted in the key |

## What was compared

`whole-house-model.test.ts` splits a made-up house and garage between two lists and compares the sum with one list: the same net panel area, nails, connectors and trusses, and under 1% more lumber. It counts rafter seats against the framing's own seat lengths. No supplier's takeoff was compared.

Engineering review status: none recorded.
