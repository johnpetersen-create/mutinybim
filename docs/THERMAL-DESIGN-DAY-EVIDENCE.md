# Review native EnergyPlus design-day evidence

Use `mechanical.thermalDesignDayBasis(ctx)` to read the compiled epJSON digest,
solver method, source of effective space inputs, and design days for the
script's model slice. Include levels and the relevant spaces, envelope and
load records in the reads. The script does not invoke a solver. A read
inside an authoring preview describes the staged model and labels its
starting revision. For review of a saved version, run a separate read
after applying the authoring edits.

Run `npm run example -- thermal-design-day-receipt` for one synthetic native
zone. It demonstrates 95 °F and 14 °F authored design-day temperatures
normalizing to 35 °C and −10 °C. Native records store those temperatures in
Celsius, not the original entry unit. The same receipt names design-day and
load defaults where the model did not supply the facts.

To run the same synthetic snapshot through the local native worker:

```bash
npm run example -- thermal-design-day-receipt --out ./thermal-example
# In another terminal, with an installed EnergyPlus 26.1 binary on PATH:
HOST=127.0.0.1 node --import tsx services/thermal-worker/src/server.ts
node --import tsx services/thermal-worker/examples/design-day-receipt.mts \
  ./thermal-example/thermal-design-day-receipt.model.json
```

The example runner sends the saved snapshot only to a loopback worker (port
8090 by default). It exits nonzero when evidence is unavailable or unresolved.

The existing `POST /api/thermal/run` path to a configured native thermal
worker returns additional `result.nativeDesignDayReceipt` evidence for a
design-day run without an EPW weather file:

- A `read_back` receipt names the model and revision, the exact epJSON bytes
  supplied to the worker, the EnergyPlus build observed in the run log, and
  the native tabular CSV digest. It contains one heating and one cooling row
  for every compiled zone, with separate calculated and user-sized sensible
  loads in watts and air volume flow in m³/s.
- `unresolved` means the input bytes, run mode, exact build, completed native
  run without severe errors, or required sizing tables could not be tied to the
  compiled zones. An older worker may not provide the required input digest.
  Missing rows and columns are not reported as zero.
- The normalized digest is stable across repeated sizing runs with the same
  source snapshot and result. The raw CSV digest can also change when
  report metadata, such as a run timestamp, changes.

The readback does not infer a latent component from a sensible value. It is
separate from existing thermal writeback and never applies commands. A
quick estimate, annual EPW run, or draft input review is not a native
design-day receipt. The evidence records what the solver received and
reported, not whether the assumptions or loads are approved for design.

## What a native run's loads cover

The receipt above stays on the room's sensible sizing rows. The per-space
loads of the same run (`result.spaces`, and the summary a script gets from
`thermal.runEnergyPlus`) say what they cover in `loadBasis`:

- `"coil_with_ventilation"`: the coil load, the room plus its design outdoor
  air, sensible and latent. A design-day run on ideal-loads systems asks
  EnergyPlus for each system's `Zone Ideal Loads Supply Air` sensible and
  latent cooling rates, its outdoor-air rates and flow, and its supply-air
  heating rate at every timestep. The cooling values are read together at the
  timestep with the largest coil total, the heating value at its own peak.
  Each system dehumidifies to the indoor design limit (50 % unless the
  run sets `indoorRelativeHumidity`). It never adds moisture. This is
  the same kind of load the design-day calculation and a space's saved load
  record hold.
- `"zone"`: the room's own sensible load from the sizing tables. A run with
  real HVAC systems (`hvacMode` `"auto"` or `"detailed"`), a weather-file
  period, or a worker that returns no `eplusout.eso` gives this. The latent
  load and the total are `null`, with the reason in `unavailable`.

No value is estimated from another. A sum with an unknown part is `null`.
Writeback takes coil-side spaces only: `planThermalLoadWriteback` lists every
space it left alone with the reason, and the script summary repeats it as
`writebackSkipped`.

Each zone's `DesignSpecification:OutdoorAir` is the governing ventilation
result (Voz) when the ventilation calculation has one, else the space-use
people and area rates. `thermal.compileEpJson` reports the flow and its source
per zone in `summary.designOutdoorAir`; the design-day calculation reads the
same figure. Run `npm run example -- energyplus-coil-loads` to see both.

On a cooling design day and in a weather-file run, a room's people, lights and
equipment follow the schedule the room states, else the operating schedule of
the unit its thermal or ventilation zone names. The load calculation, the
built-in calculation and the export with real units read the same rule
(`roomGainSchedules`). A room stays at full all day when it says `always_on`,
its unit has no schedule, no zone names a unit, or its units keep different
hours. Heating design days take no credit for these gains.

