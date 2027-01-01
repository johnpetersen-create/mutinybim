# Cold-formed steel: how long framing takes

First the baseline, measured on `main` at 432d2811a plus the script below, which
changes no program code. Then [what keeping results between reads changed](#what-is-kept-between-reads).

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

## What the baseline shows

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

## What is kept between reads

Measured on 2026-12-30: the section engine's branch as it stood, and the same after results were
kept between reads (CFS-PERF-01 to -09 in [the decisions](../../structural-decisions/steel-verification.md#speed-and-what-is-kept-between-reads)).
Another machine day than the first table, and a slower one, so each pair below was measured on the
same day with the same script. Middle sample in ms: five samples up to 10,000 members, three
where bays differ, two at 25,000.

**No equation or result changed.** The 1,109 saved wall, floor, roof and calculation results are the
same to the last digit.

The script gained roofs (`--kind=roof`), bays that each have their own loads (`--varied`), reads in
two unit systems, an undo, and counts of what was kept.

| Walls | 1,020, before | after | 5,010, before | after | 10,020, before | after |
| --- | --- | --- | --- | --- | --- | --- |
| First read | 37.4 | 31.8 | 153 | 122 | 253 | 217 |
| Same read again | 0.0 | 0.1 | 0.3 | 0.4 | 0.7 | 0.8 |
| Four reads in two unit systems | 35.1 | 3.4 | 113 | 15.6 | 209 | 27.7 |
| After an unrelated edit | 7.4 | 1.7 | 26.4 | 5.9 | 55.1 | 13.2 |
| After an edit to one bay | 9.2 | 2.3 | 26.9 | 8.9 | 56.1 | 14.0 |
| After its undo | 7.4 | 2.0 | 25.9 | 5.2 | 51.4 | 9.3 |
| Schedules | 16.0 | 6.3 | 61.2 | 23.4 | 115 | 45.1 |
| Heap after, peak memory (MB) | 346, 520 | 342, 541 | 374, 619 | 356, 540 | 410, 750 | 373, 597 |

| Floors | 1,008, before | after | 5,019, before | after | 10,017, before | after |
| --- | --- | --- | --- | --- | --- | --- |
| First read | 462 | 193 | 2,018 | 766 | 4,117 | 1,432 |
| Same read again | 0.2 | 0.2 | 0.8 | 0.7 | 1.4 | 1.5 |
| Four reads in two unit systems | 145 | 4.5 | 651 | 16.3 | 1,272 | 32.4 |
| After an unrelated edit | 33.1 | 3.8 | 152 | 7.0 | 313 | 11.6 |
| After an edit to one bay | 41.6 | 5.6 | 163 | 9.7 | 322 | 14.8 |
| After its undo | 41.2 | 4.8 | 163 | 9.0 | 317 | 13.1 |
| Schedules | 43.8 | 9.0 | 202 | 35.8 | 404 | 58.7 |
| Heap after, peak memory (MB) | 366, 603 | 348, 537 | 469, 898 | 377, 611 | 596, 1,305 | 412, 685 |

| Roofs | 1,008, before | after | 5,040, before | after | 10,038, before | after |
| --- | --- | --- | --- | --- | --- | --- |
| First read | 595 | 193 | 2,467 | 756 | 4,494 | 1,354 |
| Same read again | 0.1 | 0.1 | 0.3 | 0.4 | 0.7 | 0.7 |
| Four reads in two unit systems | 124 | 2.2 | 496 | 7.2 | 914 | 14.6 |
| After an unrelated edit | 30.6 | 2.4 | 113 | 7.6 | 231 | 13.4 |
| After an edit to one bay | 57.6 | 8.1 | 164 | 13.8 | 263 | 17.2 |
| After its undo | 47.9 | 7.6 | 134 | 11.6 | 242 | 17.9 |
| Schedules | 36.6 | 5.9 | 163 | 22.1 | 297 | 44.8 |
| Heap after, peak memory (MB) | 365, 618 | 348, 535 | 462, 884 | 376, 610 | 581, 1,264 | 408, 698 |

"Four reads in two unit systems" reads the whole model metric, imperial, metric, imperial, as sheets
and drawings do in turn. A bay is one framed wall, floor or roof: 20 to 42 members.

### First reads, in a process of their own

The samples above share a process, so a later one can use what an earlier one worked out. Here each
is the first in its process, for 10,000 members, before and after in turn. **These are the first
reads to go by.**

| | Before | After | Middle |
| --- | --- | --- | --- |
| Walls | 347, 351, 353 | 280, 285, 300 | -19% |
| Walls, loads differ in every bay | 341, 337, 351 | 287, 295, 289 | -15% |
| Floors | 4,422, 4,411, 4,252 | 1,956, 1,906, 1,906 | -57% |
| Floors, loads differ in every bay | 4,515, 4,596, 4,579 | 3,956, 4,126, 4,042 | -12% |
| Roofs | 4,851, 4,951, 4,866 | 1,854, 2,005, 1,950 | -60% |
| Roofs, loads differ in every bay | 4,480, 4,677, 4,554 | 3,060, 3,293, 3,369 | -28% |

Where every bay has its own loads, floors gain only 12%: a beam's check is reused only when every
input is the same. Real buildings lie between the two rows, and none was measured.

### Again on `main`

The tables here were made just before the work moved to `main` at f41940501, which has corrections
from review the branch lacked. 10,000 members there, bays alike, two processes each:

| | Before | After |
| --- | --- | --- |
| Walls, first read | 344, 349 | 286, 297 |
| Floors, first read | 4,508, 4,492 | 1,847, 2,086 |
| Roofs, first read | 4,789, 4,896 | 1,849, 2,051 |
| Walls, unrelated edit | 66, 72 | 20, 23 |
| Floors, unrelated edit | 341, 350 | 17, 19 |
| Roofs, unrelated edit | 241, 315 | 21, 22 |

### Bays that differ, and 25,000 members

10,000 members, every bay with its own loads or, for walls, its own height too:

| | Walls 10,020, before | after | Floors 10,017, before | after | Roofs 10,038, before | after |
| --- | --- | --- | --- | --- | --- | --- |
| First read | 280 | 224 | 4,459 | 3,507 | 4,426 | 3,043 |
| Same read again | 0.7 | 0.8 | 1.3 | 1.5 | 0.9 | 0.9 |
| Four reads in two unit systems | 217 | 31.5 | 1,308 | 35.1 | 891 | 15.5 |
| After an unrelated edit | 67.0 | 16.0 | 325 | 10.6 | 234 | 12.6 |
| After an edit to one bay | 57.7 | 14.0 | 367 | 19.2 | 262 | 28.2 |
| After its undo | 52.2 | 10.9 | 344 | 16.6 | 244 | 17.8 |
| Schedules | 123 | 48.2 | 447 | 61.8 | 312 | 48.1 |
| Heap after, peak memory (MB) | 410, 753 | 373, 583 | 597, 1,295 | 418, 730 | 581, 1,261 | 414, 713 |

25,000 members, bays alike:

| | Walls 25,020, before | after | Floors 25,011, before | after | Roofs 25,032, before | after |
| --- | --- | --- | --- | --- | --- | --- |
| First read | 662 | 528 | 10,653 | 3,751 | 11,509 | 3,665 |
| Same read again | 1.8 | 2.0 | 3.5 | 3.7 | 1.7 | 1.9 |
| Four reads in two unit systems | 551 | 76.4 | 3,381 | 93.0 | 2,392 | 36.8 |
| After an unrelated edit | 146 | 33.6 | 791 | 32.6 | 591 | 34.8 |
| After an edit to one bay | 145 | 28.0 | 824 | 36.6 | 630 | 38.7 |
| After its undo | 134 | 22.3 | 795 | 28.6 | 607 | 27.8 |
| Schedules | 310 | 105 | 1,046 | 146 | 737 | 108 |
| Heap after, peak memory (MB) | 515, 1,131 | 424, 722 | 979, 2,424 | 515, 938 | 937, 2,365 | 503, 939 |

By the Direct Strength Method, about 1,000 members:

| | Walls 1,020, before | after | Floors 1,008, before | after | Roofs 1,008, before | after |
| --- | --- | --- | --- | --- | --- | --- |
| First read | 81.8 | 33.9 | 424 | 192 | 470 | 190 |
| Same read again | 0.1 | 0.1 | 0.2 | 0.2 | 0.1 | 0.1 |
| Four reads in two unit systems | 59.8 | 4.1 | 151 | 6.4 | 115 | 2.1 |
| After an unrelated edit | 12.9 | 1.8 | 34.9 | 2.0 | 25.4 | 2.3 |
| After an edit to one bay | 13.0 | 2.7 | 42.2 | 5.5 | 42.1 | 8.1 |
| After its undo | 17.4 | 3.2 | 41.7 | 4.9 | 41.5 | 7.7 |
| Schedules | 25.7 | 5.9 | 44.0 | 8.4 | 33.7 | 5.7 |
| Heap after, peak memory (MB) | 346, 529 | 342, 513 | 366, 610 | 348, 538 | 365, 613 | 348, 536 |

### What is worked out

In about 1,000 members, bays alike, one bay read beforehand:

| | Walls, before | after | Floors, before | after | Roofs, before | after |
| --- | --- | --- | --- | --- | --- | --- |
| Beams solved, first read | - | - | 4,272 | 578 | 4,944 | 493 |
| Whole beam checks, first read | - | - | 576 | 138 | 528 | 150 |
| Effective sections in bending, first read | 544 | 1 | 2,318 | 47 | 2,351 | 36 |
| Sets laid out after an unrelated edit | 34 | 0 | 48 | 0 | 24 | 0 |
| Sets laid out after an edit to one bay | 34 | 1 | 48 | 1 | 24 | 1 |
| Sets designed after an edit to one bay | 1 | 1 | 1 | 1 | 1 | 1 |
| Sets laid out by four reads in two unit systems | 136 | 0 | 192 | 0 | 96 | 0 |

How often an answer was already there, over the whole run:

| | Walls | Floors | Roofs |
| --- | --- | --- | --- |
| Section answers, bays alike | 99.6% | 97.6% | 99.3% |
| Section answers, bays that differ | 96.5% | 92.4% | 98.0% |
| Beam answers, bays alike | - | 90.7% | 94.6% |
| Beam answers, bays that differ | - | 74.7% | 89.6% |

A set in these runs has nothing to say in words. One with findings that name a length is laid out
again the first time it is read in other units, and never designed again.

### What got slower

- Reading an unchanged model again takes up to 0.2 ms more at 25,000 members.
- Peak memory for 1,020 wall members rose from 520 to 541 MB, near the spread between runs. It fell in
  every other case.
- The benchmark's solids for 25,000 roof members went from 44 to 46 ms to 103 to 110 ms, in every run. The drawing
  code didn't change. The old engine takes 102 to 109 ms too when it draws straight after a first
  read. In the benchmark's order it had just laid out every member again. The likely cause is where
  the members sit in memory. That wasn't proved.

### With the member and connection checks

2026-12-30, about 5,000 members of each kind, before and after the bearing, brace and stiffener
checks. Two runs each way in turn, three samples a run. Middle values, in ms.

| | Walls | Floors | Roofs |
| --- | --- | --- | --- |
| First read | 162 to 143 | 905 to 981 | 904 to 1,015 |
| Read again | 0.5 to 0.4 | 1.0 to 1.0 | 0.5 to 0.4 |
| After an edit elsewhere | 12 to 10 | 11 to 9 | 8 to 9 |
| After an edit to one of them | 12 to 10 | 11 to 13 | 17 to 19 |

A first read of floors and roofs is about 8 to 12% slower, though runs vary by nearly as much. It
finds the force on each brace too. As many sets, sections and beams were worked out as before, and
one set after an edit. The bays have no brace strengths and no stiffeners stated, and their walls
don't have headers worked out as assembled.

## What it doesn't show

- The bays are copies, with no shared walls, joins or neighbours. A real
  building has more variety, so less would be reused than here.
- It is one process: no server, browser, saved-file or sheet-rendering time.
- About 330 MB of the heap is the program itself, before any framing.
- Five samples on a shared machine give a middle value, not a limit to test
  against. No budget is set here.

## For later work

The three candidates listed here before are done. What a first read still costs is each
different beam: its load placings, its solves and its checks.

- Solving a beam's load cases together would save much of it, but moves the last digits
  (CFS-PERF-04).
- An unrelated edit still asks every set whether anything it reads changed: about 0.02 to 0.06 ms
  a set.

## Comparing framing

`scripts/perf/mutinybim/cfs-options.ts`, 2026-12-30, on the same machine. One wall with a door, one
floor and one gable roof, over the trade's common sections of the depth each has now, at 12, 16
and 24 in, and three ridge sizes for the roof. One process for each, middle of five samples in ms, but the first
comparison is one sample. No time limit is tested.

| | Wall | Floor | Roof |
| --- | --- | --- | --- |
| Pieces | 31 | 21 | 42 |
| Combinations made, checked in full | 12, 1 | 12, 6 | 45, 7 |
| First comparison | 32 | 148 | 326 |
| The same again | 0.2 | 0.2 | 0.3 |
| After an unrelated edit | 15 | 68 | 234 |
| After its own load changes | 13 | 126 | 264 |
| Reading the framing itself, before any comparison | 2.9 | 21 | 25 |
| Reading it after all of them | 1.5 | 15 | 23 |
| Heap before and after, MB | 351.8, 352.7 | 353.0, 356.4 | 353.2, 357.0 |

- The same comparison is kept only while nothing in the model has changed. After any edit it runs
  again, and is faster for the sections and beams already worked out.
- A comparison runs only when a script asks or its schedule prints. Reading, editing and drawing
  the framing doesn't run one.
- With every choice up to half as heavy again checked too, the wall took 41 ms for 4 and the floor 185 ms for 10.

What framing itself costs, 5,000 members, before this and after it in turn, two runs each, the
middle of three samples in ms:

| | Walls | Floors | Roofs |
| --- | --- | --- | --- |
| First read, before | 221, 201 | 1,338, 1,012 | 965, 1,015 |
| First read, after | 169, 189 | 1,068, 1,244 | 905, 944 |
| After an unrelated edit, before | 8, 14 | 9, 12 | 8, 9 |
| After an unrelated edit, after | 12, 12 | 8, 14 | 9, 10 |

Nothing here is outside the spread between runs.

## Choosing a building's framing together

`scripts/perf/mutinybim/cfs-building.ts`, 2026-12-30, on the same machine. Copies of one two-wall story with a
floor and a gable roof on it, each story loaded a little differently. The walls, floors, roof and what
carries them are searched, over three stud sizes and three joist sizes unless said. One process for each, the
middle of three samples in ms. The first comparison is one sample, and so is everything for four stories.

| | 1 story, no openings | 2 stories | 2 stories, 5 openings | 2 stories, 6 stud sizes | 4 stories |
| --- | --- | --- | --- | --- | --- |
| Pieces | 102 | 192 | 288 | 192 | 350 |
| Combinations there could be | 9 | 4,374 | 4,374 | 69,984 | 114,791,256 |
| Looked into, sets checked | 6, 8 | 30, 34 | 30, 34 | 54, 95 | 66, 191 |
| Everything listed accounted for | Yes | Yes | Yes | Yes | Yes |
| First comparison | 412 | 1,204 | 1,404 | 2,652 | 4,896 |
| The same again | 0.1 | 0.1 | 0.1 | 0.1 | 0.3 |
| After an unrelated edit | 21 | 48 | 51 | 36 | 83 |
| After a load on one wall changes | 334 | 933 | 1,203 | 2,543 | 4,022 |
| After the load on the top story changes | 301 | 1,069 | 1,172 | 2,389 | 3,954 |
| Reading the framing and its path, with no comparison | 80 | 116 | 138 | 78 | 101 |
| Heap before and after the first, MB | 370.5, 372.8 | 372.9, 384.7 | 373.6, 387.3 | 373.0, 402.4 | 375.4, 540.7 |
| Process memory after the first, MB | 733 | 743 | 777 | 890 | 1,087 |

- About 26 to 50 ms for each set checked. The number of combinations hardly matters, since most are never gone into.
- An edit to anything that carries nothing and is on no path keeps the answer. Any other edit
  compares again. Sections and beams already worked out are reused, which saves a tenth to a quarter.
- Four stories keep about 165 MB while their path is in memory. Nothing taller was run. `most` limits it.
- A comparison runs only when a script asks or its schedule prints, never while drawing.
- Copies of one story favor what is kept. A real building varies more.
- These are not the process's highest memory: they were read after each step.
