# Branch checkpoint

Read-only Mutiny BIMScript for a design branch. It reports revision drift, visible dependent copies and available proposal evidence. It reads branch metadata only and never submits, rebases, closes or merges anything.

## Run at each coordination milestone

1. Verify the model and direct parent. Read that parent's current revision in a separate live model summary. For a nested branch, select its parent branch explicitly.
2. On the intended design branch, check and preview `branch-checkpoint.bimscript.js` with `reads: {}`. Supply the exact source branch ID, the direct parent ID or `Main`, and the parent revision as text.

```json
{"expectedBranch":"sample-design","expectedParent":"Main","parentRevision":"12"}
```

3. Repeat after an upstream change and before requesting review. A supplied snapshot can age. Confirm both heads again before acting.

## Read the report

- **Current** means the supplied parent revision equals the source's base revision. This alone cannot establish that the proposal is conflict-free or approved.
- **Behind** means the parent advanced since the fork or last refresh. Any positive difference counts. Preserve evidence, coordinate dependent branches, and preview a separate authorized rebase onto the parent. Recheck identities, revisions, changed connections, sheets, access and clashes after the refresh. A rebase can renumber local history.
- **Unverified** means identity, lineage or revision evidence is uncertain. Verify the target before continuing. Older hosts may omit parent metadata.
- **Visible open dependents** can block rebasing, including through merged copies. The server makes the final determination. A zero count covers only visible branches.
- **Proposal and source checks** show the latest metadata exposed on this branch. Null checks mean unavailable. A proposal can be pending with stale or incomplete results even when the base is current. Inspect the existing review for current checks, conflicts, removals and required approvals. Only source changes are checked. Coordinate any refresh with the reviewer.

## Decide at a milestone

Use an independently reviewable change, such as one connected system with its drawings, as the checkpoint. Check again when starting work, when a parent changes and before handoff. For a shared branch, confirm who owns each affected scope. Preserve the current revision record before rebasing. A branch head can be renumbered. Compute drift by subtracting the recorded base from the direct parent head.

Read back important geometry, service links, open ends, sheet references, access and clash findings after the refresh. Compare added and removed findings. Do not silently choose one trade's edits over another's. If an existing review is stale, refresh that discussion when authorized. Check for existing reviews with the available model review tools when metadata is incomplete.

Preview the whole proposal against the current target. Missing, partial or stale checks need investigation. A conflict-free preview alone is insufficient. Follow the project's approval process, preserve coordination holds and leave required decisions to authorized reviewers. Confirm the target revision and the expected records on the target after a merge. A source branch refresh alone leaves the target unchanged.

## Offline tests

Run `node --test branch-checkpoint.test.mjs` with Node 22 or newer beside the script. The tests exercise the same source against synthetic metadata with a minimal read-only kit substitute. No network or model account is needed.
