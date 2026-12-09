# Compare two saved discipline milestones

Use the local `mutiny federation` command to reopen architecture and structure,
or any two disciplines, at a retained and a current review milestone. It reads
saved model snapshots and reports planned work and observed field conditions
separately. It never writes to those models or fetches a linked model.

## Prepare the milestone

Start with one plan JSON for each milestone. Plans name a common `projectId`
and `frameId`, a unique `milestoneId`, and `reviewedOn` as YYYY-MM-DD. Keep the
two saved `.model.json` snapshots for each milestone. Their byte hashes must be
the lowercase hexadecimal SHA-256 without a prefix.

Each entry in `sources` records its stable source `id`, native `modelId`, native
`revision`, `contentSha256`, `discipline`, and `registration`. The latter
contains `coordinateSetupId`, `translationMm` as three numbers, and
`rotationDeg`. Supply already reviewed registrations into one local
millimetre frame. This command does not find survey controls or reproject a
coordinate reference system.

A `members` entry contains a stable `id`, `sourceId`, `elementId`, and
`state` (`linked`, `provisional`, or `reviewed`). Reviewed entries include a
`reviewRef`. Each planned `activities` entry has `id`, `title`, `memberIds`,
`start`, and `finish`. Each field `observations` entry has `memberId`, `date`,
`state` (`not-started`, `in-progress`, or `complete`), and `evidenceRef`.
Use an empty array if no activities or observations are known.

```sh
mutiny federation prepare retained-plan.json > retained.json
mutiny federation prepare current-plan.json --previous retained.json > current.json
```

Changing a source's bytes or placement invalidates an unchanged review
reference for its selected geometry. Mark those members provisional or supply
the reference for a new review. The milestone hashes bind the contents and
order. They are not signatures or proof of authorization.

## Reopen the comparison

Supply the model paths in the same order as the `sources` in each milestone.
The command refuses a missing or changed snapshot, including one hidden by the
date filter.

```sh
mutiny federation compare retained.json current.json \
  --retained-first architecture-r1.model.json --retained-second structure-r1.model.json \
  --current-first architecture-r2.model.json --current-second structure-r2.model.json \
  --json
```

Each frame uses its milestone's review date unless you supply one shared
`--date YYYY-MM-DD`. In `--mode coordination`, both disciplines are shown.
`--mode planned` shows geometry that the schedule says is underway or done.
`--mode observed` shows only geometry with an observation of work underway or
complete by that date. A planned finish never becomes an observed completion.
The JSON receipt includes model pins, member statuses, referenced evidence,
and the native mesh bounds. It does not open or validate evidence references.

Add `--frame retained --out retained.glb` or `--frame current --out current.glb`
for a viewable 3D file. The command refuses to overwrite an existing file.
