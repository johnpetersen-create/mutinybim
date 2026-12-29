# Compare a budget with its detailed estimate

Run the synthetic worked example with `npm run example -- budget-reconciliation`. It prints the reconciled report and saves no model. An assistant can load it with `bim_script_reference({ example: "budget-reconciliation" })` and run it with the existing script tool. There are no edits to apply.

In the Showcase project (`npm run demo`), open General sheet **G-901, Budget and estimate review**. It shows standings and exact source rows derived by the same comparison, without publishing any amounts on the sheet. Use the script example for a full synthetic report.

Prepare structured records for the two reports. Keep the approved original and the detailed export intact. Each structured record defines its own `id`, `revision`, `kind`, a common `scope`, and `lines`. Use `approved_budget` for the budget and `detail_estimate` for the estimate. The two scopes must explicitly agree on `projectId`, `scopeId`, `basis` and `currency`. Use the same amount basis, for example direct costs before tax and before contingency. The role of each report is separate from that common basis.

For each additive line, supply a stable `category` and `line` key, a precise original `sourceLine` such as `Budget!B12:F12`, and an amount in whole currency minor units. One approved budget line can match many detailed object rows. Include their exact source rows and any available native `objectIds`. Don't pass spreadsheet subtotals as leaves or match two scopes by similar labels. This workflow does not parse a spreadsheet, verify that a named object still has the same geometry, or fetch prices from a model.

## Check the supplied estimate's own arithmetic first

Before you pin a report from someone else, run `cost.checkReport(report, { roundingTolerance, subtotals })`. Try `npm run example -- estimate-arithmetic`, and open General sheet **G-906, Estimate arithmetic check** in the Showcase. A line may carry an optional `quantity`, `unit` (a bim-units code such as `m3`, `ft` or `ea`) and `unitRate` in the report's currency, and `deduction: true` when it is meant to be negative. A report without them pins with the same digest as before. The check reports, each finding citing its `sourceLine`:

- `amount_mismatch`: quantity times unit rate differs from the amount by more than the tolerance. Checked only when the line has all three.
- `unit_missing`: a quantity with no unit, or a unit bim-units does not know.
- `negative_not_deduction`: a negative amount or quantity on a line not marked as a deduction.
- `possible_subtotal`: a warning. The line equals the sum of two or more other lines in its category, which it names. This can happen by chance.
- `subtotal_mismatch`: a printed subtotal you pass in `subtotals` (a category's, or the whole report's when `category` is left out) differs from the sum of its lines. Keep printed subtotals out of `lines`; a source row used as both is refused.

It never changes, approves or fixes the report. `cost.reconcile` compares the amounts as given; to see the same check beside its standings, pass `checkReport: true`, or `checkReport: { budgetSubtotals, estimateSubtotals }` with each report's printed subtotals. The result then carries `reportChecks: { status, budget, estimate }`, each checked with the reconciliation's tolerance against the pinned copy. The standings are the same either way. Try `npm run example -- reconcile-check-report`; G-906 shows it under the findings.

A contractor's change order quote is checked the same way against your own pricing of the change order's shared quantity lines. Price them with `cost.priceDelta`, then turn the result into a pinned report with `cost.fromPricedDelta(priced, { id, revision, kind, scope, lineMap })`. Each row keeps its quantity in the rate's unit, the unit and the unit rate, and a credit is marked `deduction: true`. Lines your book has no amount for are left out of the report and named in `notPriced` with the reason, so the reconciliation shows them as missing, never as zero. `lineMap` keys a priced line's label to the quote's `{ category, line }`. Reconcile it with the quote, `checkReport` on: the quote's own arithmetic shows beside each line's standing. Try `npm run example -- change-order-quote-check`; G-906 shows it last.

Retain the digest of each structured source when you make the copy. `cost.reportDigest(report)` returns SHA-256 over the canonical structured content. It does not prove a PDF or spreadsheet was approved, and doesn't authenticate a signer. The caller must be allowed to read both sources and supply the approved copy. When comparing later, give `cost.reconcile` the structured inputs and their separately retained digests. A different amount, source reference, or revision does not match the pin.

Choose an explicit `roundingTolerance` in the same currency. For USD, `minor: 1` is one cent. Use zero if even one cent should be treated as a disagreement. A nonzero difference inside this threshold is `within_rounding`, which does not establish that rounding caused it. `material_difference` means the estimate minus budget exceeds the tolerance in either direction. A missing side has no delta, even when the amount on the other side is zero.

Categories and the overall row show available amounts. If any constituent line is missing, their net status is `incomplete` and no delta is reported. Even when the net matches, check `materialLines` for offsetting line disagreements. No currency is converted. Reconciliation does not store money in the model, update a price book, approve either report, or send a report anywhere by itself. Use the script only with inputs and on a host you are authorized to review.

The script tool limits how much a run may print. For larger inputs, report the overall rollup and one category's source rows at a time instead of printing the entire result with `ctx.report`.