In a weather-file run, weekdays, Saturdays, Sundays and holidays each follow
the schedule's own rule for that day. Earlier exports kept these gains at full
for all 8,760 hours, so yearly results for rooms with off hours had too much
people, lighting and equipment heat. Run those years again.

A room that runs all night, such as a server room on an office unit, must say
so: set `Hours of people, lights and equipment` to `always_on` on the room, or
call `thermal.roomGainSchedule`. Run `npm run example -- room-gain-hours`.

The load assumptions table (Showcase sheet M-303) shows each room's hours on a
cooling design day. The room can set its own hours, inherit them from a suite or
follow its serving unit. An unassigned or unusable schedule and a missing
cooling day rule each mean full gains all day. The table distinguishes these
defaults from an explicit all-day schedule. Scripts read
the same from `mechanical.envelopeSchedule` (`npm run example -- load-assumptions --showcase`).

The native coil result gives the local timestep ends in `peakCoolingAt` and
`peakHeatingAt`. Cooling and heating can peak on different design days.
Totals add the individual space peaks, which may occur at different times.
Supply airflow comes from the zone sizing tables and may peak separately.
The ideal coil rates exclude the sizing factors applied to user design loads.

Use the same humidity fraction for `thermal.compileEpJson`,
`thermal.exportEpJson` and `thermal.runEnergyPlus`. For example, 0.45 gives a
45 % dehumidification setpoint. A missing timestep value, an unexpected
reporting unit or a design day the model does not recognize prevents the
affected coil result from replacing a saved load.

## A unit in whole compressor stages

An ordinary run meets each room's load exactly: a packaged unit runs a share of
each compressor stage. Name a unit in `stagedUnits` to run it the way its
controls do:

```ts
thermal.runEnergyPlus(ctx, { hvacMode: "auto", stagedUnits: ["RTU-1"], writeback: true });
```

- Each stage is on or off, at its own airflow, for at least its minimum run and
  off times. Free cooling comes before compressors. A humid room gets
  subcooling on a cooling call and hot gas reheat without one. Outdoor air stays
  at its stated minimum.
- Give the subcooling table for the stages the unit dries with. When it starts at
  stage 2, a cooling call in a humid room runs both compressors at stage 2
  airflow, and stays in subcooling however warm the room is. When stage 1 has
  one too, stage 1 dries, and a call for stage 2 cooling ends the drying.
- When the fan supplies a different amount of air during heating, set
  `heatingAirflowCfm` in `PartBuilder.hvacRatings` or `heating_supply_cfm`
  on the unit. Otherwise heating uses the rated supply. In the
  `unit-operating-model` example, high cooling supplies 1,900 cfm and
  heating supplies 1,800 cfm. Of that 1,800 cfm, 375 cfm comes from
  outdoors (`heatingOutdoorAirCfm`). Check both flows on a heating call
  in `thermal.unitOperatingModel`. Use `stagedUnits` to simulate them.
- Everything comes from `thermal.unitOperatingModel`, and capacity from the
  unit's published tables. A missing differential, minimum time, stage delay,
  humidity setpoint or release, or economizer limit stops the run, and the
  message names it.
- Nothing is extrapolated past a published table. A minute with the coil's air or
  the outdoor temperature outside it is worked at the table's edge and counted.
  A stage's airflow never moves, so it is held there only up to 3% outside, the
  airflow tolerance of the federal rating test (10 CFR 431 Subpart F,
  Appendix A, (6)(i), 80 FR 79670). The unit's warnings say how far out it is and
  how much the capacity changes with airflow there. Farther out, the unit is
  refused: correct the stage's airflow, or add the maker's rows for it.
- Outside the unit's own operating schedule it runs only on its night setpoints,
  with the outdoor air damper closed, and is off when none is stated.
  A unit that cycles all night may not start at the same minute each day.
  If EnergyPlus reports a severe warm-up convergence error, the thermal worker
  fails the run and leaves the saved loads unchanged, even when EnergyPlus
  exits with code zero. Check the zone and failed comparison in the log.
- `thermal.stagedRunResult` reads the saved result: hours in each mode, starts
  per hour, room temperature and humidity, unmet hours, outdoor air against the
  need, and hours a table was held at its edge. Its `notes` say what the
  simulation leaves out.
- A room's least and most temperature and humidity, and its hours above the
  humidity setpoint, are over the whole day. With a unit that is off at night,
  most of those hours can be ones it doesn't run. The same values with
  `occupied_` in front are over the hours the unit's own operating schedule runs
  it, and `hours_occupied` counts them. A unit with no schedule is occupied all
  day. On a day its schedule never runs it they are null, and `reasons` says why.
  A run saved before these were added has none.
