# When a door fire rating cannot be checked

If the Openings add-on says **fire rating not checked**, inspect the rating table before changing the door. Two rows for the same wall rating can disagree. Even if the door uses a different row, the checker treats the table as unreliable.

1. Read the finding for the door and its host wall. Look for a missing row, conflicting values or a missing table.
2. Compare the saved values with the requirements for the project. Use hours or minutes and keep one consistent minimum for each wall rating.
3. Save the corrected table and rerun the check. A rejected save leaves the previous model unchanged. If the check now reports a mismatch, review the door rating against the named requirement.

## Worked example

A 45-minute door sits in a one-hour wall. The example table calls for 0.6 hours (36 minutes) in that wall. These values are synthetic test inputs.

| Table or door change | What the designer sees |
| --- | --- |
| Original table and 45-minute door | No rating finding. The door exceeds the example minimum by 9 minutes. |
| Replace the door rating with 20 minutes | A mismatch. The door falls 16 minutes short of the example minimum. |
| Keep the 45-minute door and add conflicting two-hour rows requiring 75 and 90 minutes | An informational finding on the door and wall. Resolve the two-hour rows and rerun the check. |
| Start with no table and try to save wall ratings in feet | The save is refused. The check reports that the model has no rating table. |

For the conflicting rows, the finding on door `D` and wall `W` reads as follows.

> `D: fire rating not checked; rating table Test-only rating table: rows for a 2 h wall disagree.`

## Diagnostic IDs for scripts

| Diagnostic / guard | ID | Rule scope | Severity | When it fires |
| --- | --- | --- | --- | --- |
| Write-time schema refusal | `save_catalog_entry` (`RATING_TABLE_SCHEMA`) | Command refusal | Refused before save | Unsupported column unit (not hours or minutes), missing required columns, or negative/non-numeric rating cells |
| Rating check inconclusive | `openings.rating_not_checked` | `element` (emitted on `[doorId, wallId]`) | `info` | Saved table contradicts itself (e.g. two rows for the same wall rating disagree), is missing a row, has duplicate tables in the same scope, or no table is saved |
| Door rating mismatch | `openings.door_rating_mismatch` | `element` (emitted on `[doorId, wallId, tableRecordId]`) | `error` | After a successful lookup (`s: "ok"`), the door is unrated despite a positive minimum or its rating falls below the minimum by more than 0.000001 h |

See [`packages/bim-pack-openings/__tests__/review-rating-diagnostics.test.ts`](../../packages/bim-pack-openings/__tests__/review-rating-diagnostics.test.ts) for the runnable regression tests.
