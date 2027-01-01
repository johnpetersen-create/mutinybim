# Reconcile independent models

Open **Main** in the model whose history you want to keep. Choose **Model menu → Reconcile another model**. You need edit access here. The picker includes models you own and models shared with you for editing. **Preview only** lets you compare a shared model, inspect the proposed geometry and check effects on other branches. No branch is saved. Creating a branch requires a source you own, including a retained snapshot of the shared revision. See the [shared model choices](images/shared-reconciliation-light.png) and [3D comparison](images/shared-reconciliation-dark.png).

1. Choose the source and enter a Main revision, or leave it blank for the latest saved revision. **Compare** pins the result. This comparison assumes the models use the same coordinate frame.
2. Filter by kind, object ID or status. Expand a row to check fields, dependencies and affected objects. Confirm the suggested target, resolve an ambiguous match, or choose **New object**. A geometric match is a suggestion. Check the base height of stacked walls. A raised parapet can share a plan line with a wall below. If one long wall corresponds to several shorter segments, defer it and review the hosted openings together.
3. Choose **Keep local** to record a correspondence while retaining your design, **Adopt** to use the incoming record, or **Defer** to leave the decision open. Verify the authority of concept sheets and superseded drawings separately.
4. On a repeat comparison, **Engineering review** checks open branches for updates, conflicts and removals among previously matched objects. It checks both positions of a moved object. Once you make a choice, preview again to check only selected adoptions. Expand a branch for affected object IDs. **Include dependencies** keeps matched dependencies and adopts new ones where possible. Check these choices. **Preview selection** lists unresolved references and flags work on up to twelve accessible open branches. Proximity in plan is a prompt to check routing and clearances. Recheck calculations and drawing references before accepting changes.

![A slab update selected while a conflicting wall edit stays deferred](images/reconciliation-light.png)

5. Choose **Compare in model** to inspect the before and after geometry. **Back to choices** returns to your selection. For an owned source or verified snapshot, give the branch a name and choose **Create review branch**. Stage at most 2,000 selected records per branch.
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

