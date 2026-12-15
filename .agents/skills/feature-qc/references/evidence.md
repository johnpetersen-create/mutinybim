# Review evidence

## Scope checklist

- [ ] **What could go wrong?** Name the changed rule, the real entry point,
  a synthetic fixture, expected output, a known failure and a passing control.
- [ ] **Where could it go wrong independently?** Choose required checks up
  front from the diff, affected callers and repository requirements. Split
  backends, roles, transports and artifacts that can disagree. Record why
  an omitted surface cannot observe the change.
- [ ] **What actually ran?** Record UTC time, reviewed head SHA, target branch
  and its SHA, and the tested tree or served artifact digest. State whether
  you tested the head, a merge result or a local patch. Identify the fixture,
  permissions, approval mode and model or file revision.
- [ ] **Can someone replay the riskiest row?** Supply prerequisites, one
  command, an expected failure signature, a passing control and a sanitized
  result. For search, set the expected targets and rank cutoff before running.
  See the [worked discovery example](discovery.md).

## Record the run

In a clean checkout, use the actual target ref and reviewed commit. The
merge base is useful for comparing changes but does not identify today's
target tip.

```sh
git fetch origin main
git rev-parse HEAD origin/main 'HEAD^{tree}'
git status --porcelain
```

For a test merge, capture both inputs before merging and the resulting
tree. For a dirty tree, preserve the patch and untracked inputs or hash
the actual tested build. A clean commit ID alone cannot identify a patched
run. Record the deployed bundle separately if the browser loads built code.

| Claim and surface | Expected | Observed | Status | Artifact or reason | Next check |
| --- | --- | --- | --- | --- | --- |
| One result per row | | | | | |

- **Verified** means the observed behavior matches the expectation, including
  a deliberate refusal. **Failed** means it contradicted the expectation.
- **Blocked** means the claim applies but a prerequisite is missing. Name it
  and the next action. **Not applicable** means the change cannot affect the
  claim and no repository rule requires it. Explain why. Untested work stays
  open. An empty row, a skipped test or a missing account cannot earn a pass.

## Examples from reviews

| Review | What the evidence supports | What stays separate |
| --- | --- | --- |
| [IFC export #503](https://github.com/permitzip/mutinybim/pull/503#issuecomment-7660401814) | On the proposed patch, the real CLI refused truncating names and preserved the destination byte for byte. Two distinct 255-character names still exported. | Check IFC read-back and the default schema. The unpatched head lost information. |
| [Storage #824](https://github.com/permitzip/mutinybim/issues/824#issuecomment-7659768121) | Disk verified for two calls in one session. One issued, one already issued, one saved set and a matching PDF. | RustFS blocked pending a live S3-compatible backend. Cross-session and cross-worker behavior remain unproved. |
| [Moving base #988](https://github.com/permitzip/mutinybim/pull/988#issuecomment-7660464653) | After merging the new base, rerun the two link-inventory cases. An unloaded link must stay unproved. A complete, verified-empty inventory can clear. | Earlier CI only covers its tested revision. Record the new merge check separately. |
| [Space labels #978](https://github.com/permitzip/mutinybim/pull/978#issuecomment-7659951610) | Label attribution and CI were checked on the newer head. | The actual editor click belonged to an earlier revision. Link that run and label its date and commit. |

Refresh both refs before approval. If either moved, compare changes to each
row's inputs, dependencies and build. List rows to repeat and why any older
results still apply. Repeat affected checks against the new combination.
Check mergeability and required CI separately. Keep original results intact.

Link sanitized commands, requests, responses, tests, screenshots and PDF
pages. Caption images with viewport, interaction, revision and visible result.
Remove credentials, session URLs, private paths and project data. Conclude
with separate PR and whole-feature verdicts, remaining gaps, persistence
scope, cleanup and the replay command.
