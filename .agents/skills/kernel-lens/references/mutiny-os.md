# Finding the right MutinyBIM layer

Use [Architecture](../../../../docs/ARCHITECTURE.md) to trace an edit and
[Performance](../../../../docs/PERFORMANCE.md) to choose the workload.

| Question | Start here | Evidence to seek |
| --- | --- | --- |
| Is this a pure calculation? | `bim-units`, `bim-formula`, `bim-geometry` | Typed quantities, coordinate systems and numerical edge cases independent of a model |
| Does the rule determine valid model state? | `bim-kernel` public commands, elements, connections and derived views | Consistent identity, revision, undo, replay and invalidation across callers |
| Does it vary by discipline? | `bim-pack` and the relevant `bim-pack-*` | A second pack can use the same extension point without editing the kernel |
| Does it cross a trust boundary? | `bim-sync` and `services/bim-authority` | Host verifies the principal, branch, membership, version and decision at commit |
| Can someone compose it in a script? | `bim-script`, `bim-script-runner` and `bim-mcp` | One typed operation behind the editor and the isolated runner, with searchable examples |
| Is the data correct before display? | `bim-ui`, editor, viewers, schedules and `bim-sheets` | A view change preserves the model and fixes all affected presentations |

## Example review

A concave room's label sits in the adjacent closet. Check the outline in
model coordinates and the text in paper coordinates. Convert before comparing.
Follow the anchor through drawing, hit testing, spacing and Print Proof.
If they disagree, share the anchor calculation and its attribution. Moving
only the displayed text can leave the old point clickable. Test the concave
case, a rectangle that already worked and a rotated view. Verify which
element receives a collision finding. See the [original reproduction](https://github.com/permitzip/mutinybim/issues/746).

For a clipped toolbar, first show that model and script values agree and
the issue occurs only at a particular width. Fix the shared control or
layout and test its other uses. A kernel change needs a model invariant.

## Check scale and integration

- Trace the number of elements visited per edit, including downstream
  redraws and schedule updates. Check spatial and reverse indexes, their
  maintenance cost and invalidation after undo. Measure applicable 250k
  and 1M element workloads. Keep import-layer and trade-neutrality ratchets.
- Follow [scripting coverage](../../../../docs/SCRIPTING-COVERAGE.md).
  Check kit functions, `reference-entries.ts`, declarations in `reference.ts`
  and an example in `packages/bim-script/examples/`. Run `npm run docs`
  when inputs change. Commit regenerated `docs/reference/` and `llms.txt`.
  Verify pack registration in the isolated script runner as well as the editor.
- Make `packages/bim-first-party/src/seed/showcase.ts` use the real commands.
  Trace the same elements through the applicable views, schedules and sheets.
  Add a failing regression at the owner and a control through a sibling path.
  For engineering changes, follow
  [engineering review is a courtesy](../../../../CONTRIBUTING.md#engineering-review-is-a-courtesy).
