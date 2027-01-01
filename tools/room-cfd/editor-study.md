# Review a BIM room study inside Mutiny

## From the agent to the operator

1. Save and sync the model. Run the read-only `room-study` example for one
   space. An agent can also call `thermal.proposeRoomStudy(ctx, { spaceId })`
   with a complete read. Inspect the returned plan. If it reports missing
   inputs, review `room-terminals` and propose any corrections separately.
2. Share the active editor address with its fragment replaced by the
   returned `editorFragment`. It identifies the model, revision, room and optional
   physical questions and study window. Keep this link within the authorized project. It opens
   **Thermal & Loads → Room CFD in 3D**. A person can also select a room
   here without an agent link.
3. Prepare the study. The host reads the current saved copy and runs
   the installed example again. The request cannot supply a model,
   executable script, solver input file, approval or publication path.
   Check the room, revision, HVAC sources, weather, design day, warnings,
   area and temperature assumptions, run limits and release scope.
4. Decline or use the operator key to **Approve and run**. The decision
   applies only to that fingerprint. The host permits one active study.
   Cancel if the design or assumptions need to change. Reopen the same
   room with the same options and prepare again to reconnect in the same session.
5. A qualified result still needs a separate decision. Discard it or use
   **Publish to this copy** to replace the previous release. Readers of
   this model copy can then view the field. See [3D playback](field-report.md).
   Incomplete, failed, stale or one-way results cannot be published.

