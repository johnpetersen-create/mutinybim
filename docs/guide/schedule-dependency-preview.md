# Review logical dependencies in a schedule rebase

Run **documents.previewScheduleRebase** once with the approved baseline,
working proposal and requested anchor. Keep the **proposed.pin** from that
result. A second preview can include **logic** with that exact proposal pin
and a list of dependency records.

    {
      "id": "assembly-before-install",
      "from": { "laneId": "main", "bandId": "assembly" },
      "to": { "laneId": "supplier", "bandId": "install" },
      "relation": "FS",
      "lag": { "days": 0, "calendar": "calendar_days" }
    }

The two letters pair the predecessor's start or finish with the successor's
start or finish. A finish is the exclusive end of the planned interval.
Elapsed calendar days are explicit. Business and custom project calendars
are reported as unresolved, not treated as elapsed days.

A successor waits in whole periods of its own lane. For example, a weekly
supplier plan waits until the next point on its weekly axis that satisfies
a monthly predecessor. A month is not a fixed number of weeks. Preparation
and the approved baseline keep their original dates. An unreachable date,
cycle, missing activity, or conflict with fixed preparation requires review.

The report pins the supplied logic and gives each proposed delay in the
lane's own periods. This is a dry run. It does not remap native stage records,
approve dates, publish a schedule, or infer construction progress.