- A run that takes longer than about 40 s answers `pending`. Send the same
  `bim_run_script` call again to read its result; the simulation runs once.
- A room on the unit's zone with an exhaust grille, and no supply diffuser while
  the unit's diffusers are in other rooms, gets no supply air here or in an
  ordinary `hvacMode: "auto"` run. It keeps its own loads, with no thermostat and
  no design load. The exhaust and the transfer air into it are not modelled, and
  a warning says so.
- It runs design days in one-minute steps. A two-room building takes about 0.7 s
  and 0.4 MB of results for each day, and a 21-zone one about 4.5 s. The thermal
  worker stops at 60 s (300 s at most) and returns up to 4 MB, so a weather-file
  run, or more days than fit, is refused before it starts.

### How much heat and moisture a room holds

Furniture, books and finishes store heat and moisture as well as the air does.
In a run of bare air a room's temperature moves degrees in minutes when a stage
switches, and the compressor starts too often. `roomCapacitance` states how much
a room holds, as multiples of what its air alone holds:

```ts
thermal.runEnergyPlus(ctx, {
  hvacMode: "auto", stagedUnits: ["RTU-1"], writeback: true,
  roomCapacitance: { heat: 6, moisture: 12, source: "furniture schedule", rooms: { "101": { heat: 4 } } },
});
```

- It is written as
  [`ZoneCapacitanceMultiplier:ResearchSpecial`](https://energyplus.net/documentation),
  one for each room. EnergyPlus takes heat and moisture separately. The CO2 and
  contaminant multiples stay at 1.
- An ordinary run uses bare air unless you give it, and its document stays the
  same byte for byte. Its loads hardly depend on it: on the Showcase, 10 times
  the heat moved the sum of room peaks by 0.1%.
- A staged run that isn't given one assumes 3 for heat and 10 for moisture, and
  says so in its warnings, its summary and the saved notes. Each is the least
  published for furnished rooms. For heat,
  [Lee and Hong (LBNL, 2017)](https://www.osti.gov/servlets/purl/1482546) give 3
  to 6 for light offices, 6 to 10 for typical ones and 10 to 15 for heavy ones,
  and suggest 8 when nothing is known. For moisture,
  [NREL/TP-5500-57441](https://www.osti.gov/servlets/purl/1219896) reports 10 to
  25 by type of room from an EPA study.
- The least is used because the multiple follows the air at once, and real
  furniture lags it by minutes. A high value hides short cycling. The published
  values were not measured on rooms cooled by a cycling unit.

Compressor starts depend on it, so compare two values before relying on them.
Both units here have two stages, on their hottest design day:

| Heat and moisture, times the air's | Example: starts, stage 1 / 2 | Room °F | Room % RH | Coil kWh | Showcase RTU-81: starts, stage 1 / 2 | Room °F | Room % RH | Coil kWh |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 and 1 (bare air) | 28 / 105 | 72.5 to 77.8 | 48.9 to 57.8 | 209.3 | 62 / 129 | 72.2 to 80.0 | 50.8 to 63.4 | 168.1 |
| 3 and 3 | 11 / 68 | 73.7 to 77.3 | 49.8 to 58.3 | 206.8 | 42 / 70 | 73.2 to 77.1 | 53.4 to 61.6 | 167.8 |
| 3 and 10 (assumed) | 4 / 55 | 73.7 to 77.2 | 49.8 to 59.6 | 207.6 | 37 / 59 | 73.1 to 77.1 | 54.3 to 61.0 | 168.5 |
| 6 and 6 | 6 / 46 | 73.9 to 77.1 | 49.8 to 58.8 | 208.0 | 30 / 40 | 73.6 to 77.1 | 53.6 to 61.1 | 168.1 |
| 10 and 10 | 3 / 36 | 73.9 to 77.1 | 49.9 to 58.8 | 206.9 | 21 / 24 | 73.8 to 77.0 | 54.3 to 60.7 | 167.8 |

The coil's energy moves by about 1% on these days and by less than 2% on the
humid ones. On the example's cool and dry day it goes from 18.5 to 23.5 kWh,
because free cooling and the first stage share a small load differently.
Furniture written as an `InternalMass` object instead (6 in of wood, 2 m² for
each m² of floor, as in the DOE reference buildings) leaves the example at 25 / 99
starts: its heat passes through a surface film first. So real rooms may cycle
more than any multiple above 1 shows. Stage 2 waits for 2 °F above the 75 °F
setpoint, so 77 °F is the sequence's own.

`npm run example -- staged-unit-run` compiles one, and Showcase sheet M-319
shows a recorded run.