By default a study covers two one-minute intervals from the start of the
project design day with four playback samples per interval. The planner
starts at 600 air steps per interval and a maximum cell width of 0.5 m.
Review the adaptive limits before approval. Both wall grids can use up to
1,000 steps per interval and the refined run up to 2,000. The worker
withholds results if it cannot meet the Courant and convergence checks
within the approved limits. Review the net air volume, excluded probe count and obstruction IDs
when the room has a polygonal outline or solid furniture. The
terminal and equipment restrictions in [room review](room-review.md)
still apply. A configured workstation needs no user-prepared solver file
for a complete supported model. A room with doors or windows also needs
reviewed pressure, reservoir and opening schedules. For a fitted room,
check the two jambs of each opening against the local room outline and
the vertical extents against the floor. The planner selects detailed air
loops for these cases. See [fitted openings](dynamic-openings.md#fitted-openings).

## Request other operating conditions

Use the same read-only example or call the kit with the selected space ID.
This example studies twelve minutes starting at 08:00 local simulation time.

```ts
const proposal = thermal.proposeRoomStudy(ctx, {
  spaceId, start: 480, intervals: 12,
  withTurbulence: true, withHumidity: true, withSolar: true,
})
```

Each physics option is independent and off by default. All three require
connected, balanced detailed air loops and adaptive time steps. The agent
can propose a single question or all three together. Check a refused plan
before sharing a link. No flag gives the agent permission to run or publish.

- [Turbulent flow](room-rans.md) uses an estimated inlet profile. Check
  measured diffuser throw, speeds and wall y+ before trusting the pattern.
- [Zone moisture](humidity.md) reports a well-mixed relative humidity
  range and peak dew point. Exterior opening moisture follows the measured
  air transfers. There is no spatial vapor or condensation model.
- [Solar exchange](solar.md) retains native glazing only for exposed panes
  that stay closed throughout the whole window. Check shade geometry,
  orientation and solar time. A moving pane does not retain closed-glass
  gain during the closed portion of its schedule. Compare a separate
  closed case where this matters.

Use an integer first minute and 1–48 consecutive one-minute intervals in
the same day. The planner tries four, two and then one playback frame per
minute to stay within 500,000 dense cell samples. It refuses if even one
frame per minute would exceed the limit. This never coarsens the CFD
timestep. Playback seconds are relative to the start of the study. EnergyPlus
runs the lead-in. CFD starts from still air and carries forward its accepted
state. Do not splice independent starts into a continuous transient.

The private review lists the actual window, assumptions, schedules and
limits. Check the measured flow, moisture and solar evidence before a
separate publication decision. The public field remains temperature and
velocity. The source case and numerical report stay on the trusted host.

## Configure a private host

Use an isolated Linux machine or service account with a trusted checkout,
its installed dependencies, Node with tsx, EnergyPlus 26.1 and OpenFOAM
Foundation 14. Load the OpenFOAM environment and make the EnergyPlus Python
API available on PYTHONPATH before starting the server. The worker runs
in a separate process. Provide OS isolation from private services, credentials
and untrusted writes. A frontend bundle alone cannot run a study.

The feature is opt-in. Configure these settings on the server only.

| Environment variable | Value |
|---|---|
| `MUTINYBIM_ROOM_WORKER` | Absolute path to the installed `tools/room-cfd/room-study-worker.mjs` |
| `MUTINYBIM_ROOM_RELEASES` | Absolute path to an existing private directory writable by the server, outside uploads and public roots |
| `MUTINYBIM_ROOM_OPERATOR` | Random operator key of 32–256 printable non-space ASCII characters, provisioned independently of the agent |
| `MUTINYBIM_ROOM_LONG_RUN` | Optional. Set to `1` only on a dedicated host to allow extended total runtime for studies longer than two minutes |
| `MUTINYBIM_ROOM_INPUTS` | Optional absolute path to a separate private directory of operator-approved [opening schedules](dynamic-openings.md) |

Never put an operator key in a script, model, URL, log or client build.
The authenticated web host requires same-origin HTTPS, an editor session
and write access to the exact copy. Use the local development host only
for disposable data on loopback with no external authority. Never expose
a development solver to other machines.

By default the whole solve is limited to 30 minutes. On an extended
host, allow five minutes for setup plus fifteen per simulated minute for
the three refinements, at most 725 minutes. The operator reviews the budget
as part of the fingerprint. Each exchange still has 300 seconds and 12
trials, including retries. The host watches the job for one additional
minute to allow worker setup. Changing the duration or physics needs
a fresh review. A timeout preserves the previous release.

The optional schedule file is named with the base64url-encoded model ID
followed by `.json`. It holds `modelId`, `revision`, `spaceId` and
`openings` for the selected study. Replace it atomically for the next room
or revision. For a nonzero start it must also contain the same zero-based
`start` minute. The schedule must have exactly one row per interval for
each opening. A mismatched file invalidates the request.

Reviews and unpublished results expire after ten minutes each. The host
rechecks authority and inputs throughout the run and before publishing.
The queue is local to a single server process. Restarting it cancels
unpublished work. Published data stays in the private release directory.

## Verification

Run `node --import tsx --test --test-concurrency=1 tools/room-cfd/room-study-*.test.mjs`
from the repository root. The tests cover the script link, strict input
checks, model changes, access revocation, cancellation and publication.
Actual solver qualification depends on a supported case and a configured host.

### Commission the worker before project use

On a dedicated Linux test host, source OpenFOAM Foundation 14 and put
the EnergyPlus 26.1 installation on `PYTHONPATH`. From the repository root
run the following opt-in check. It can use the full 30-minute job budget.

```sh
RUN_FITTED_QUALIFICATION=1 node --import tsx --test tools/room-cfd/fitted-qualification.test.mjs
```

The fixture exercises a translated room with a diagonal window, a sliding
door, a solid cabinet and four VAV terminal plates. The test obtains the
agent plan, checks the actual review, authorizes only its synthetic
fingerprint and attempts the reference cavity, both wall grids and time
refinement. It requires eight frames with a valid model binding. It has
no publication or production model access. A skipped check is not a pass.

For detailed turbulent rooms, run the following checks separately on
the same host. These use synthetic BIM and native solvers. Start with a
48-minute morning EnergyPlus replay and a three-minute core-grid exchange.
The second command runs twelve coupled minutes from both 05:30 and midnight.
The optional 48-minute core-grid run checks every VAV interval and playback time.
The last two commands run the independent cavity and round jet, both wall
grids, the halved timestep and private field checks. The one-minute
open-door case and its closed control each need four frames. The
three-minute test needs twelve frames through opening and closure.

```sh
RUN_ENERGYPLUS=1 node --import tsx --test tools/room-cfd/advanced-room.test.mjs
RUN_LONG_ROOM=1 node --import tsx --test --test-name-pattern 'couple 12 VAV' tools/room-cfd/advanced-room.test.mjs
RUN_EXTENDED_ROOM=1 node --import tsx --test --test-name-pattern 'couple 48 VAV' tools/room-cfd/advanced-room.test.mjs
RUN_ADVANCED_QUALIFICATION=1 node --import tsx --test --test-name-pattern 'independent references' tools/room-cfd/advanced-room.test.mjs
RUN_LONG_QUALIFICATION=1 node --import tsx --test --test-name-pattern 'qualify the daylight transient' tools/room-cfd/advanced-room.test.mjs
```

A core-grid run or an EnergyPlus replay alone cannot qualify a study.
Every requested minute must pass on each grid. In turbulent rooms with
detailed air loops, review the [measured return transfer](live-hvac.md).
This signed heat adjustment accounts for the local return air temperature
in the zone balance. The mixed zone still supplies the coil and plenum
conditions. Check each handler and the room total. Disagreement after
the adjustment above the larger of 5% of native delivery and 0.1 W
blocks release. Review terminal locations and zone mixing. Compare
the intake, relief and measured return conditions over the full period.

A refinement refusal reports the first failed comparison, the value
and its limit. Per-interval comparisons count minutes from one at the
start of the study. The terminal comparison includes signed plate and
opening transfers as well as totals. Inspect both mass and heat across
grids. A small net heat rate can mask a larger change at a single port.

A native air-loop balance refusal can occur during the EnergyPlus
baseline before CFD starts. Check supply and return, intake and relief,
and every branch of the serving handler, including other zones. The
handler flow and branch sum must agree within the larger of 0.00001 kg/s
and 0.1% of handler flow at each system sample. Check transitions in VAV
demand and system convergence. Do not average away a rejected sample.

Keep private scratch space on a volume with appropriate access controls,
capacity and a cleanup policy for process or machine failure. The host
removes job directories after worker exit, including cancellation. A
forced shutdown of the host itself may prevent cleanup. Check access with
authorized, unrelated and revoked accounts on the deployment. Verify an
operator can decline, cancel, discard and publish on a disposable copy.

### Decide whether the result is useful

1. Confirm the selected room and thermal zone, meter and coordinate units,
   active design day, occupancy, terminal areas, flow split and AHU control
   sequence against the project. On a shared system the energy model keeps
   the other zones. Only the selected zone gets a CFD field. Resolve
   missing links and inferred values with the project engineer.
2. Review the two pressure bands per opening and the time series for
   pressure, wind, temperature, effective free area and hardware travel.
   A BIM leaf angle alone cannot establish a pressure or flow coefficient.
   Check the selected turbulence, solar and moisture assumptions against
   the actual room and its operating conditions.
3. Compare the measured Courant peak, mean air disagreement and maximum
   mesh and timestep changes with the limits shown before publication.
   Rejection preserves the previous release. Check the smallest adjacent
   volumes, equipment data and opening conditions for stability failures.
   Check host load and runtime capacity for timeouts. Review local heat
   and mass flows and try finer spacing through the reviewed exchange
   workflow if refinement fails. Never scale the design flows to pass.
4. Treat the editor's initial two minutes as a startup study. A numerical
   pass cannot establish steady operating conditions. Compare independent
   core meshes, longer operating histories, measured room temperatures,
   air speeds and terminal data before relying on a placement decision.
   Escalate measured jets on irregular meshes, moisture stratification,
   condensation, moving fluid boundaries or interacting adjacent spaces
   to a method validated for those effects.
