# bim-pack-openings

An unofficial, opt-in add-on for MutinyBIM. Slice 1 adds door hardware sets, a door hardware schedule and a few
checks on doors. Every example and test uses made-up openings.

- It needs the Architecture add-on (doors, their operation and handing, and the "fire_resistance" rating kind).
  A pack set with Openings but without Architecture is refused up front.
- Its door field "Hardware set (Openings)" (`openings.hardware_set`) holds the id of a hardware-set record saved in
  the model. It is separate from the library's free-text "Hardware set" field (`arch.hardware_set`): library fields
  only reach a field registry when the library bundle is loaded, and free text typed there was never meant to name
  a record, so reading it would raise false "not found" findings.
- It is an out-of-tree add-on built only through the add-on contract, not a proposal to change MutinyBIM itself.

Licence: Apache-2.0 (see LICENSE).
The opening library (`src/library/`) is derived from the owner's own hardware workbook, licensed by its owner under Apache-2.0.

## Versions

A model pins an add-on by id and version, so each version must name one build. The manifest version, the
`package.json` version and the lockfile's entry for this package always match (a test checks this).

- A minor bump (0.x.0, while below 1.0) for any change in what a check decides or reads: a door flagged or cleared
  differently, a rule added, removed or given another severity, a field or record changed, or a saved table read or
  refused differently.
- A patch bump (0.x.y) for message wording, display rounding, documentation or tests only.
- A rule's own `version` also goes up when what it decides changes, so an accepted finding is reviewed again. That is
  separate from the add-on's version.

Every build up to the batch 10 commit `27b3b136` called itself 0.1.0; pin those by commit. 0.2.0 is the first
version under this rule. 0.2.1 changes only messages and display rounding, and adds a read-side guard that the
save check already covers. 0.3.0 (batch 12) adds the door field Designated exit (Openings), the hardware-set field
`egressRestraints` and the rule `openings.egress_single_motion`. No existing rule's `version` moves: on a model that
leaves the new fields blank, every existing rule decides exactly as before, so no accepted finding changes meaning.

0.4.0 (batch 13) answers a logic review of the rules (GPT Pro, P5):
- `openings.rated_door_closing_latching` is retired. It splits into `openings.rated_door_closer`,
  `openings.rated_door_latching` and `openings.rated_door_leaf_closing`.
- `openings.egress_lock_operation` now covers only several operations. The key, tool or special knowledge case is
  `openings.egress_lock_key`.
- A new rule, `openings.door_operation_not_checked`, says when the leaf checks can't run.
- Every finding about a hardware set or a saved table names that record, so these findings get new ids.
- The rules whose decisions or ids changed move up a `version`.
An acceptance recorded under 0.3.0 matches no 0.4.0 finding about a set or table, so those findings come back for review.

