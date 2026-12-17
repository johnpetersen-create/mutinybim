# Station 9 benchmark

A real building as an answer key. Station 9 is a two-storey, five-bay fire hall from a public City of Winnipeg tender (543-2022B). It was modelled in MutinyBIM from the tender drawings and specifications, and is published as open data.

The benchmark checks MutinyBIM's outputs two ways:

- **against the input model**: does the result agree with this model? The checks cover the export's digest and element counts, one boundary record per model space with a floor, opening references that are real openings, the bay found by its model id with its scheduled door set, and the bay's closure. A result made for another model, or one with records missing, fails them. They don't recompute geometry, and no file check can tell a copied correct result from a computed one;
- **against printed schedule values** (`answers.json`): each schedule answer cites its sheet and mark. The gross-area anchor (`bay.exteriorWallGross`) is the engine's own figure, and its entry says so.

```bash
node node_modules/tsx/dist/cli.mjs benchmarks/station-9/run.mts            # fast tier
node node_modules/tsx/dist/cli.mjs benchmarks/station-9/run.mts --json out.json
node node_modules/tsx/dist/cli.mjs benchmarks/station-9/run.mts --output envelope.json   # check someone else's result
node node_modules/tsx/dist/cli.mjs benchmarks/station-9/run.mts --ci       # ids, outcomes and totals only
node node_modules/tsx/dist/cli.mjs benchmarks/station-9/run.mts --write-output envelope.json   # save the engine's result
python3 benchmarks/station-9/test-mutations.py                              # the runner's own mutation tests
```

The first command takes about 1.3 s wall time on a fanless laptop (ran, 3 runs, 3 Dec 2026, rechecked at the PR head), most of it Node and TypeScript start-up. The total the runner prints (under 100 ms) counts only the work after its modules load: it leaves out process start, and `npm ci` (once) is not included in either figure.

The runner prints how many checks executed and stops with exit 3 if none did. `--tier` takes `fast` (default), `heavy` or `all`; any other value is a setup error. `--ci` prints one `id OUTCOME` line per check and the totals, with no marks or values; with `--json` the file then holds ids and outcomes only.

## Try it in your browser

