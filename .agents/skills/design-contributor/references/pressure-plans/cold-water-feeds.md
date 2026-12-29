# Adjacent cold-water feeds

The [report-only BIMScript](cold-water-feeds.bimscript.js) compares nearby domestic cold-water fixture inlets. It distinguishes separate fixture tees on a header from positive evidence that one local takeoff serves both fixtures.

Select the intended project and branch. Keep the script's declared read kinds and omit zone or level filters. Check the source with `bim_check_output`, then run `bim_run_script` as a report. This script relies on the selected branch target. It has no branch-ID parameter, edit step or apply operation. Confirm the target and revision independently.

## Interpret a pair

| Field | Meaning |
| --- | --- |
| `a.tap`, `b.tap` | First reciprocal horizontal tee reached from each inlet. |
| `relation` | Whether those immediate tees are on the same header segment. |
| `takeoff` | Shared takeoff, separate taps on one header, or different header paths. |
| `commonTakeoff` | The single traced parent tee ID when verified. A null value leaves upstream sharing unproved. |
| `parentReview` | True if the nearest parent could not be confirmed for one or both paths. Inspect the connections before proposing changes. |
| `a.stops`, `b.stops` | Hosted ball valves encountered between each fixture and its first tee. Counts cannot prove dedication, access, size or actual fixture-stop suitability. |
| `a.sideTees`, `b.sideTees` | Hosted side tees encountered on each leg. Check the fixtures and loads they serve. |

A shared parent can serve distinct local fixture tees, including tees on header pieces connected by a bend. A fixture at the end of a branch can share its takeoff with another fixture on a side tee. The check requires one parent tee and a reciprocal termination at a cap or registered fixture. Two open ends, two parents, a broken link, a cycle or an unsupported device leave the common takeoff unproved. The confirmation concerns topology only. Other loads can share the same branch, and separate immediate headers can still have a common source farther upstream.

The coverage report separates unlinked declared cold ports, exempt connected inlets, missing rooms, incomplete traces and successfully traced ports. A malformed or dangling connection can be unresolved before it counts as a connected inlet. Those unresolved fixtures are excluded from pair comparisons. Review the coverage totals even if the pair list is empty.

## Inputs and limits

- `spacing` defaults to 1,500 mm. Supply a numeric length in metres when passing SI values. Each same-room, same-system, same-level pair is compared within that insertion-point distance. Three nearby fixtures can produce three pairs.
- The script approximates a common wall from similar rotation and a maximum 200 mm normal offset. Explicit wall hosts must agree on element and face if either is present. Confirm the actual wall, intervening fixtures and routing in plan and section. These are screening criteria.
- `traceBallStops` defaults to true. It permits the ordinary hosted ball-valve family. False stops the trace at that valve. Other accessories and inline equipment remain unresolved. Simple elbow and transition paths are followed for up to 32 elements per direction.
- `exempt` accepts comma-separated instance or type IDs up to 400 characters. Use verified dedicated-supply requirements. Exemption removes that fixture from pair comparisons. It never removes a valve or rewires a branch.
- `offset` defaults to zero. Use the reported `nextOffset` to continue at the same revision. A page returns up to 12 pairs, fewer for large records. Totals cover all pairs.
- Confirm capacity, pressure, isolation and fixture requirements before changing a supply. A pair with distinct tees is a review candidate, never an automatic instruction to remove one.

## Local verification

```sh
node --check cold-water-feeds.bimscript.js
node --test --test-reporter=spec cold-water-feeds.test.mjs
```

The [synthetic tests](cold-water-feeds.test.mjs) run the script body against an in-memory, read-only adapter. The baseline and interim logs show failing cases during development. The combined [test log](tests.log) covers both scripts. Local tests cover graph and report logic. Hosted execution, actual room assignments, family-specific connectors and rendered drawing inspection remain separate checks.