0.5.0 (batch 14) answers an independent check of batch 13 (Dot's):
- `openings.hardware_operation_mismatch` is retired. It splits into `openings.pair_hardware_missing` (a pair door with
  no pair hardware) and `openings.pair_hardware_on_single_leaf`, so an acceptance of one can't cover the other when the
  same set is edited in place.
- A pair is one of the seven IFC `DOUBLE_DOOR_*` operations by name. Another name that only starts that way now gets
  `openings.door_operation_not_checked`, not a pair verdict.
- A stored stage plan that is damaged is a stage that can't be read, not the default stage.
- A table missing a required column is refused when it is saved. Rating rows that disagree anywhere in the table stop
  the rating check for every door.
- The rules whose decisions changed move up a `version`.

0.6.0 (batch 15) adds the opening library (below): its tables, its part-number reader, the door fields "Opening
library (Openings)" and one rule per library gate, each version 1. They run only on a door that fills a library
field, so no existing rule decides differently and no rule's `version` moves.

0.7.0 (batch 16) reads 14 weathering sets under their right headers (see the opening library), reads and converts
lengths through `@permitzip/bim-units` (a peer dependency now), and adds
`openings.lib_weathering_state_unrecorded`, version 1. No existing rule reads the moved values differently: the
lost states held text that no gate read as a hold, so no rule's `version` moves.

0.8.0 (batches 18 to 20) collects the changes since 0.7.0:
- A weathering set whose lifecycle is SUSPENDED holds the selection by itself (batch 19), so
  `openings.lib_not_assignable` moves to version 2.
- The Showcase's example tables go in once per model, under fixed ids, and `openingsShowcaseCommands` needs the
  model's `elements` (or `tables: "never"`) (batch 18).
- The script entry points return detached values, and the clear-width sentence never shows numbers that contradict it
  (batch 18; wording only).
- The entry points are add-on reads, and the package exports `addOnPack` (batch 20).

0.9.0 adds `openings.door_swing_plan_overlap`, version 1. The new rule reads furniture and casework, which no existing
rule reads, so no existing rule's `version` moves.

0.10.0 collects four Openings changes. No rule is added and no rule's `version` moves:
- A hardware set that pairs panic or fire exit hardware with `mechanicalLock: key_tool_or_knowledge` is refused when it
  is saved (idea 324; see the exit-hardware section under "Basis and review"). The set's fields are unchanged, and a
  set saved before this still reads.
- `openings.door_rating_handover` (idea 229): selected-door rating handover. It reports the saved rating annotation and
  whether it came from the instance or its type, with the inspection method supplied by the caller or left unknown.
  `openings.door_rating_mismatch` now says whether an unrated door was marked not rated or has no rating written
  (wording only). Existing rating thresholds and rule severities are unchanged.
- `openings.access_gaps` (idea 371, first step; entry point `openings.accessGaps`): the doors with a card reader
  that none of the access levels a script names lets anyone through. It saves nothing, so every door is flagged or
  cleared exactly as before.
- `openings.closure_label` (idea 358; entry point `openings.closureLabel`): a door's rating label and its door
  hardware schedule cells in one shape, whatever way it opens (hinged, rolling, sliding or other). The rating is the
  rating rule's own reading. An operation stored as something other than text (a number or a flag) gives the closure
  `unreadable` and an `unreadable (...)` operation cell, never `hinged`; a door with no operation is still hinged, as
  it draws. The Showcase adds OP-5, a 45 min rolling door in the 1-hour wall. The shape lives in this
  add-on for now; whether it belongs in the add-on contract, so another door add-on can fill it, is an open question.

0.10.1 adds OP-6 to the Showcase: an exit door whose hardware set is the one on the working door of the Showcase's sheet
G-455. Like that door it is left hand reverse. Its deadbolt draws with the latch, so `openings.egress_single_motion` finds nothing. A test works that door's own
formulas and holds the set to them. No rule or field changes.

The read checks supplied level-to-door labels, not live access control. Give it non-personal, non-secret labels, not
accounts, credential IDs, or schedules. The OP-101 example is linked from the `openings.access_gaps` reference topic.

## Loading it in a host (opt-in)

The add-on stays a private, opt-in workspace package: no host installs it by default, and no host file names it. It
reaches a host through the opt-in add-on list from #447 (see `docs/YOUR-FIRST-ADD-ON.md` §5):

1. the host starts with `MUTINYBIM_OPT_IN_ADDONS=bim-pack-openings` (the local tool server, the model server, and the
   script runner's build). The package exports its pack as `addOnPack`. Listing it makes it available, not on: a
   model gets it only by pinning `openings` in its settings, next to the Architecture add-on it needs;
2. for a Showcase, pass the pack to the seed, `createShowcaseDemoModel(id, { optIn: [addOnPack] })`. The seed pins it
   and runs the add-on's `openings.showcase_commands` read on level L1. The commands add one 1-hour wall with three
   made-up doors (`OPENINGS_SHOWCASE_DOORS`: a stair exit, an electrified office door and an exterior door whose
   weathering states are lost), their hardware sets, and sheet OP-101 with the door hardware schedule. 0.9.0 adds
   OP-4 on a short wall 14 m south of the first: a base cabinet in its leaf swing raises the plan-overlap warning,
   and a second cabinet just past its hinge stays clear. 0.10.0 adds OP-5, a 45 min rolling door in the 1-hour wall:
   the rating rule reads it like the hinged doors, and its only finding says pair hardware and leaf closing aren't
   checked, since its operation doesn't say how many leaves it has. 0.10.1 adds OP-6, an exit door with a deadbolt that
   draws with the latch. Sheet OP-101 also gets two notes, one on the rating
   handover read and one on the access-gaps read. Called
   directly, `openingsShowcaseCommands({ levelId, elements })` takes `origin` and `idPrefix` to keep them clear of
   the host's own content. Batch 18: the example rating and exit tables go in once per model, under fixed ids, and
   only for a table type the model has no table of at all. A second Showcase reuses the first one's tables, and a
   project's own tables (any scope or stage) are left to decide; `tables: "never"` adds none;
3. for scripts, `bim_script_reference({ target_add_ons: ["openings"] })` lists the add-on reads below, and a script on
   a pinned model calls them with `ctx.read`. The entry points behind them, with `OPENINGS_SCRIPT_ENTRIES` as their
   reference:

| Entry point | What it does |
| --- | --- |
| `openings.check(input)` | the opening library's gates on a selection typed as codes and requirements |
| `openings.checkDoor(model, doorId)` | the same check on a door of the model, from its library fields; null otherwise |
| `openings.readPart(text)` | a part number or model string, read segment by segment |
| `openings.records(code)` | every library record with a code, in any table |
| `openings.ruleTiers(rules?)` | each rule's tier (life safety first), its "not checked" list and citation slot |
| `openings.sortFindings(findings)` | findings in the safety-first order, each with its tier |
| `openings.doorRatingHandover(model, doors)` | read-only rating handover for selected doors, with rating field provenance and supplied reading method |
| `openings.accessGaps(model, levels)` | the doors whose security type has a card reader, and each one no access level given names |
| `openings.closureLabel(model, doorId)` | a door's rating label and door-schedule cells, the same shape for a hinged or a rolling door; null otherwise |
| `openings.showcaseCommands(options)` | the Showcase sheet's commands (step 2) |

Each entry has a summary, a signature and a worked example; a test runs every example. All are read only.

### Add-on reads and `addOnPack` (batch 20, #447)

The package exports its pack as `addOnPack`, the name a host's opt-in list (`MUTINYBIM_OPT_IN_ADDONS`) loads an add-on
package by. The pack contributes the entry points above as add-on reads (`PACK_READ_POINT`), so a sealed script calls
them with `ctx.read(id, input)` on a model that pins the add-on. Carrying the add-on doesn't switch it on: on a model
that doesn't pin it, `ctx.reads()` doesn't list them. Each read wraps the matching entry point and returns the same
detached values.

| Read | Input | Returns |
| --- | --- | --- |
| `openings.check` | the selection: `doorType`, `frameType`, `hardwareSet`, `securityType`, `weatheringSet`, `finishSet`, `fireRating` (text) and `fire`, `egress`, `accessible`, `electrified`, `securityDevices`, `weathering` (yes/no text or true/false) | the check |
| `openings.check_door` | `{ elementId }` | `{ elementId, check }`; `check` is null, with `why`, for an element that isn't a door or a door that fills no library field |
| `openings.read_part` | `{ text }` | the part reading |
| `openings.records` | `{ code }` | `[{ table, record }]` |
| `openings.rule_tiers` | `{ rules? }` | `{ tiers, rules: [{ rule, tier, notCheckedFor, citation }] }` |
| `openings.sort_findings` | `{ findings }` (as `checks.clashes` gives them) | `{ findings }`, sorted, each with `tier` |
| `openings.door_rating_handover` | `{ doors: [{ elementId, readBy? }] }` (1–200 doors, one row each) | `{ doors }`, with status, annotation, rated duration where known, and reading method |
| `openings.access_gaps` | `{ levels: [{ name, doors }] }` (door ids) | `{ readerDoors, unnamed, unclear, notes }`; `unnamed` lists the card-reader doors no level names |
| `openings.closure_label` | `{ elementId }` | `{ elementId, closure, operation, hostId, rating, schedule }`; `label` is null, with `why`, for an element that isn't a door |
| `openings.showcase_commands` | `{ levelId, idPrefix?, origin?, tables? }` | `{ commands }`, for `ctx.editSteps` or `ctx.edit` |

```ts
// reads: { kinds: ["opening"] }
const door = ctx.read("openings.check_door", { elementId: "op-door-3" });
ctx.report("op-door-3", door);
```

The handover read does not infer a site inspection, issue a compliance verdict, or edit the model. Include
`opening`, `element_type`, and `part_type` in the script's reads, or read the specific door and its type.
Supply `readBy: "geometric"`, `"visual"`, or `"held"` only when known. Omission returns `not_recorded`.
Blank annotation, explicit NR/zero, and held/unreadable are distinct. None is reported as a rated duration.

#### Reading guide: missing door rating vs. explicit "Not rated" (`openings.door_rating_handover`)

A blank rating and an explicit non-rated entry are both unrated, but they point to different next steps. Using the
existing `#994` behavior (`openings.door_rating_handover`, backed by `src/ratings.ts` and `src/rating-handover.ts`),
compare two synthetic doors from the Openings Showcase (`OP-2` and `OP-3`, also used by
[`packages/bim-script/examples/opt-in/openings-door-rating-handover.ts`](../bim-script/examples/opt-in/openings-door-rating-handover.ts)):

- **`op-door-2` (mark `OP-2`) — explicit non-rated entry:** `arch.fire_rating` is saved on the door instance as `"NR"`.
- **`op-door-3` (mark `OP-3`) — missing / blank rating:** no fire rating is saved on the door or its type (absent, `null`, or blank text).

```ts
// reads: { kinds: ["opening", "element_type", "part_type"] }
ctx.report("Door rating handover", ctx.read("openings.door_rating_handover", {
  doors: [
    { elementId: "op-door-2", readBy: "visual" },
    { elementId: "op-door-3" },
  ],
}));
```

Returned handover rows:

```json
{
  "doors": [
    {
      "elementId": "op-door-2",
      "mark": "OP-2",
      "readBy": "visual",
      "status": "explicit_not_rated",
      "rating": null,
      "annotation": { "from": "instance", "key": "arch.fire_rating", "raw": "NR" }
    },
    {
      "elementId": "op-door-3",
      "mark": "OP-3",
      "readBy": "not_recorded",
      "status": "unannotated",
      "rating": null,
      "annotation": null
    }
  ]
}
```

How to read each row:

| Field / outcome | `op-door-2` (`OP-2`) | `op-door-3` (`OP-3`) | What it tells the reader |
| --- | --- | --- | --- |
| `status` | `"explicit_not_rated"` | `"unannotated"` | `OP-2` has an explicit recorded non-rated status; `OP-3` has no rating written and **needs source verification**. |
| `annotation` | `{ from: "instance", key: "arch.fire_rating", raw: "NR" }` | `null` | `from` shows whether the value came from the door (`"instance"`) or an inherited `"type"`. `null` means nothing was written on either. |
| `rating` | `null` | `null` | Unknown or non-rated values are never reported as a `0 h` rated duration. |
| `readBy` | `"visual"` | `"not_recorded"` | Echoes only what the caller supplied (`"geometric"`, `"visual"`, or `"held"`). Omission stays `"not_recorded"`; no site inspection is inferred. |

Notes on `#994` edge cases and boundaries:

- **Recognized explicit non-rated entries vs. `"Not rated"` text:** `src/ratings.ts` classifies `"NR"`, `"non-rated"`,
  `"unrated"`, `"none"`, `"N/A"`, `"NA"`, `"-"`, `0`, and `"0 min"` / `"0 h"` (case-insensitive, trimmed) as
  `status: "explicit_not_rated"`. The literal two-word phrase `"Not rated"` (with a space) is **not** in that token
  list, so saving `"Not rated"` returns `status: "held"` (`reason: "The saved annotation doesn't read as a fire
  rating."`, with `annotation.raw: "Not rated"`) instead of guessing. Record `"NR"` or `"non-rated"` (or `0`) when you
  want an explicit non-rated entry recognized as `explicit_not_rated`, and treat any `held` row as needing review
  (including a door whose inherited `typeId` was omitted from the script's `reads`).
- **Neither row is a wall/door compliance verdict:** `openings.door_rating_handover` does not read host walls, does not
  load a rating table, and never says whether a door passes or fails. Both `explicit_not_rated` and `unannotated` tell
  you only what is recorded on the door (and whether to go check the source documents). Separately, if a host wall is
  rated and a rating table is saved in the model, `openings.door_rating_mismatch` checks both unrated kinds against
  that table while keeping them distinct in its message (`marked not rated ("NR")` vs. `no fire rating written`).

- A bad input (a misspelt field, a value of the wrong type, a blank id) is refused in words, which fails the run with
  them.
- A read sees only what the script's reads bring. An element outside them is absent from the model the read gets, and
  a read can't tell that from an element that doesn't exist, so `check_door` refuses an absent id naming both: add
  "opening" to `reads.kinds` (or the id to `reads.ids`), or there's no such element. `showcase_commands` does the same
  for a level (`reads.levels`).
- `access_gaps` needs every door, since a card-reader door it can't see is exactly what it looks for: a script whose
  reads leave out "opening" is refused. The access levels are the script's own input; nothing is saved. A door has a
  card reader when the opening library's "Reader" column for its security type starts with "Yes"; one that starts
  with "No" has none, and anything else (project-specific, TBD, a code the library doesn't hold) is listed as
  `unclear`, never guessed. A door that names no security type isn't counted as a reader door.
- `showcase_commands` keeps the once-per-model rule for the example tables, which reads the model's catalog records.
  When it can see none (the script's reads leave out "service_catalog", or the model has none), it refuses rather
  than guess. `tables: "add"` says the model has no rating or exit table, and adds both; `tables: "never"` adds none.

`__tests__/opt-in-host.test.ts` runs this route with no host file changed: the Showcase seed with and without the
pack, and a local tool server started with and without the list, on a model that pins the add-on and one that
doesn't.

## Basis and review

Slice 1 reads only rating tables saved in the model (and, for exit doors, exit tables). It ships no rating or exit
numbers of its own, and its test tables use invented values that match no code.

Which table applies follows the kernel's rule: a table applies at the model's current stage when it names no stages
or names that one, and the project's tables beat the firm's. Two rules are the add-on's own. A saved table of the
winning scope that can't be read stops the check; it is never passed over for another table. And two tables that
apply at once stop it too. A cell means what its column's unit says: rating columns are in hours or minutes, and the
exit width and deduction columns are in any length unit that `@permitzip/bim-units` knows (mm, cm, m, in, ft, yd and
the rest, in any of its spellings), converted by bim-units (batch 16). A table in any other unit is refused when it is
saved.

Batch 13 changed four things about tables, and batch 14 three more (below them):
- **Every row is checked when a table is saved,** not only the row a door uses. Every rating row's minimum door rating
  must be a number of 0 or more. Every exit row's clear width must be a length of 0 or more, and its
  `swing_with_egress` must be 0 or 1. A stored table that skips the save check is re-read with the same check, so the
  check stops.
- **A current stage that can't be read stops the check** when any saved table names stages, since which one applies
  can't be known. Before, it read as "every table applies". With no staged table, the stage can't matter and the
  check runs.
- **Matching rating rows must agree, whatever their order.** When several rows match a wall, every minimum must read,
  and the rows agree when the largest is within 0.000001 h of the smallest. The requirement is the largest of them.
- **Exit rows for one occupant count must agree anywhere in the table,** not only at the row a door uses. A table
  whose rows for some count differ, in width, swing or deduction, stops the exit check for every door, and the finding
  names the smallest such count. An exact duplicate is fine. This was found by an independent check of the rules.
- **Batch 14: required columns are checked when a table is saved.** A rating table needs `wall_rating_hr` and
  `min_door_rating_hr`; an exit table needs `min_occupants`, `min_clear_width_mm` and `swing_with_egress`. A stored
  table missing one stops the check, as before.
- **Batch 14: rating rows for one wall rating must agree anywhere in the table,** not only for the walls doors are in.
  A table whose rows for some wall rating disagree stops the rating check for every door, and the finding names the
  smallest such wall rating. Agreement uses the same tolerance as a door's own rows.
- **Batch 14: a damaged stage plan can't be read.** A stage plan that is stored but doesn't read is treated like a
  current stage that can't be read, so it stops the check when a table names stages. It used to read as the default
  list's first stage.

**Tolerances.** Comparisons allow 0.000001 of their unit, so they don't fail on arithmetic noise:
- a door rated within 0.000001 h below its minimum passes;
- a clear width within 0.000001 mm below the table's passes;
- a wall rating matches a row within 0.000001 h.

What a message shows is rounded separately; see `openings.exit_clear_width`. Occupant counts are compared exactly.

**A table no door can meet.** The add-on doesn't tell a table that no door can meet from a deliberate prohibition. A
rating table can ask for a minimum above the highest level of the loaded rating kind. For example, with a kind that
tops out at 4 hours, a table can ask for 5. Then:
- a door rated at the kind's maximum gets `openings.door_rating_mismatch`;
- a door rated at the table's minimum gets `openings.door_rating_unreadable`, because the add-on reads that rating as
  implausible.

If a door gets both in turn, check the table.

**Accepting a finding.** A finding's id is its rule plus the sorted ids of the elements it names, and an acceptance
covers that id.
- One claim per rule: a finding that changes what it claims changes rule.
- A finding about a hardware set names the set's record.
- A finding about a saved table names that table's record.

So moving a door to another set or table, renaming one, or changing what the finding claims gives a new id, which no
earlier acceptance covers.

An edit that keeps the same claim, record and door keeps the id, even if it changes the detail. Examples: a deeper
width shortfall, another restraint added to the same set, or a stage change that raises the minimum the same table
record gives. Catching those needs a fingerprint of what was reviewed,
which the host doesn't keep. It is listed as an engine ask, not built here.

Each check, and what it rests on:

- `openings.door_rating_mismatch` (error): the door's fire rating is below the minimum that the one rating table saved
  in this model gives for its host wall's rating. The basis is that table, whoever saved it. The finding names the
  door, the wall and the table's record. An unrated door says which kind it is: marked not rated (a value such as
  NR, 0 or "non-rated" is written, and the message quotes it) or no fire rating written at all. The first is a
  decision someone wrote down; the second is a question nobody has answered yet.
- `openings.rating_not_checked` (info): the rating check couldn't run, and the finding says why: no rating kind
  loaded, a missing host, a wall rating that doesn't read, no table, tables saved only for other stages, a current stage
  that can't be read while a table names stages, more than one table, no row, rows for the wall that disagree, or a
  table with a problem. It never guesses.
- `openings.door_rating_unreadable` (warning): the door's rating text doesn't read as a time, or reads as an hour count
  no rating reaches ("90" is read as 90 hours).
- `openings.rated_door_closer` (error): flags a door that is rated, or sits in a rated wall, when its hardware set
  records no closing device.
- `openings.rated_door_latching` (error): flags such a door when its hardware set records no latching. A set with
  neither raises both rules, one claim each.
- `openings.rated_door_leaf_closing` (error): flags such a door that is a pair, with a closer, whose set's
  `closingLeaves` is `active_leaf_only`, because the other leaf wouldn't close. A set that doesn't say isn't flagged.
  These three were one rule, `openings.rated_door_closing_latching`, before batch 13.
- `openings.rated_door_hold_open` (error): flags such a door when its hardware set's hold-open is `mechanical`. A
  hold-open recorded as releasing on a fire or smoke signal isn't flagged.

Every finding about a hardware set names the door and the set's record (batch 13).
- `openings.hardware_set_missing` (warning): flags a door that names no hardware set saved in the model, once the
  model has any. A door names a set only by its id exactly as saved: another letter case, or spaces at the ends,
  match nothing, and the finding gives the saved spelling. Renaming a set follows onto the doors that name it
  exactly. A rename that only changes letter case doesn't reach the doors, so they are then flagged.
- `openings.hardware_handing_mismatch` (warning): flags a handed hardware set that differs from the door's handing,
  as the schedule shows it. A door that stores no handing takes it from its operation and swing side. A stored
  handing that isn't text, or is text that isn't LH, RH, LHR or RHR, isn't checked: the finding says it can't be read.
- `openings.pair_hardware_missing` (warning): flags a pair door whose hardware set records no pair hardware. The seven
  IFC `DOUBLE_DOOR_*` operations count as pairs, by name.
- `openings.pair_hardware_on_single_leaf` (warning): flags pair hardware recorded for a single-leaf door. A door with no
  operation (absent or blank) is a single leaf. An operation stored as something other than text isn't one.
  These two were one rule, `openings.hardware_operation_mismatch`, before batch 14.
- `openings.door_operation_not_checked` (info): on a door with a readable hardware set, says that pair hardware and
  per-leaf closing aren't checked. It fires when the door's operation isn't text, or is text that doesn't say how many
  leaves the door has, such as USERDEFINED, or a made-up name that starts `DOUBLE_DOOR_`.

Exit doors are doors the designer marks "Designated exit (Openings)": Yes (`openings.egress_door`, batch 12). A
door marked No isn't an exit door. A door left blank is an exit door when the designer has supplied the occupant load
it serves ("Occupant load served (Openings)"), as before batch 12, so existing models are checked as they were. The
door hardware schedule shows the designation as EXIT. Their egress direction ("Egress direction (Openings)") is given in the same terms as the door's swing:
INWARD or OUTWARD. The minimum clear width, and whether the door must swing with egress, come from the one exit table
saved in the model, using the row for the door's occupant count.

- `openings.exit_swing_direction` (error): when the exit table's row for the door's occupant count says it must swing
  with egress, flags a door that swings one way against its egress direction. A door that swings both ways isn't
  flagged. The finding names the door and the exit table's record.
- `openings.exit_clear_width` (error): flags a door whose clear width is under the exit table's clear width for its
  occupant count. The finding names the door and the exit table's record. The clear width is the opening's nominal
  width, less the row's deduction when the table has the
  optional `clear_width_deduction_mm` column. That column is in a length unit and is converted like the width column.
  A cell that isn't a number, or is negative, is refused when the table is saved, as is a width or deduction too
  large to convert to millimetres. Without the column, the nominal width is used.
  The finding says how far short the door is. The widths the door has are rounded down, and the width it needs and
  the deduction are rounded up, so nothing shown reads as a pass; a shortfall under 1 mm (or 1/16") is given to
  0.1 mm (or 0.001"). A deduction that takes the whole width reads "0 mm clear (the … deduction exceeds the …
  width)". A nominal width that isn't a length above 0 isn't checked; `openings.exit_not_checked` says so. The kernel's
  element reader takes any number for a width (`bim-kernel/src/elements/read.ts:67`).
- `openings.exit_not_checked` (info): the exit check couldn't run, and the finding says why: a designation that
  isn't Yes or No (the lock rules still run on such a door), a door marked Yes with no occupant load (the lock rules
  run; width and swing can't), a door marked No that has an occupant load, a load that isn't a number, no table, tables
  saved only for other stages, a current stage that can't be read while a table names stages, more than one table, no
  row, a table problem, a width that isn't a length above 0, no egress direction, a door that doesn't swing, an
  operation that isn't text or doesn't say how the door moves (such as USERDEFINED), or a pair whose leaves swing
  opposite ways.

An exit door's hardware set can also record an electrified lock. `electrifiedLock` is `none`, `fail_safe` (unlocked
without power) or `fail_secure` (locked without power). `egressSide` says whether that lock leaves the side people
leave from `free`, or keeps it `held_when_locked`. A set with an electrified lock needs `egressSide`. The check tries
the lock in each of its four states: power on or off, secured or released.

- `openings.egress_blocked` (error): flags an exit door whose fail-secure electrified lock holds the egress side, and
  names the states, of those modelled, in which people can't get out in one motion: while secured, and whenever power
  is lost.
- `openings.egress_held_fail_safe` (warning): flags an exit door whose fail-safe electrified lock holds the egress
  side. It blocks egress while powered and secured. The add-on doesn't model release paths, so this case is flagged
  as a warning until releases are modelled: a release may free it. Once release paths are modelled, a door with a
  release will read as "not checked" or clean. It is a rule of its own, not a softer egress_blocked, so accepting
  the warning on a door can't hide the error if its set later changes to fail-secure. A door raises one of the two
  at most.

A hardware set can also record a lock that isn't electrified, as `mechanicalLock`: `none`, `one_operation` (one
operation opens it from the egress side even when it's locked), `several_operations` (for example a bolt and a latch
that aren't interconnected) or `key_tool_or_knowledge` (the egress side needs a key, a tool or special knowledge).
Such a lock has no fail state, since a fail state belongs only to an electrified lock, and power doesn't change it.

A set that contradicts itself is refused when it is saved: `panic_hardware` or `fire_exit_hardware` latching opens
the egress side with one push, so it can't be saved with `mechanicalLock: key_tool_or_knowledge`. The refusal says to
set the lock to `none` or `one_operation`, or to pick another latching. A set stored before this check still reads,
and `openings.egress_lock_key` still flags the exit doors that name it. Other contradictions (a hold-open with no
closer, an electrified lock with no power) are not checked when a set is saved yet.

- `openings.egress_lock_operation` (error): flags an exit door whose lock, once locked, takes more than one operation
  to exit.
- `openings.egress_lock_key` (error): flags an exit door whose lock, once locked, needs a key, a tool or special
  knowledge on the egress side. It was part of `openings.egress_lock_operation` before batch 13, so an acceptance of
  one case covered the other.

A door with an electrified lock that also holds the egress side raises `openings.egress_blocked` or
`openings.egress_held_fail_safe` as well, one claim each.

A hardware set can also list its passive restraints on the egress side besides the latch, as `egressRestraints`: up
to four, each with the designer's own label (24 characters at most, each label once) and how it opens, `with_latch`
(the latch's own motion opens it) or `separate` (it takes an operation of its own). A restraint can open with the
latch only on a set with latching. The hardware-set form shows the list as EGRESS RESTRAINTS. No device list is
kept: a restraint is only a label and how it opens.

- `openings.egress_single_motion` (error): flags an exit door whose passive hardware takes more than one operation to
  exit: the latch, if the set has latching, is one, and each restraint that opens separately adds one. A set whose
  `mechanicalLock` already says it takes more than one operation, or a key, is `openings.egress_lock_operation`'s or
  `openings.egress_lock_key`'s claim, so the door gets one finding. The finding names the door and the set's record, so its id changes when the
  door names another set or the set is renamed: an acceptance of one set never covers another. An edit inside the
  same set that still needs more than one operation keeps the id (see "Accepting a finding").

### A door swing that overlaps furniture in plan

- `openings.door_swing_plan_overlap` (warning): flags a door whose leaf swing overlaps furniture or casework on its
  level, in plan. Height is not checked, and the finding says so. The
  swing checked is the one the plan draws: the leaf is hinged at the jamb on the side the door opens to, as wide as the
  clear opening, and turns a quarter turn; both sides for a double-acting door, half leaves for a pair, the active
  leaf of a swing-and-fixed door. A piece that only touches the leaf's open position isn't flagged. The finding names
  the door and the piece.
- Height not checked: a component keeps no height or base offset, so a wall-hung cabinet above the door head is
  flagged just like a floor cabinet in the leaf's way (a test pins this). It stays a plan-overlap warning until the
  model can say how high a piece sits.
- Not assessed: doors that slide, fold, lift, roll or revolve; a pair whose leaves swing opposite ways (which leaf
  goes which way isn't stored); and an operation that doesn't read or doesn't say how the door moves. Runs, parts and
  walls in the swing are left to the clash rules.
- It reads the plan around a door, not the door's data, so it is listed apart from the door rules
  (`LAYOUT_RULE_IDS`).

### The opening library (batch 15)

The opening library is drawn from the owner's Batch 41 hardware workbook, read only. It holds every record of the
workbook's door types, frame types, hardware sets, security types, weathering sets, finish sets, security options,
performance sets, application sets, dimension variants, frame installation options, hardware families, products and
component families with their lines per record, plus its register of manufacturer models and its office function
matrix. Project-specific records come in with the generic ones. Each record keeps every filled column: the ones the
checks read as named fields, the rest in `details`, keyed by the workbook's column name. Left out: the provenance
columns that point at the workbook's source files. Manufacturer and model strings are kept exactly as the workbook
writes them, never corrected, with the workbook's mark on each product claim (`workbook-reference-unverified`,
`not-an-exact-product-reference` or `generic-basis-not-a-named-product`): none is a verified product.

One correction is made on reading. In 14 weathering sets (the interior, hollow-metal, aluminum and special-exposure
engineering parents, `WT-INT-SMOKE` through `WT-PEST`), the workbook's cells from Meeting-Stile Seals on sit one column
late, and 11 of them hold one more value with no header after Opening Force. The library puts each value back under its
header and keeps the extra one in `details` as the "Unheaded workbook column (after Opening Force)". A value that the
shift pushed past the last column is lost from the workbook's reading, and stays blank: the procurement state of the
three interior sets, and the assignment and procurement states of the other 11. The older columns of these rows, Drip
to Field Verification, repeat cells of the late block and are left out; threshold and bottom take the Bottom Type.

An opening chains a door type, a frame type, a library hardware set (`openings.library_set`, not the hardware-set
record that `openings.hardware_set` names), a security type, a weathering set and a finish set. Each owns component
lines with a quantity per opening, counted as base, conditional, option, blocked, excluded or unresolved. Six
requirements are Yes, No or Unknown: fire, egress, accessibility, electrification, security devices and weathering.
Left blank, a requirement is unknown, never a no. Codes are read as the workbook reads them: spaces at the ends
dropped, letters in upper case.

Each gate of the workbook's rules is one rule here, at one of three levels:
- hold (error): a contradiction, a code the library doesn't have, or a record whose status holds it;
- unknown (info): something the check needs isn't known, so it doesn't decide (a "not checked"). It stays info, so
  pass and fail don't change, and it carries the tier of the checks it can't decide (see "Tiers");
- review (warning): the library can't approve it; a person must, and can accept the finding.

There is no pass. A rated or tested parent (the fire-rated door and frame evidence parents, the stainless acoustic
types, the ballistic placeholders) can't be assigned as approved: its own status holds it. Security types are offered
as options only. End-of-line security devices (contacts, readers, second credentials, the one added device)
are out of scope: each security type keeps their roles (contact, reader, second credential, REX) with the workbook's
answer, and a device's model, location, offset or mounting dimension is a generic "security device — out of scope"
plate. So are the four device components (`DEVICE-PLATE-*`). The hardware interface stays as the workbook has it:
electrified lock, lock model, transfer and cables, boxes, conduit, wiring, service loops and power.

- `openings.lib_set_unknown` (error, workbook B41-001): the door names no library hardware set, or one the library doesn't have.
- `openings.lib_door_type_missing` (info, workbook B41-002): no door type, so construction and preparation aren't checked.
- `openings.lib_door_type_unknown` (error, workbook B41-003): a door type the library doesn't have.
- `openings.lib_frame_type_missing` (info, workbook B41-004): no frame type.
- `openings.lib_frame_type_unknown` (error, workbook B41-005): a frame type the library doesn't have.
- `openings.lib_security_type_missing` (info, workbook B41-006): no security type. SEC-NONE records a reviewed choice of none.
- `openings.lib_security_type_unknown` (error, workbook B41-007): a security type the library doesn't have.
- `openings.lib_weathering_set_unknown` (error, workbook B41-008): a weathering set the library doesn't have.
- `openings.lib_finish_set_unknown` (error, workbook B41-008): a finish set the library doesn't have.
- `openings.lib_requirement_unknown` (info, workbook B41-011): one or more of the six requirements is unknown (blank counts as unknown).
- `openings.lib_set_unmapped` (error, workbook B41-013): the library set has no component lines. A blank list isn't an empty set.
- `openings.lib_quantity_unknown` (error, workbook B41-014): a component line has no quantity; its total is withheld. No kept line lacks one today.
- `openings.lib_component_overlap` (error, workbook B41-015): two of the opening's records supply the same component; its quantity is withheld. No kept pair does today.
- `openings.lib_product_open` (warning, workbook B41-016): component lines leave manufacturer, model or finish open.
- `openings.lib_f15_conflict` (error, workbook B41-019): the library set names L9485 as its F15 lock, which the workbook doesn't accept.
- `openings.lib_model_conflict` (error, workbook B41-020): a model the selection names is marked as a conflict in the workbook's model register. It is never corrected silently.
- `openings.lib_model_not_orderable` (error, workbook B41-021): a model the selection names is a basis in the register, not an orderable model.
- `openings.lib_legacy_closer` (warning, workbook B41-022): a legacy 4041 or 4041LP closer is kept; no 4040XP replacement is established.
- `openings.lib_not_assignable` (error, workbook B41-023): a selected record's own status holds it: blocked, suspended, non-assignable (the rated evidence parents and the ballistic placeholders) or non-procurement. A weathering set whose lifecycle is SUSPENDED is held too, whatever its assignment and procurement say (version 2, batch 19).
- `openings.lib_weathering_state_unrecorded` (info, workbook B41-023): a selected weathering set whose assignment or procurement state is lost, because its workbook row runs past the last column (see the library notes), so assignability isn't checked.
- `openings.lib_transfer_ep10c` (error, workbook B41-024): an EP10C transfer stays unresolved, never rewritten as EPT10C.
- `openings.lib_scramble_stop` (error, workbook B41-025): SEC-G-SCRAMBLE or ABLOY 8810100000 is on STOP.
- `openings.lib_electrified_contradiction` (error, workbook B41-026): the opening says not electrified, but its records name an electrified lock, strike or transfer.
- `openings.lib_electrified_no_actuator` (info, workbook B41-027): the opening needs electrification, but no record names an electrified lock or strike. A reader or panic label doesn't.
- `openings.lib_security_devices_none` (error, workbook B41-028): the opening needs security devices, but its security type is SEC-NONE.
- `openings.lib_set_not_default` (warning, workbook B41-029): the library set differs from the security type's default set.
- `openings.lib_electrified_review` (warning, workbook B41-030): an electrified or controlled opening: products, power, fail states, wiring and fire response need review.
- `openings.lib_fire_door_not_rated` (error, workbook B41-031): the opening needs a fire rating, but its door type is non-rated. A schedule rating can't change the type.
- `openings.lib_fire_assembly_review` (warning, workbook B41-032): a fire-rated opening needs one complete listed assembly; a parent, a label or a panic device isn't enough.
- `openings.lib_fire_closer_unknown` (info, workbook B41-033): a fire-rated opening whose library set declares no closer model.
- `openings.lib_fire_smoke_review` (warning, workbook B41-034): a fire rating doesn't make it a smoke door.
- `openings.lib_egress_review` (warning, workbook B41-035): an egress opening's operation needs review. REX, credentials or software don't replace mechanical egress.
- `openings.lib_accessible_review` (warning, workbook B41-036): an accessible opening needs sourced criteria and installed checks; the library holds no limits.
- `openings.lib_weathering_set_missing` (info, workbook B41-037): the opening needs weathering but names no weathering set.
- `openings.lib_weathering_review` (warning, workbook B41-038): weathering needs exposure, fit, threshold, seals and drainage review.
- `openings.lib_conditional_review` (warning, workbook B41-039): component lines that are conditional, optional or unclassed: allowances until resolved.
- `openings.lib_compatibility_review` (warning, workbook B41-040): door, frame and hardware fit together only by review for this opening.
- `openings.lib_fire_rating_missing` (info, workbook B41-042): the opening needs a fire rating, but the rating it needs isn't recorded.

Gates not ported: the jurisdiction and code-edition gates (B41-009, 010, 041) and the opening quantity (012), which
the model doesn't carry, and the source-coverage gates (017, 018). Every other gate is ported.

**The part-number reader** (`readPart`) splits a model string into segments (series, function, suffix, trim, finish,
and models it knows whole) and writes the paragraph: what each segment means, and what the workbook leaves open
about it. "ND50PD RHO 626" reads as the ND series (Grade 1 cylindrical), the office function (ANSI/BHMA F82 basis),
the office standard's cylindrical trim and finish 626, satin chrome. Roles come from where a segment sits; meanings
come only from the workbook: its office hardware standard, its office function matrix, its hardware sets'
lock-function and finish columns, its model register and its product-coverage notes. A segment the workbook doesn't
explain is named as unread, never guessed: across the library that is 06, CON, LDW and NRP. Where two sheets
disagree (the P suffix: left open by the coverage notes, a conventional cylinder by the F07 storeroom set), both are said. `setsByFunction` groups the
library's hardware sets by ANSI/BHMA function.

### Tiers (proposed, batch 22)

Every rule also has a tier, kept in one table (`src/tiers.ts`): life safety, code, coordination or cosmetic. The tier
says what goes wrong in the building if the finding is real and ignored. **The tiers are proposed until the add-on's
practitioner confirms them;** a correction is an edit to that table, and to the test that freezes every tier.
- A tier changes no severity, finding id, rule version, pass or fail. The engine and the editor still order and count
  findings by severity.
- A "not checked" rule (every info rule, plus `openings.door_rating_unreadable` and `openings.hardware_set_missing`)
  keeps its severity and carries the worst tier of the checks it stands for: the rules that go silent where it fires.
  A test keeps the two together.
- Known hole: when the model holds no hardware-set records, `openings.hardware_set_missing` is unavailable, so no
  life-safety "not checked" appears and the closing and egress-lock rules return without a finding.
- `compareFindings` and `sortFindings` order findings worst tier first, then errors, then "not checked", then
  warnings, so an undecided life-safety finding comes before every warning.
- Each rule has a citation slot: code, edition and clause, empty until the practitioner adds them, and a note that
  names only the kind of clause. The add-on ships no code text.

These checks are a drafting aid, not a code finding. The project team decides what the project's rules are and
saves the table that encodes them.

Open trade questions for slice 2:

1. Should panic hardware fail closing and latching on a rated door? Slice 1 counts it as latching.
2. A later rule for rated pairs that use flush bolts.
3. Closers per leaf on pairs: a set can now say whether a pair closes each leaf. Should a rated pair whose set
   doesn't say be flagged too?
4. Smoke-barrier doors, which come later.
5. Clear-width deductions: the exit table can now carry one per row. Who sets the values, and should a hardware
   set's projection supply them instead?
