# Distinguish missing hosts from interference across construction phases

Draft for discussion. The examples below are proposed tests and have not been run.

A ceiling fixture can touch a surface without a valid support reference. A valid support can also coexist with an unintended collision. Reviewers need independent answers about support, geometry and time.

## Proposed behavior

Reuse shared host and geometry queries. The slab-opening distinction in #1480 provides a useful control case. Report the object and referenced host or clash partner, revision, support evidence, measured interference, units, tolerance, phase basis and reason.

Resolve explicit support separately from material contact. Respect declared mounting allowances. Determine coexistence from the construction sequence independently of view visibility. Keep unresolved references and unavailable phase information visible. Do not change hosts, phases or geometry.

## Proposed acceptance tests

| Synthetic setup | Expected result |
| --- | --- |
| Three fixtures touch the same slope. One has a valid ceiling host, one lacks a required host and one references a deleted element. | Preserve three distinct support results. An inaccessible host remains unverified. |
| A recessed flange and a surface fixture both intersect the finish by 12.7 mm with a 1 mm tolerance. Only the flange has a documented allowance covering that depth. | Retain both measurements. Apply the allowance only to the flange. |
| A hidden wall is removed before installation, after installation or at an unknown time. | Classify disjoint phases, concurrent interference and unresolved chronology separately. Hiding the wall never resolves the issue. |
| A jamb device lies inside an opening at mounting height. A second device bears on an explicit post face. | Check material at the actual height and served face. A nearby wall alone cannot establish support. |
| An independently hosted fan bears around a slab opening. Change the host or phase, undo and reopen. | Preserve the existing support distinction and report each pair once per phase context in both editor and script. |

Test immediately below, at and above the documented tolerance boundary. Keep printed symbol contact, door swing graphics and automatic placement outside this physical check.
