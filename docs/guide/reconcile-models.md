# Reconcile independent models

Open **Main** in the model whose history you want to keep. Choose **Model menu → Reconcile another model**. You need edit access here. The picker includes models you own and models shared with you for editing. **Preview only** lets you compare a shared model, inspect the proposed geometry and check effects on other branches. No branch is saved. Creating a branch requires a source you own. See the [shared model choices](images/shared-reconciliation-light.png) and [3D comparison](images/shared-reconciliation-dark.png).

1. Choose the source and enter a Main revision, or leave it blank for the latest saved revision. **Compare** pins the result. This comparison assumes the models use the same coordinate frame.
2. Filter by kind, object ID or status. Expand a row to check fields, dependencies and affected objects. Confirm the suggested target, resolve an ambiguous match, or choose **New object**. A geometric match is a suggestion. Check the base height of stacked walls. A raised parapet can share a plan line with a wall below. If one long wall corresponds to several shorter segments, defer it and review the hosted openings together.
3. Choose **Keep local** to record a correspondence while retaining your design, **Adopt** to use the incoming record, or **Defer** to leave the decision open. Verify the authority of concept sheets and superseded drawings separately.
4. **Include dependencies** keeps matched dependencies and adopts new ones where possible. Check these choices. **Preview selection** lists unresolved references and flags work on up to twelve accessible open branches. Proximity in plan is a prompt to check routing and clearances. Recheck calculations and drawing references before accepting changes.

![A slab update selected while a conflicting wall edit stays deferred](images/reconciliation-light.png)

5. Choose **Compare in model** to inspect the before and after geometry. **Back to choices** returns to your selection. For a source you own, give the branch a name and choose **Create review branch**. Stage at most 2,000 selected records per branch.
6. Open a [model pull request](review-a-pull-request.md) to review and merge into Main. The source stays independent. Other branches keep their existing bases.

![Comparing the proposed slab with the local design](images/reconciliation-dark.png)

After merging, repeat with the same source model. A change on both sides appears as a conflict. You can defer it and adopt another update. Replaying an unchanged source leaves local edits intact. A missing source object is reported for review and stays in the destination.

## Review from a BIM script

Connect the hosted assistant as an account that can edit both models. Look up `branches.reconcileModel` or the `reconcile-branch` example in `bim_script_reference`. The helper prepares the arguments for a separate call. Running the example grants no access and creates no branch.

1. Check `{"script":{"key":"host.reconciliation","version":"1"}}` with `bim_check_output`. Call `bim_run_script` with that script, the destination `model_id` and `values` containing the source ID. Add `revision` for a particular source Main revision. Read `reconciliation.revision` and `reconciliation.destination` from the response. Keep both pins when paging with `offset` and `limit` (1 to 50).
2. Preview a selection by sending both pins and the decisions. For example, substitute your own model IDs, revisions and object IDs in these `bim_run_script` arguments.

```json
{
  "model_id": "design-example",
  "script": { "key": "host.reconciliation", "version": "1" },
  "values": {
    "source": "survey-example", "revision": 7, "destination": 12, "name": "Survey review",
    "keep.datum": "level-1", "adopt.screen": true, "adopt.post": false, "defer.routing": true
  }
}
```

3. For shared sources, the result is a read-only report even with a branch name. Check `reconciliation.canStage`. When false, review the selected changes and affected branches and stop. There are no apply arguments.
4. Use a destination object ID to confirm a match, `true` to use a suggested match and `false` on adopt to create a new object. Omitting a row defers it. Resolve missing dependencies and inspect affected branches. Without a name, the script reports the plan only.
5. For an owned source, show the selection to the reviewer. Send the exact returned `apply_with.args` to `bim_apply_output` for approval. A changed destination or expired preview requires a fresh comparison. The result names a new review branch. Propose and merge it through the normal review workflow.

A single-model CLI login cannot authorize both hosted models. For two local snapshots, see [Local CLI](../LOCAL-CLI.md).
