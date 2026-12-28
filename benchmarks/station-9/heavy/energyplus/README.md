# Heavy tier: five bay doors through EnergyPlus

This job compiles the Station 9 public export with MutinyBIM's thermal compiler, then sizes every zone with EnergyPlus 26.1 (`-D`, design days only). It checks the result against `expected.json`. Its inputs are the public export and the pinned EnergyPlus release, nothing else.

```bash
npm ci                                                         # once, Node 22
bash benchmarks/station-9/heavy/energyplus/run.sh --dry-run    # compile and check the epJSON: any OS, seconds
bash benchmarks/station-9/heavy/energyplus/run.sh /tmp/s9h     # full run: Linux x86_64, seconds after the download
```

The first full run downloads EnergyPlus 26.1.0-6f2e40d102 (Linux x86_64, about 200 MB) to `$EPLUS_DIR` (default: `.cache/eplus-26.1.0` under your home folder) and checks its sha256 against `versions.json`. Exit codes are the fast tier's: 0 ok or failed as recorded, 1 fail, 2 known gap now passes, 3 setup error.

## On Colab

Open `colab-first-run.ipynb` in Colab and run its one cell (CPU runtime). It installs Node 22 (sha256 checked against nodejs.org's list), clones this branch or unpacks an uploaded `git archive` of it, runs `run.sh`, and downloads `station9-heavy-results.json`: the checks, the compile counts, the EnergyPlus version and end line, and the severe-error lines. No secrets and no sign-in. About 5 to 10 minutes, most of it `npm ci`.

`run.sh` also writes `results.json` to the output folder on any platform (`check.py --json`).

## Files

- `compile.mts`: export → `station9.epJSON` + `compile-summary.json` (counts, bay doors found by element id, validator result).
- `check.py`: the checks, standard-library Python.
- `test-check.py`: mutation tests for the severe-error and zone-sizing checks on made-up EnergyPlus outputs (`python3 benchmarks/station-9/heavy/energyplus/test-check.py`, standard library, under a second).
- `test-run.py`: a crashed compile must exit 3, not pass on the last run's outputs (`python3 benchmarks/station-9/heavy/energyplus/test-run.py`, about 15 s, needs `npm ci`).
- `run.sh`: compile, fetch the pinned EnergyPlus, run it, check.
- `expected.json`: the recorded values and tolerances.
- `versions.json`: the pins.
- `colab-first-run.ipynb`: the one-cell Colab run.

## What each check proves, and where its expected value comes from

| Check | Proves | Expected | Label of the expected value |
|---|---|---|---|
| `compile.validator` | The epJSON passes MutinyBIM's own validator | ok | ran (Mac, 3 Dec 2026, `43d4e911`) |
| `compile.zones` | One thermal zone per space | 55 | ran (Mac) |
| `compile.counts` | Surfaces / fenestration / doors | 414 / 133 / 78 (364 / 88 / 46 before #435) | ran (Mac, main at `1aaf6e0a`, `--dry-run`) |
| `compile.bay-doors` | The five bay doors reach the epJSON | 5 (1 before #435) | ran (Mac, main at `1aaf6e0a`) |
| `eplus.version` | The pinned build ran | 26.1.0-6f2e40d102 | pin |
| `eplus.completed` | The sizing run completes | Completed Successfully | ran (Colab, 3 Dec 2026, `43d4e911` via the fork at `5e7898d7`; same on the L4 at `df52e3e`) |
| `eplus.severe` | No new severe errors | at most 1 (the room 107 sliver wall) | ran (Colab, both runs) |
| `eplus.severe-messages` | The severe messages in `eplusout.err` match the count in `eplusout.end` and each message is on the recorded list | the degenerate-surface message | ran (text recorded by the Colab run at `5e7898d7`); `test-check.py` covers it |
| `eplus.zones-sized` | Each of the epJSON's 55 zones (the file bound to the compile summary by its sha256) has exactly one heating and one cooling sizing row, and there are no other rows | 55 of 55, 0 other rows | ran per zone (Dot's Linux replay, main and with the fix, 3 Dec 2026; the L4 main outputs rechecked on a Mac with this check). The Colab runs checked the older 110-row count. `test-check.py` covers it |
| `eplus.bay-heating-load` | Apparatus bay design heating load, ±1 % | 22,382 W (19,326 W before #435; 9,029 and 5,949 W before #430's new defaults) | ran (Colab T4, 4 Dec 2026, main with this folder) |

- **The design days are the compiler's defaults** (winter −10 °C dry bulb), not Winnipeg's. The heating load is a comparison between versions, not a sizing for the building.
- **Where the EnergyPlus values come from.** **On main (ran, Colab T4, 4 Dec 2026, `1aaf6e0a` plus this folder):** bay doors 5 of 5, 414 / 133 / 78, 55 of 55 zones sized, 1 severe (the recorded sliver-wall message), bay heating 22,382.44 W; at the parent of #435 (`9ec1f0b3`), 19,326.22 W with 1 of 5 doors. **#430 moved the load** (`4ee3e247`, ASHRAE 90.1 internal loads, envelope R-values and 0.35 ACH infiltration in the thermal compiler): it is the only commit between `43d4e911` and #435 that changes the epJSON (ran, Mac: the epJSON compiled at each of the 9 commits), and the bay load rose by about 13.4 kW with or without the five doors. That's expected when defaults change, not a bug; the five-door step stayed about +3.1 kW. **The values before #430**, kept in `expected.json` under `beforeDefaults`, ran on a Colab L4 from a chain rebuild of candidate 44 at upstream `df52e3e`. On upstream `43d4e911`, the public export compiles to the same counts and the same 126 compiler warnings, and to an epJSON byte-identical to the full model's. **First end-to-end run (ran, Colab, 3 Dec 2026):** the notebook cloned the fork at `5e7898d7` (engine `43d4e911`), compiled the export (sha `52aeeba5…`) and ran EnergyPlus 26.1.0 in 52 s on 2 CPUs. Job exit 0; 8 pass and 1 known gap (1 of 5 bay doors) of the 9 checks the job had then; every value matches the L4 run. The job now has 10 checks: `eplus.severe-messages` came after both Colab runs, so before #435 a run gave 9 pass and 1 known gap. **The fixed values ran too (Colab, 3 Dec 2026):** `5e7898d7` plus the #433 fix cherry-picked (`0312dfa`): job exit 2 (6 pass, 3 gaps now passing, of 9), bay doors 5 of 5, 414 / 133 / 78, 9,029.34 W, still 1 severe, the same as the L4 run with the fix.
- **Independently replayed on a Linux cloud container (EnergyPlus 26.1): identical export hashes.** Ran by Dot, 3 Dec 2026, at `710702bf` (before #430): the same values as Colab hash for hash, and with #435 the bay doors go from 1 of 5 to 5 of 5 and the bay heating load from 5.95 to 9.03 kW.
- **The known gap closed.** Doors on collinear drawn walls used to drop at the analytical boundary (#433). #435 merged as `1aaf6e0a`, and the fixed values are now the expected ones; the values from before are kept in `expected.json` under `beforeFix`. On main the compile gives 99 compiler warnings instead of 126.

**Admitted context, not compared.** The project owner admitted eight Colab EnergyPlus runs of the Station 9 P6 bay study on 3 Dec 2026. They show the same pinned build completing 8 of 8 runs with 0 severe errors on Colab. That study builds its own single-zone bay model, so none of its energy numbers apply to this compile.
