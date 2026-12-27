# Exact model action review

Use `ctx.reviewActions()` in a layout or route script when you need to show what a script is allowed to see and what it proposes to write. The normal `bim_run_script` response includes an `action_receipt`. It includes the revision, model and area, declared reads, and fingerprints of the supplied values and the actual allowed slice. It does not expose private record values or list every observed entity as a separate read.

The preview describes the model edits as proposed and lists export requests as **excluded**. It does not persist exports in this path. An in-response render can still show the model preview. A run with no edits does not offer an apply call. Separate file export and part-library workflows do not use this model action receipt.

Review the result with the person and send the generated `bim_apply_output` arguments unchanged. The existing approval gate still decides. The host re-reads the exact inputs after approval, and the authority refuses any intervening model revision instead of rebasing the reviewed batch. A host without kept previews, or a model server without the exact-head precondition, can report the plan but cannot apply it.

- **Staged** means the model edits exist only in the preview.
- **Unattempted** means nothing was sent, for example if approval was declined or a reviewed input changed before the request was sent.
- **Rejected** means the edit request was refused. **Unconfirmed** means there is no verified save result yet. Neither is an applied receipt.
- **Applied** names the committed revision. When the authority's matching changeset was observed, the receipt identifies the actual updated and removed records, changed connections and any model settings write. A partial subscription shows only its visible slice. Without a matching observed changeset, the receipt says that the write list wasn't observed.

Receipts bind exact inputs and outputs, but are not signature or permission records. They do not bypass the existing host, model or library checks. The kept preview has the host's normal retention, and the outside-client and library routes retain their own approval workflows.

Try `bim_script_reference({ example: "action-receipt-review" })` and the unissued Showcase G-706 sheet. The example can preview a synthetic notes sheet G-714, or report only with `preview_sample_sheet: false`.
