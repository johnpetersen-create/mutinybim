# Cold-formed steel: how long framing takes

A baseline to compare later work with, measured on `main` at 432d2811a plus
the script below, which changes no program code.

## How it was measured

`scripts/perf/mutinybim/cfs-framing.ts` builds one bay with the test fixture,
copies it to the size asked for and times each read in one Node process:

```bash
npx tsx scripts/perf/mutinybim/cfs-framing.ts --kind=wall --members=5000 --samples=5
```

Add `--counts` for how often each calculation runs. Use one kind and size for
each process: a second size would find the first one's code already compiled.

Intel Xeon at 2.10 GHz, 4 cores, 15 GB, Linux, Node 22.24.0. Five samples,
after one bay is read 20 times. Times are the middle sample in ms, with the
slowest in brackets. "Members" are studs, joists, tracks and blocking.

## Results

| | Walls | | | Floors | | |
| --- | --- | --- | --- | --- | --- | --- |
| Members | 1,020 | 5,010 | 10,020 | 1,008 | 5,019 | 10,017 |
| Bays, elements | 34, 105 | 167, 504 | 334, 1,005 | 48, 196 | 239, 960 | 477, 1,912 |
| Load (JSON parse) | 0.3 | 1.1 | 2.2 | 0.6 | 3.0 | 6.2 |
| First read: layout and member design | 36.8 (47.5) | 130.8 (151.6) | 210.1 (278.6) | 405.8 (431.1) | 1,671 (1,996) | 3,205 (3,740) |
| Same read again | 0.1 | 0.4 | 0.7 | 0.1 | 0.7 | 1.4 |
| After an unrelated edit | 10.2 (13.0) | 26.6 (36.4) | 43.8 (66.7) | 39.4 (46.8) | 145.7 (229.3) | 274.6 (391.0) |
| After an edit to one bay | 6.3 (7.5) | 25.6 (32.9) | 45.6 (58.6) | 40.9 (59.5) | 152.8 (208.3) | 276.1 (465.5) |
| Member solids | 5.9 | 11.3 | 17.2 | 3.5 | 14.2 | 29.1 |
| Plan drawing | 1.3 | 2.2 | 7.7 | 1.3 | 2.5 | 4.8 |
| Schedules | 18.8 | 54.9 | 93.2 | 47.5 | 214.9 | 382.4 |
| Heap after, peak memory (MB) | 331, 485 | 359, 534 | 394, 623 | 346, 520 | 430, 698 | 533, 933 |

How often each calculation runs in the first read of about 1,000 members:

| | Walls | Floors |
| --- | --- | --- |
| Sets designed | 34 | 48 |
| `checkCfsMember` / `checkCfsBeam` | 204 | 576 |
| `cfsGross` | 918 | 1,934 |
| `distortionalStress` | 578 | 1,358 |
| `effectiveBending` | 544 | 2,318 |
| `strongAxisBending` | 408 | 1,358 |
| `effectiveArea`, `axialCompression`, `globalColumnStress` | 170 each | not recorded |

## What it shows

- Everything grows in line with the member count or more slowly. Nothing measured is
  quadratic up to 10,000 members.
- After any edit, every set is laid out again, and only the sets that changed
  are designed again: none after an unrelated edit, one after an edit to one bay.
- Section and buckling values are worked out again for each member, although
  every bay here has the same few sections.

## With the Direct Strength Method

`--direct` designs the same bays by that method. Taken on 2026-12-29, at 5,010 and
5,019 members, the branch before the method (66c30e4fb) and after it in turn, two runs of five samples
each. Another machine day than the table above, so compare only within this one.
Middle sample of each run, in ms:

| | Walls: first read | Walls: one bay edited | Floors: first read | Floors: one bay edited |
| --- | --- | --- | --- | --- |
| Before, Effective Width | 140, 156 | 36, 42 | 2,438, 2,259 | 204, 194 |
| After, Effective Width | 170, 142 | 40, 34 | 2,178, 2,281 | 188, 203 |
| After, Direct Strength | 173, 197 | 37, 42 | 2,146, 2,020 | 202, 196 |

The Effective Width Method costs what it did, within the spread between runs. The
direct method may add some 30 ms to the first read of 5,000 wall members. Its table is
28 kB of source, read once with the pack. No solver runs.

## With a product's printed properties

`--published` selects a product for the studs or joists, with three printed properties to
compare. Taken on 2026-12-29 at 5,000 members, the branch before that comparison (acf7f3388)
and after it in turn, two runs of five samples each. Middle sample of each run, in ms:

| | Walls: first read | Walls: one bay edited | Floors: first read | Floors: one bay edited |
| --- | --- | --- | --- | --- |
| Before | 135, 156 | 34, 36 | 2,159, 2,094 | 175, 179 |
| After, no product | 136, 146 | 35, 38 | 2,320, 2,172 | 191, 194 |
| After, a product with printed properties | 143, 147 | 40, 38 | 2,229, 2,073 | 195, 180 |

The last row was measured after the comparison was made to keep its answers for the last
200 products. Before that, an edit took 101 to 111 ms for walls and 288 to 301 ms for floors.

One bent section's properties take about 0.25 ms. They are worked out for a calculation, a
script or a printed Cw or shear center, never for each member.

## What it doesn't show

- The bays are copies, with no shared walls, joins or neighbours. A real
  building has more variety, so less would be reused than here.
- It is one process: no server, browser, saved-file or sheet-rendering time.
- About 330 MB of the heap is the program itself, before any framing.
- A schedule may lay a set out twice, because views and sheets ask for it in
  different units. This was read in the code and not timed on its own.
- Five samples on a shared machine give a middle value, not a limit to test
  against. No budget is set here.

## For later work

Keep these results and lower the counts. The candidates, largest first:

1. Keep section and buckling results by section, steel, hole and length, so
   `cfsGross` runs once for a section rather than for each member.
2. Lay out only the sets an edit can reach.
3. Share one layout between readers that ask in different units.

Each has to give the same numbers as now, and drop a result when any input to it
changes: dimensions, steel, hole, bracing, code edition or method.
