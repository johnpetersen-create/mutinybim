# Declared deliverables by phase and discipline

Use `documents.deliverableMatrix(ctx, template, evidence)` to inspect what a phase and discipline are expected to hand over. In Showcase, open General sheet **G-902, Campus BEP deliverable matrix**. Run `npm run example -- deliverable-matrix` or fetch `bim_script_reference({ example: "deliverable-matrix" })` to try the synthetic matrix. The example optionally creates a display sheet. The matrix itself does not edit the model, issue a file, or approve any package.

A versioned template contains rules with phase IDs, discipline IDs, and deliverable requirements. Each rule expands across its listed phases and disciplines. Use the same stable IDs across projects when a template is reused. Each requirement names its own kind, label, and required standing. Duplicate generated rows fail rather than choosing an implicit precedence rule.

| Result | Meaning |
| --- | --- |
| Missing | No exact current receipt was supplied. A native sheet may exist without having arrived as a reviewed file. |
| Waived | This precise phase, discipline, and deliverable has a documented waiver. It does not carry forward to a different phase or excuse another discipline's row. |
| Received | A current receipt identifies the artifact, revision and complete SHA-256. |
| Reviewed | A supplied review record refers to the same current artifact. A revision or digest change leaves the prior review visible as stale instead. |
| Signed | A trusted host resolves an authorized approval of this exact model, template, row and artifact. The result names the signer and approval record. |

`documents.issuedDeliverableReceipt` accepts either an existing drawing-set issue manifest (`kind: "drawing_set"`) or an issued record-set manifest (`kind: "mutiny.record_set"`) and the digest you measured from its retained per-sheet PDF (`sha256:` for legacy drawing-set sheets, `sha512:` or `sha384:` for record-set sheets). It requires the exact model and sheet ID and refuses a different file or an older manifest that has no per-page fingerprint. Printing or issuing is not evidence that a person signed. Calculation, report and editable-file receipts can be supplied as exact artifact references from the host that owns those records. If a receipt includes a document locator, the locator must name the same file digest as the receipt.

Script inputs describe the template, receipts and recorded reviews. They do not authenticate a waiver author, verify a signer, or grant access to evidence. The script output says signatures were not checked. An arbitrary `signed` flag is ignored.

A host can use `buildHostedDeliverableMatrix` after admitting the viewer and loading the current evidence and approval records through its existing authorization. It reads the current approval for each received, non-waived row, checks the signature through the host's identity registry, then asks the host to recheck the approval and the person's current standing for that scope. `deliverableApprovalBytes` binds the project's approval reference to the exact model, template, phase, discipline, deliverable and received artifact revision and digest. For an issued as-built record set (`state: "record_set"`, or via `buildRecordSetDeliverableMatrix`), the host verifies the record set's `ml-dsa-87` envelope (or interim `es384` envelope paired with its server-side `ml-dsa-87` counter-signature) over the manifest's canonical bytes and checks that the row's exact sheet `pdfDigest` matches before marking the row `Signed` with its algorithm and `sha512:` manifest digest. An approval from another project or one copied to a new reference won't verify. Neither a revoked approval nor one from a former reviewer clears the signature requirement. If the receipt has an independent current review, it remains Reviewed. The verification report keeps those checks distinct and carries no signatures or approval credentials.

This adapter is a read operation. It does not record an approval or revocation, issue a file, or add a permission. A host that already resolves verified approval standing may continue using the existing `buildDeliverableMatrix` callback directly.

Only rows that still need action appear in `outstanding`. Choose a required standing per rule rather than treating every received item as if it needed a signature. The matrix is a review aid and does not replace existing issue preflight, sharing rules, or the user's approval step.

## Who is reviewing each deliverable

`documents.reviewAssignments(ctx, { template, assignments, deliveries, evidence })` adds named reviewers on top of the same matrix. An assignment names one declared row, the reviewing organisation, a role, one person by account id and the date assigned. `evidence.arrivals` record when a revision of the file reached that person. `evidence.responses` record a dated answer (accepted, changes-requested or declined) against one arrival.

| State | Meaning |
| --- | --- |
| Not required | The row is waived. |
| Awaiting file | The matrix has no current file, or the current revision has not reached the reviewer. |
| Awaiting response | The current revision arrived and no counted answer has been given. |
| Accepted, changes requested, declined | The latest counted answer about the current revision. |
| Unresolved | Two different answers were given on the same latest day. Neither is picked. |

Sending the same pinned revision again leaves its answer in force. The latest arrival is shown and earlier deliveries remain in `history` as `repeat-delivery`, so the arrival behind an answer can always be found. If the latest day's answers agree, the first by id sets the state and the others remain in history as `same-day-answer`. When they disagree, all of that day's answers appear in `conflicting`.

When the matrix holds a new revision, the reviewer stays and the earlier arrival and answer move to `history` with the reason `earlier-revision`. An answer from before the assignment or before its arrival, or from anyone but the named person, is listed in history but not counted. A response can name a `delegationRef` when a delegate answers for the reviewer. A script cannot check or forge a delegation, so in a plain script it is listed as `delegate-not-checked` and the report's `delegationsChecked` is false (passing unknown approval keys into `documents.reviewAssignments` fails closed).

### Host-supplied delegation approval confirmation

A trusted host that holds its own approval records can confirm delegated responses in three ways:
- Low-level callback: pass `verifiedDelegation` (`ReviewDelegationLookup`) to `buildReviewAssignments`. The lookup identifies the model, template, scope, assignment, reviewer, delegate, delegation and file. The host record must also match the arrival ID, response ID, choice and date and include its own `approvalRef`.
- Host approval record matcher: call `createHostReviewDelegationLookup(records, options)` or async `buildHostedReviewAssignments(matrix, assignments, evidence, host)`. Each `HostReviewDelegationRecord` is checked against principal, delegate, model/project, scope (exact `{ phase, discipline, deliverable }` or explicit `"*"` wildcards), active vs `revoked` state, inclusive `validFrom`..`validUntil` date window covering `decidedOn`, and optional live `currentStanding`.
- Trusted host script execution: a host invoking `runScript` may bind a module-private `reviewDelegationLookup` on `RunScriptInput` (never exposed on `ScriptContext` or JSON parameters).

Confirmed delegated answers count like the reviewer's own and appear in `row.delegated`. Unconfirmed or failed host checks stay in `history` with honest reasons: `delegate-revoked`, `delegate-expired`, `delegate-out-of-scope`, or `delegate-not-confirmed` (and `delegate-not-checked` when no host lookup ran).

### Optional model-stored review assignments

Review assignments (along with optional arrivals and dated responses) can also be stored in the model as `review_assignment` records (`documents:review_assignments`) with full undo/redo using `set_review_assignment` / `remove_review_assignment` (or in scripts via `documents.setReviewAssignment`, `documents.removeReviewAssignment`, and `documents.storedReviewAssignments`). Omitting `assignments` or passing `includeStored: true` on `documents.reviewAssignments(ctx, ...)` reads stored records from the model (requiring `"review_assignment"` in `reads.kinds`) without mutating the model. Host delegation approvals are **never** stored in the model. Stored review assignments appear in the Showcase Editor under **Codes & Governance › Deliverable Review Assignments** and are linked from Sheet **G-902**.

Run `npm run example -- review-assignments` to try it. G-902 shows a reviewer whose acceptance of R1 is in history while R2 waits for an answer, and a deputy's acceptance that the Showcase, standing in for a host, confirms from its approval record. The read sends nothing and is not a signature or approval to issue.