[![Open In Colab](https://colab.research.google.com/assets/colab-badge.svg)](https://colab.research.google.com/github/permitzip/mutinybim/blob/main/benchmarks/station-9/station9-in-your-browser.ipynb)

`station9-in-your-browser.ipynb` is an introduction for newcomers that needs no install. It runs on a free Colab runtime in a few minutes: setup (mostly `npm ci`), the fast tier, breaking a copy of the answer key and watching the gate catch it, the EnergyPlus heavy tier, and a before-and-after of the #433 fix (1 of 5 bay doors and 19,326 W before #435, 5 of 5 and 22,382 W after), with the old answer key run against today's engine to show exit 2. It runs `main`, checks that it contains #435, records the commit it ran, and never edits the committed files. Its figures are labelled ran, read or design.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | Every check passed, or failed exactly as recorded in `answers.json` |
| 1 | A check that should pass failed |
| 2 | A recorded known gap now passes: close it in `answers.json` |
| 3 | Setup error: export missing or sha256 mismatch, an unknown, repeated or valueless flag, `answers.json` unreadable or out of step with the runner's check registry, a tolerance that isn't a positive number, a report path that is an input, no check executed, or the engine threw |

Known gaps are expected failures (`XFAIL`) with a link. They track progress without blocking merges. When a fix lands they turn into `XPASS` and exit 2, so the answer key gets updated in the same PR. A known gap is accepted only with its recorded symptom; a worse or different failure of the same check is an ordinary `FAIL`. No gap is open today: the one this benchmark shipped with (the bay doors, #433) closed when #435 merged.

**Check registry.** `run.mts` keeps the list of check ids, their tiers and statuses, and which ids may be known gaps. `answers.json` must match it: dropping, duplicating, retiering or parking a check, or marking a new known gap, takes a change to both files in one reviewed commit.

## What each check proves

Labels: **ran** means the check runs MutinyBIM code on every run. **read** means the expected value was read from a tender sheet by a person or an agent and is cited, but this folder does not re-read the sheet. **design** means it is described here and not run.

### Fast tier (every PR)

| Check | Proves | Expected value | Label |
|---|---|---|---|
| `export.integrity` | The model file is the one the answers were written for: sha256, element count, kind counts | `answers.json` → `export` | ran |
| `cross.spaces` | Every model space has exactly one boundary record, and the result's kind counts (if it carries them) match the model | the model | ran |
| `cross.floors` | Every space boundary has a floor surface | the model | ran |
| `cross.openings` | Every envelope sub-surface points at an opening that exists in the model | the model | ran |
| `cross.issues` | Every opening-geometry issue points at a real element | the model | ran |
| `bay.watertight` | The apparatus bay (room 117) closes: watertight, closure flux about 0, floor and roof present | the model | ran |
| `bay.door-sizes` | The bay doors carry the scheduled marks and 4,267 × 4,267 mm nominal size: exactly one opening per mark, one answer row per door, no repeated mark, and as many rows as `bay.doors.count` (5) | A101-R0, 3/A301-R1, spec 08 06 10 door schedule | ran, values read |
| `bay.doors-in-envelope` | All the bay doors (`bay.doors.count`) reach the bay's exterior wall faces | D1117-A to E | ran (Mac, main at `1aaf6e0a`): 5 of 5. A known gap until #435 |
| `bay.door-host-placement` | Each of the five doors is on its saved exterior wall, with the right analytical parent and four vertices at the expected opening position, listed round the outline. A same-count swap or shift fails, and so do the right corners in a crossed order. | Pinned model wall axes, opening centres and bay level; published scheduled width and height | ran |
| `bay.net-wall-area` | Bay exterior net wall area = gross less the five scheduled door areas (91.04 m²). The gross comes from `answers.json` (`bay.exteriorWallGross`, 189.95 m², the engine's own figure at `43d4e911`), not from the result under test; a result whose gross differs from it is invalid | door schedule sizes | ran (Mac, main at `1aaf6e0a`): 98.92 m² = 189.95 − 91.04. A known gap until #435 |
| `m7.erv-airflow` | ERV-1 and ERV-2 in the model carry M7.1's outdoor airflow (1,600 and 950 cfm) | M7.1-R0, ERV-1, ERV-2 | ran, values read |
| `m7.erv-leaving-air` | The psychrometrics ERV op gives M7.1's scheduled winter leaving-air temperature (12 °C, ±0.5 °C) from its −40 °C outdoor air and 85 % sensible / 70 % latent efficiency | M7.1-R0, ERV-1, ERV-2, winter performance columns | ran, values read |
| `m7.load-table` | Zone loads and heat-pump capacities against the M7.1 heat-pump schedule | M7.1-R0, HP-1 to HP-13 | design (`TODO`) |

**Checking someone else's result (`--output`).** The file must carry `kinds` (counts), a non-empty `boundaries.spaces`, and an `audit.openingGeometryIssues` array. Every surface category must be one of the engine's nine, and every element id a string. A file that breaks any of these prints `OUTPUT INVALID` and exits 1. Areas and closure flux must be numbers (not numeric strings), and `watertight` must be a boolean. Each surface needs an id unique within its space, and an opening may appear only once on a given surface. Floors are `floor_ground`, `floor_interior` or `floor_exterior`. Issue ids must name openings. The bay is found by its model space id, and only that record may carry room number 117.

An opening may appear on more than one face when it is clipped at a collinear wall join. The supported split has distinct fragment and host ids, vertical rectangles in one plane, a shared sill and head, and adjoining spans that neither overlap nor leave a gap. The checker uses the actual vertices in millimetres and a 0.01 mm comparison tolerance. Each fragment must fit its own rectangular interior or exterior wall face. Adjacent faces must meet at the same seam as their fragments. Non-rectangular splits are outside this fixture check. A copied fragment cannot pass just by changing its id. The separate `bay.door-host-placement` check still requires each of the five scheduled bay doors to have one piece: the generic allowance does not change the saved placement facts.

**Mutation tests.** `test-mutations.py` runs the runner on copies of its inputs, one change at a time (52 cases), and checks the outcome and, for setup and invalid-output cases, the reason. Cases cover incomplete door evidence, a shifted gross, malformed or numeric-string output, an opening repeated on one surface or a surface record copied within a space (the genuine two-piece GV007 window and its rotated replay pass; gaps, overlaps, mismatched, overlapping or non-wall hosts and incomplete fragment geometry do not), a moved or doubled bay number, an inherited-property issue id, the #433 symptom coming back, same-count bay door swaps and shifts, door corners listed in a crossed order (while a loop that starts at another corner or runs backwards still passes), a wrong analytical wall reference, a geometrically valid split of a scheduled bay door, a net area that deducts the wrong doors, a failed ERV op, a moved ERV answer, edits to the check list, bad flags and tolerances, unreadable answers, a report aimed at an input, a wrong export sha and `--ci` leaking a mark. The method follows two outside reviews of this folder.

The four `cross.*` checks come from "the gate that passed a fake": two fake result files once passed a counts-only gate, because the counts were in the brief. Checked against the model, they fail on all four (`--output` reproduces that).

The ERV leaving-air check's exhaust state (21 °C, 30 % RH) is our input, not the schedule's: M7.1 doesn't print one. With it the op gives 11.85 °C against the scheduled 12 °C, so the check tests the op against the schedule under that assumption.

### Known gaps

None open. **Closed: bay doors on collinear walls (`bay.doors-in-envelope`, `bay.net-wall-area`), #433.** The bay's south wall is five drawn walls on one line. Before #435 the analytical boundary made one face of them and the doors hosted on four of the walls dropped: 1 of 5 doors in the envelope, and a net wall area of gross less one door. #435 (subdivide drawn wall faces at collinear joins) merged as `1aaf6e0a`; on main both checks pass. If the old symptom comes back it is now an ordinary regression (`FAIL`, exit 1), and `test-mutations.py` has a case for it. Context on #335.

### Heavy tier (nightly or by label; not run by `run.mts`)

Each heavy job has its own folder, runner and `expected.json`.

| Check | What it does | Status |
|---|---|---|
| `heavy.chain-rebuild` ([`heavy/chain/`](heavy/chain/)) | Rebuilds the model from its public script chain, runs each step a second time, and compares every element with the public export | runnable. 28 of the 30 steps are public (two are left out: security, Division 08 rulings); ran on the Mac at `e2fb6211` with the d01 fix, 6 Dec 2026, in about 25 s; re-pinned on Windows, 11 Dec 2026, from `6706f257` to `da7979ad`, and the same on main at `d6c8f8a9`, 12 Dec 2026: 6,413 elements, 0 differences beyond the documented reference form and the 205 elements three listed engine changes build differently (#505, #537, #788); on `43d4e911` it matched the export's 6,417 exactly |
| `heavy.five-door-energyplus` ([`heavy/energyplus/`](heavy/energyplus/)) | Compiles the export to epJSON, counts the bay doors in it, and sizes every zone with the pinned EnergyPlus 26.1 (`-D`) | runnable. The compile and its checks ran on the Mac (`--dry-run`); the full job needs Linux x86_64, and `colab-first-run.ipynb` runs it on Colab. On main at `1aaf6e0a` the compile gives 55 zones, 414 / 133 / 78 and 5 of 5 bay doors in the epJSON (ran, Mac, `--dry-run`). On main the job gives 5 of 5 doors, 55 of 55 zones sized, one severe error (a 10 mm sliver wall in room 107) and a bay heating load of 22,382 W (ran, Colab T4, 4 Dec 2026); before #435 it was 1 of 5 doors and 19,326 W, kept under `beforeFix`. #430 (`4ee3e247`, ASHRAE 90.1 internal loads, envelope R-values and infiltration) raised the bay load from about 9.0 kW, the value this benchmark first recorded; the benchmark caught the change, and the older values are kept under `beforeDefaults`. **Independently replayed on a Linux cloud container (EnergyPlus 26.1): identical export hashes** (ran, Dot, 3 Dec 2026, at `710702bf`, before #430), and #435 flips 1 of 5 doors to 5 of 5 and the bay heating from 5.95 to 9.03 kW. Its 10 checks validate the model digest, the epJSON counts, the bay-door set, the pinned EnergyPlus version and its completion, every zone sized, the severe errors, and the bay heating load within 1 % of the recorded value; they don't validate the building's real loads |

## Files

- `model/station9-c44-public.json.gz`: the public export of candidate 44 (6,417 elements, 55 spaces). Checksums are in `model/SHA256SUMS`.
- `answers.json`: the export manifest, the answers with sources, tolerances and the check list.
- `LICENSE-DATA`: the data licence (CC BY 4.0) and the attribution line.
- `run.mts`: the runner.
- `test-mutations.py`: the runner's mutation tests (Python 3 standard library).
- `station9-in-your-browser.ipynb`: the Colab introduction above, committed with outputs cleared.
- `tender-SHA256SUMS.txt`: checksums of the 51 tender files as downloaded from the City's page, so you can confirm you hold the same sheets. The sheets themselves are linked, never copied here: <https://legacy.winnipeg.ca/matmgt/FolderContents.asp?FOLDER_NAME=543-2022_B&YEAR=2022>

## The public export

The export is the model as built, with these changes:

- Security devices: end-of-line security devices would be replaced by blank "device out of scope" plates in the same place. Candidate 44 has none, because its chain doesn't run the security step.
- Planned access devices are dropped: 13 parts, their 2 types, and one quantity question.
- Our Division 08 review notes and door hardware groups are removed. The door schedule's printed fields (mark, size, type, glazing) stay.
- Plan keynotes are kept. Door-schedule keynotes would be withheld only if their text concerns the security contract's devices or wiring. Candidate 44 carries none of the ones that needed that read.
- Internal file references are replaced by `[internal ref]`.
- Web links in free text are replaced by `[external link removed]`, except the tender's own page on `legacy.winnipeg.ca` (5 links, all in furnishing notes, cited vendor and wiki pages).

The public-text scanner also flags 2 phone-number-like strings. Both are numeric cells in a schedule row's values (`values.schedule_row`), not phone numbers, and are left as they are.

It was built from the tender as issued, not as built. Most elements record in their `values` whether a value was observed, inferred or assumed: 5,215 of 6,417 (81 %; ran, 3 Dec 2026). Derived kinds such as run fittings, part types and service links don't, and neither do a few physical elements: 36 parts, 33 beams, 31 columns, 8 walls, 6 openings and 2 slabs. To count:

```bash
python3 -c 'import gzip,json,re; E=json.loads(gzip.open("benchmarks/station-9/model/station9-c44-public.json.gz").read())["elements"].values(); print(sum(bool(re.search(r"(?i)\b(observed|inferred|assumed)\b", json.dumps(e.get("values",{})))) for e in E), "of", len(E))'
```

## Verify the tender yourself

The answer key cites sheets you can check against the City's own files.

1. Open the City's bid page for 543-2022B: <https://legacy.winnipeg.ca/matmgt/FolderContents.asp?FOLDER_NAME=543-2022_B&YEAR=2022>. Download the 51 files, keeping the folder layout the checksum file shows (for example `ADDENDUM_1/`).
2. 48 of the file names contain a literal `#` (as in `Addendum_#1`). A browser or `curl` reads an unencoded `#` as the start of a fragment, so the request is cut short. Write it as `%23` in the link.
3. From the folder that holds them, check every file:

   ```bash
   sha256sum -c path/to/tender-SHA256SUMS.txt      # on macOS: shasum -a 256 -c path/to/tender-SHA256SUMS.txt
   ```

   Every line should say `OK`. The City's files can change; the checksums are as downloaded on 28 Nov 2026, and all 51 matched again in an independent check on 3 Dec 2026.

## Limits

- The answers were read from the sheets by people and agents. M7.1's ERV header was read from the sheet's text layer, with columns matched by word position.
- The plan door marks (D1117-) and the schedule rows (D17-) are two mark series, associated by position.

## Licence

- **Data:** the model export, `answers.json` and the checksum files are licensed CC BY 4.0. Credit the City of Winnipeg and the design team of record; `LICENSE-DATA` has the attribution line.
- **Code:** `run.mts`, `test-mutations.py` and the heavy-tier scripts are Apache-2.0, like the rest of the repository.
- **Tender documents:** not included and not covered. They are the City's, on its page.

## For maintainers

- **Where the model file lives.** The proposal is to commit it here: 479 KB gzip, reproducible bytes (gzip mtime 0), and `export.integrity` pins its sha256. That way every PR runs against the same file with no network fetch. The alternative is a release asset: CI downloads it and checks the same sha, so the repo stays text-only, but the fast tier gains a fetch and a moving part. Either way `answers.json` → `export.sha256` is the contract.
- **A new candidate** means a new export, a new sha and new kind counts in `answers.json`, in one commit.
- **When a known gap closes,** the runner exits 2. Remove that check's `expected` and `knownGap` from `answers.json` and its entry from `KNOWN_GAPS` in `run.mts`, in the same PR as the fix (as was done for #433 after #435).
- **CI:** the `Lint and boundary checks` job in `.github/workflows/ci.yml` runs `run.mts --ci` and `test-mutations.py` on every PR and push to `main`. Any non-zero exit fails it; on exit 2, update `answers.json` in the same PR.
