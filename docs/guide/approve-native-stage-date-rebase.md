# Apply reviewed dates to selected native stages

The schedule rebase is a read-only comparison by default. To propose actual
native planned-date edits, supply both the exact approved baseline and the
working proposal, the requested anchor, and the optional dependency logic used
in the rebase. Add the target `modelId`, a `mappingSource` pin, and a `stages`
list with one `stageId`, `laneId`, and `bandId` per selected activity. Read all
`construction_stage` records in the script so dependencies cannot disappear
from the review.

1. Use `documents.reviewNativeStageDateRebase(ctx, input)`. It returns the
   old and proposed dates, the approved and working source pins, selected saved
   stage pins, and any blockers. It adds no command.
2. Retain the report's `digest` if its dates and exact mapping are acceptable.
   Pass that digest and the same input to
   `documents.applyNativeStageDateRebase(ctx, input, digest)`. This prepares
   one normal approval preview. Only applying that preview writes the dates.

Each selected task must already have the unshifted band dates. A native
task's finish corresponds to the band's exclusive finish boundary. A native
milestone uses the band's start as its date. If a band is fixed preparation,
the native stage has split segments, or the mapping is ambiguous, review
the schedule instead of applying dates. Missing dates, cycles and violated
dependencies in the connected native stages also block the entire operation.

The native command rechecks the approved source pin, exact review digest,
every selected stage, and the connected native dependency records. An edit
to one selected stage after the preview means none of the dates are written.
The operation changes only the selected planned starts and finishes. It does
not move baseline dates, publish schedule dates, record progress, or change
stage membership. The source snapshots are supplied locally. This command
does not check for a newer external schedule you have not supplied.
