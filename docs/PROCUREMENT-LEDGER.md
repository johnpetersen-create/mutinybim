# Keep a procurement-only planning ledger

Some budget lines need procurement planning but have no model geometry,
such as independent workshop testing. Keep them out of design and sheet
issue scope explicitly. The ledger doesn't add a proxy element, place it on
a draw set, issue a schedule, or imply progress or payment.

Use the approved-budget and detailed-estimate pins from cost reconciliation.
Add one exact original estimate row, budget line key, vendor/source
reference, planned-event identity, schedule citation and exclusion reason
per item. No linked original is opened automatically. A line with native
object IDs cannot be treated as procurement-only. Keep raw cost and vendor
evidence in the commercial process, not in issued sheets.

Retain the first ledger independently. A later plan gives its exact
`priorReceiptId`. Dates and cited row locations can move while stable item,
budget and event identities remain. An omitted item retains its identity in
the ledger. If its budget line or event changes, create a separately reviewed
item instead of silently reusing the key. Planned or estimated time windows
are not completed milestones or payable obligations.

Run `npm run example -- procurement-only-ledger` to review a synthetic ledger without changing the model.

## Purchase quantities, phase bounds and repeated local keys

A procurement line can carry an exact sourced quantity with its purchase unit. A planned event can reference a phase with an inclusive first and last date. The result distinguishes events inside and outside that phase, windows that cross a phase boundary, and undated events. These are comparison facts, not schedule edits or completed work. The quantity is never added to measured BIM takeoff.

Review multiple retained ledgers side by side through `cost.reviewProcurementScopeSet`. A local line ID is distinct across different projects or scopes. Do not combine costs or quantities across those scopes. A revised supplier quote can change sourced purchase quantities without rewriting a native model, the approved budget, or the original receipt.