3. Shared edit access alone returns a read-only report even with a branch name. When `reconciliation.canStage` is false, read `reconciliation.handoff.action` and follow [the snapshot steps](#use-a-shared-revision-in-an-existing-model).
4. Use a destination object ID to confirm a match, `true` to use a suggested match and `false` on adopt to create a new object. Omitting a row defers it. Resolve missing dependencies and inspect affected branches. Without a name, the script reports the plan only.
5. For an owned source, show the selection to the reviewer. Send the exact returned `apply_with.args` to `bim_apply_output` for approval. A changed destination or expired preview requires a fresh comparison. The result names a new review branch. Propose and merge it through the normal review workflow.

A single-model CLI login cannot authorize both hosted models. For two local snapshots, see [Local CLI](../LOCAL-CLI.md).

### Review a large comparison

Use the same scalar filters in hosted `values`, the `branches.reconcileModel` request or offline CLI `--values`. For example, review only conflicting walls with `{"source":"survey-example","revision":7,"destination":12,"kind":"wall","focus":"conflicts","limit":10}`.

- `kind` and `state` match exactly. States are `new`, `ambiguous`, `match`, `accepted`, `updated`, `local edits` and `conflict`. A case-insensitive `query` searches the label, source and destination IDs, kind, state, decision, dependency IDs and affected IDs. Supplied filters must all match.
- `focus` selects one of the hints in each row. Use `conflicts` for edits on both sides since acceptance. Use `edits` for a one-sided edit or a proposed match with field differences. `reference-only` flags owner concepts and superseded drawings for manual review. A drawing can also have a conflict. Use `dependencies`, `impacts` or `blocked` to inspect required source objects, affected destination objects or blocked choices.
- `total` and `counts` describe the entire comparison. `filteredTotal` and `filteredCounts` cover every matching row before paging. Counts group by state, kind, action and focus. Focus counts overlap. `distinctDependencies` and `distinctImpacts` count unique IDs across those rows. Missing dependencies, problems and removals remain separate.
- Follow `next_offset` until absent, preserving both revision pins, filters and choices. Pages sort by source ID. **Filters only change the report.** Decisions outside the page still apply. Check the full selection before approval.
- On the host, `branchScope.kind` is `mapped` before any choices. It covers previously accepted correspondences with source updates, conflicts or removals. The check uses destination and incoming geometry and follows references in each accessible branch. Removed objects stay in place. A first comparison with no mappings has no such changes.
- Once you supply any decision, even defer, `branchScope.kind` becomes `adopted`. Only selected changes are checked. Resolve missing dependencies before relying on the result. `branchScope.objects` counts distinct inputs and `maxBranches` and `sampleLimit` give the review bounds.
- Check `branchCheck` and `branchImpacts`. Each checked branch reports its revision, distinct affected object total, counts by kind, nearby count and up to 20 sample IDs with a truncation flag. Nearby means within 600 mm in plan. Other hits follow references to changed or nearby objects. A partial or unavailable check leaves branches for manual review. Branch heads can move independently of the Main pins.

### Use a shared revision in an existing model

Keep the destination open. Your source and destination retain separate histories. Edit access lets you compare. The source owner controls whether you can keep a copy of a particular Main revision.

| Shared comparison result | Next step |
| --- | --- |
| `requestPermission` | Choose **Check or request fork permission**. In Share choose **Request fork** for the current revision. After approval choose **Preview selection** again. |
| `fork` | Open **Fork to My models** in a separate tab. Create the copy, return to the original comparison and choose **Preview selection** again. In BIM Script use `host.model-access` with `forkStatus`, then `fork` with the matching permission, revision and a fresh request ID. Approve that copy separately. |
| `useSnapshot` | Choose **Use retained snapshot**. The host checks the receipt and previews your decisions using revision 0 of your own copy. Later edits in that copy stay separate. |
| `compareLatest` | No matching snapshot is available for this older revision. Compare current Main and review its differences before requesting permission. |
| `unavailable` | Check the connection and fork support before retrying. |

### Request a copy

An accepted personal share is required. Organization access alone cannot authorize a copy. The owner sees **Review fork requests** in **My models** and can approve or decline in **Share**. The requester can cancel there. Approval lets that account keep independent copies of the specified revision after sharing ends. It leaves both models untouched until the requester chooses **Fork to My models**. If Main advances, request the new revision. Approving the new revision replaces any older permission for that recipient.

In hosted BIM Script use `host.model-access` version `1`. Run `forkStatus` on source Main and check `requestsAvailable`. Use the returned direct `grantId` and current `revision` for `requestFork`. Run `forkRequests` with `model_id: "new"` for the account inbox. Check the recipient and revision through `forkStatus` on the model before answering. Pass the pending `requestId` and `revision` to `approveForkRequest` or `declineForkRequest` as owner, or `cancelForkRequest` as requester. Each write requires a separate confirmed preview. If requests are unavailable on a Supabase host, check that the model fork requests migration is installed.

### Stage selected changes

With `useSnapshot`, repeat your `host.reconciliation` request with the original source, both pins and decisions. Add `snapshot` using the returned `handoff.snapshot` ID. For example, the following values preview an adoption without creating a branch.

```json
{"source":"survey-example","revision":7,"destination":12,"snapshot":"my-retained-copy","adopt.screen":true,"includeDependencies":true}
```

Check the refreshed differences and dependencies. Keep the snapshot ID when adding a branch name for approval. Only merging the proposal makes accepted correspondences part of destination Main. A withdrawn share invalidates the linked request. An existing copy remains yours.

### Review a later authorized snapshot

Select revision 0 of a personal fork to compare the exact shared snapshot. While the original grant and owners are still current, the host identifies the upstream model and revision. An accepted match on Main then follows that object across new authorized snapshots, even if it moves. Comparing the shared original directly uses the same matches in preview. Incoming edits to objects you also changed are conflicts. Older snapshots cannot replace newer decisions.

Subsequent edits made inside a fork belong to that fork. A fork with a withdrawn share remains independent and does not provide access to newer revisions. Check the origin shown before selecting objects. The review branch always starts from destination Main.

### Follow another model without copying it

Compare a model you own or can edit. **Mark reviewed for me** remembers the two displayed revisions privately. This works between existing independent models, including a shared preview. It leaves all decisions open. The source owner keeps control of access. A withdrawn share stops producing status and impact reports.

Open the model menu to check for updates. The picker highlights tracked sources with newer Main revisions. The comparison shows the latest upstream head, your last review, local revisions since review, and the range of per-object baselines actually accepted into Main. The upstream count starts at the newer of your review and latest accepted revision. These counts measure separate histories. Zero newer revisions can still leave deferred choices, local changes or conflicts.

For BIM Script use `branches.reconciliationUpdates(ctx, destination)` or pass `{"updates":true}` to hosted `host.reconciliation`. Preview a marker with `{"source":"survey-example","revision":7,"destination":12,"markReviewed":true}`. Save it only through the returned personal approval. Omit branch names and choices for this action. To see conflicts after review compare again with `focus:"conflicts"`. For an authorized snapshot the marker refers to its original revision.

**Stop tracking for me** hides this upstream from your updates. Your colleagues keep their own tracking settings. This leaves accepted matches on Main, saved branches, fork receipts and sharing permissions intact. To resume, compare again and choose **Resume tracking and mark reviewed**. A manual comparison still uses earlier matches, so it can identify conflicts without creating duplicate objects.

From hosted BIM Script, preview `{"source":"survey-example","destination":12,"unlink":true}` and approve the returned request separately. Use the upstream ID from the updates list. You can stop tracking after a share ends if you know that ID and still edit the destination. Resuming requires current access and a fresh pinned review. Offline files have no personal tracking.

For an adoption preview use `"includeDependencies":true` with your choices. The editor, hosted script and offline CLI use the same rules. They keep unambiguous matches and adopt new required records recursively, including project wall assemblies and their materials. Explicit choices take priority. Review unresolved references, updated dependencies, locked objects, external files and ambiguous matches before staging. Check the complete action counts even when filtering the report.

### Compare a retained fork to its original

When the destination is your own verified fork of the source, the host compares its original r0 snapshot with both current models. Inherited matches use the upstream revision on the fork receipt. Explicit decisions on Main take priority. An inherited match can show changes on both sides before anyone has accepted an update. The editor labels those unchanged objects **inherited**. BIM Script returns `forkBase` and marks the rows with `inherited: true`. Deleted or replaced targets require resolution. A missing original snapshot cannot serve as a baseline. An unrelated model with identical IDs never gains that history.

A verified destination fork appears in reconciliation updates while the original editor share stays live. With no personal review, the upstream count starts at the newer of the original pin and the most recent acceptance. The local count starts at r0. Stopping personal tracking leaves the original receipt in **My models** intact.

Connections can change while both endpoint records stay the same. Review rows with a route warning separately. The planner compares endpoint signatures in each model and leaves unsafe disconnections and rerouting for human resolution. When a connection predates recorded signatures, confirm its endpoints manually. On rows with `keepOnly: true`, resolve the routing locally, then use **Keep local** to record the reviewed baseline. This leaves the existing connections in place. Defer those rows if the route still needs work.
