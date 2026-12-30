# Cross-discipline collaboration

This is a discovery index for proposed workflows that span several existing
MutinyBIM capabilities. It is not a separate governance process, a commitment
by any named contributor, or a release schedule.

See [the collaboration tracking issue (#4253)](https://github.com/permitzip/mutinybim/issues/4253)
for current proposals, linked issues and PRs, potential overlaps and offers to
collaborate. Existing issues, claims, discipline ownership and maintainer
decisions remain authoritative.

## Candidate workflows

| Workflow | Starting threads | Shared demonstration |
| --- | --- | --- |
| Motion → Power → Heat | [#891](https://github.com/permitzip/mutinybim/issues/891), [#4243](https://github.com/permitzip/mutinybim/pull/4243) | One translating stand: witnessed motion, declared shaft duty, electrical input, explicit heat and stored-energy accounting. |
| Room design study | [#884](https://github.com/permitzip/mutinybim/issues/884), [#888](https://github.com/permitzip/mutinybim/issues/888), [#889](https://github.com/permitzip/mutinybim/issues/889) | One native room, two layouts, bounded solver evidence and a reviewed change. |
| Site logistics rehearsal | [#1541](https://github.com/permitzip/mutinybim/issues/1541), [#3561](https://github.com/permitzip/mutinybim/pull/3561), [#4148](https://github.com/permitzip/mutinybim/pull/4148) | A timed yard delivery with an exclusion zone and declared support transfer. |
| Capture → repair → issue | [#2272](https://github.com/permitzip/mutinybim/issues/2272), [#2260](https://github.com/permitzip/mutinybim/issues/2260), [#2339](https://github.com/permitzip/mutinybim/issues/2339) | One existing bay with source evidence, a reviewed repair and a revised sheet. |
| Install → inspect → commission | [#2293](https://github.com/permitzip/mutinybim/issues/2293), [#2286](https://github.com/permitzip/mutinybim/issues/2286), [#2287](https://github.com/permitzip/mutinybim/issues/2287) | One equipment bay with install steps, recorded observations and revision-bound handover. |
| Water from roof to outfall | [#311](https://github.com/permitzip/mutinybim/issues/311), [#3592](https://github.com/permitzip/mutinybim/issues/3592) | One synthetic drainage chain with explicit water ownership, volume balance and boundary evidence. |
| Design → furnish → walk | [#2304](https://github.com/permitzip/mutinybim/issues/2304), [#2319](https://github.com/permitzip/mutinybim/issues/2319), [#3749](https://github.com/permitzip/mutinybim/issues/3749) | One room brief, furniture arrangement, bounded delivery path, walkthrough and reviewed export. |
| Future energy options | [#4250](https://github.com/permitzip/mutinybim/issues/4250), [#190](https://github.com/permitzip/mutinybim/issues/190), [#2262](https://github.com/permitzip/mutinybim/issues/2262) | Two options on one hourly basis with a deterministic energy balance. |
| Evidence and issue lifecycle | [#820](https://github.com/permitzip/mutinybim/issues/820), [#220](https://github.com/permitzip/mutinybim/issues/220), [#3449](https://github.com/permitzip/mutinybim/issues/3449), [#2294](https://github.com/permitzip/mutinybim/issues/2294) | A held-out native edit, selective review, stale-result refusal and issued-sheet evidence. |

## Working together

- Check current main, the linked issue and in-flight PRs before proposing a
  new implementation. If another contributor is already working on it, discuss
  joining or extending that work there.
- Propose one small synthetic shared fixture, an interface between disciplines
  and a control that should fail. Keep independent checks and existing APIs.
- Land individually reviewable slices using the usual
  [contribution rules](../CONTRIBUTING.md) and
  [governance](../GOVERNANCE.md). Keep decision, owner and progress updates in
  the relevant GitHub thread rather than maintaining a second status tracker.
- State what was and was not verified. Unknown evidence is not a pass. Do not
  publish private project data or claim field, design or operational approval.

Use the tracking issue to suggest a shared fixture, offer to collaborate or
link a public reusable branch. An entry here does not assign work or
authorize changes to the kernel, protocol or another contributor's branch.
