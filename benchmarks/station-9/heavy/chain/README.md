# Heavy tier: rebuild Station 9 from its chain steps

Station 9 was built by a chain of generated scripts, run in order, each one seeing the model the last one left. This job reruns the public steps of that chain from an empty model, then runs every step a second time on the result, and compares the outcome with `expected.json`.

```bash
npm ci    # once, Node 22
node node_modules/tsx/dist/cli.mjs benchmarks/station-9/heavy/chain/run-chain.mts /tmp/s9chain
```

It writes `chain-model.json`, `chain-steps.json` and `chain-summary.json` (the element and unexplained counts) to the output folder. Exit codes: 0 matches `expected.json`, 1 differs, 3 setup error or a step refused on its first pass.

When the counts move, find a commit that moved them:

```bash
node node_modules/tsx/dist/cli.mjs benchmarks/station-9/heavy/chain/bisect.mts <good> <bad> [--work <dir>]
```

It rebuilds the chain on commits between a good and a later bad commit (a binary search along main's first-parent line) and prints an adjacent change: a commit whose element count or unexplained count differs from the good one's while the commit before it has the good counts. It is not necessarily the first change: counts that move and move back inside the range are not seen, and when the two ends have the same counts it says "endpoints match; interior not checked" without rebuilding the commits between. Only a rebuild of every commit in the range could name the first. A rebuild that exits 1 (differs from `expected.json`) still counts, as long as it wrote a fresh `chain-summary.json`; one that wrote none is a setup error (exit 3). Every probe runs this checkout's steps, `expected.json`, runner and public export in a scratch worktree, so only the engine changes between probes. Each probe is a full rebuild, plus `npm ci` in the scratch worktree when `package-lock.json` changed.

Use a new folder for `--work`. Its contents are disposable. The command reuses only a detached scratch worktree that it created for this repository. Pick another folder if you have a scratch checkout from an older version. Both endpoints must lie on the same first-parent line.

Add `--trace-reads` (before any step files) to record what each step read, so the model carries its own bill of evidence. Each entry in `chain-steps.json` then has a `reads` field: the step's source file (path from the repository root and digest), the reads it declared, the model it was given (element count and digest of the slice) and the model it ran on (revision and digest). `chain-reads.json` lists the files the runner read itself (`expected.json`, the public export, and `STEPS.txt` when no steps are given) and each version of each step file it read once (a step file that changed between passes is listed once per version), with their digests. Each digest names its algorithm (`sha512:<hex>`), the form `CONTENT_DIGEST_RE` checks; the hash of the bytes the runner parsed, not of a second read. The model built is the same with or without the flag, and a run without it removes any `chain-reads.json` an earlier traced run left in the folder. The trace covers what the runner hands a step; a step that opens files itself is not traced.

## What runs today

**28 of the chain's 30 steps**, from the levels and walls to the bay doors: 6,413 elements on today's engine. The export has 6,417; the chain matched it exactly on `43d4e911`, and three engine changes since then (listed below) build 205 elements differently. A full rebuild takes about 25 s on a laptop.

| Check | Proves | Expected | Label |
|---|---|---|---|
| elements | The steps build the model | 6,413 | ran (Windows, 11 Dec 2026, `6706f257` to `da7979ad`, and again on 12 Dec 2026 on main at `d6c8f8a9`) |
| kinds | The mix, kind by kind | as in `expected.json` | ran |
| second pass | Each step is idempotent on its own output | 0 edits, 0 refused | ran |
| matches export | Every element built is in `../../model/` and every exported element is built; each one is identical, or differs only in the form of an internal reference, or only in fields a left-out step writes, or only as a listed engine change says | 6,029 identical, 185 reference form, 0 left-out fields, 205 listed engine changes, 0 not built, 0 unexplained | ran |
| model sha256 | The rebuild is deterministic, byte for byte | `6a545667…` | ran |

**The two steps left out of the public form**, with the reason, are listed in `expected.json` (`leftOut`): the door hardware and security step and the Division 08 rulings. Neither leaves a trace in the export. The door fire-rating review is in, without its two door hardware group citations (the export drops them too).

**How the steps were made public.** The ported steps differ from the generated originals in their header line, internal file names (a sheet-cell fragment such as `#A101-r02c01` is kept, so references compose and compare as before), first names, and the data the export also drops: 13 planned parts of two coordination-only device types, those two types and one quantity question, the Division 08 value keys, two door hardware group citations in the fire-rating basis, and web links to anything but the tender page (5, in furnishing notes; the LandXML schema namespace stays).

**Engine changes.** The export stays as it was built, so a merged engine change that builds some elements differently is listed in `expected.json` (`engineChanges`), by pull request and element id, with the fields allowed to differ (or `not built`, or `added`). Any other difference fails the check, and so does a listed element that builds as the export does, so the list can't go stale. Three are listed today:
- **#505**, face-aware branch fit (27 elements): a side takeoff on a flat-sided duct must fit the trunk's height, not its width. Runs d03 and d18 lose a narrowing stub and transition they never needed, so their pieces renumber; d17, d21 and d61 are narrowed on height. Step 09's d01 used to name its trunk piece by id (`d03-s2`), which #505 renumbered, so its branch was refused and it fell back to an unjoined run; it now finds its trunk by run and branch point (`branchOfRun`), like 34 other runs, and is one full-size segment on a tap on `d03-s1`.
- **#537**, question askers (2 elements): a question a script raises now records who asked it.
- **#788**, type names on retyped elements (176 elements): `set_element_type` now names the element after its new type, as `create_element` already did: a wall's `wallType`, a beam's `sectionName`, a component's `typeName`. Step 18 retypes 169 walls to their assembly types (W1 to W7, EW1 to EW5A), six grade beams to FW1 and one counter; the export kept the old labels (`Wall`, `GB1 250x750`, `desk 123`). 93 of the 176 also differ in reference form, which is why the reference-form count drops from 278 to 185.

**Reference form.** The export replaced a file name and its fragment together; the steps keep the fragment, and a step that builds a reference at run time keeps whatever it appends. The check compares references with fragments removed, and counts those elements separately (185).

**Long notes.** A text value holds at most 400 characters, so a step runs a long note on into `station9_note_2` to `_4`. The step splits the scrubbed text; the export scrubbed the split text, so the split point can move. The check compares the joined note.

**Runner note.** Each step is loaded as ESM with its kit import pointed at the runner's own copy of `@permitzip/bim-script`. Importing a step's `.ts` file directly gives it a second (CommonJS) copy of the kit, which can't see the running script: level names then stop resolving (`Element Second floor does not exist` in step 5).

## Part types another step rewrites

Saving a part type changes every part placed from it at once. The engine accepts a save from any script without comment, so a step that rewrites a type another step made changes that step's parts too, and nothing says so. The runner keeps, for each part type, the step that made it (`type-owners.ts`; the owner is the runner's, not a field on the part type), and the report ends with one line per type that a different step saved or deleted. `chain-steps.json` lists them under each step as `rewroteTypes`.

It is a report, not a check. A step may mean to change another step's type. Storage version, authorship bookkeeping and property order alone are ignored. If a later step recreates a deleted type under the same ID, the report still names the step that originally made it.

On Windows at `50466c28` with this diagnostic, the runner named 51 types. `15-plumbing-connections-b.ts` adds connectors to 50 fixture and drain types made by `08-plumbing-b.ts` and 1 made by `09-mep-systems-b.ts`. On this revision both the unchanged and instrumented runners produce exactly the same model bytes and the same two existing expectation failures (export comparison and model digest). The diagnostic leaves `expected.json` unchanged.

## Why it matters

The fast tier checks the finished model. This job checks that the model can be **rebuilt** from scripts by the engine at this commit: an engine change that alters what a step writes shows up as a changed sha, and a step that starts editing its own output shows up on the second pass.
