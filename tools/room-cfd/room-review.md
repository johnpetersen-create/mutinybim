# Run a local reviewed heat study

See [in-app study review](editor-study.md) to launch the same workflow in a configured editor.

This is a trusted operator adapter for [reviewed exchange](reviewed-exchange.md). Use it on an isolated Linux host with both solver environments installed. The terminal and current case file must be under a human operator's control. Never give the script, agent process or an untrusted workspace write access to either. There is no network or identity service here.

## Start from an authorized BIM model

1. Have the agent run `thermal.roomTerminals(ctx, { spaceId })` and inspect
   the room mapping, `hvac.sources`, and any issues. Resolve missing values
   through a reviewed model edit using the equipment schedule or product data.
   The read and planning examples make no changes.
2. Run the `room-exchange` example with the selected `spaceId` and
   `withModelHVAC: true`. This requests both terminal flags automatically.
   Use `caseId` for a specific site design day. Otherwise the operator sees
   the first authored design day in the review. Add `playbackFrames` for 3D.
   Save the plan value as plan.json.
3. The trusted host supplies the current, authorized model from its own
   storage. In a host integration pass `current: () => ({model: readCurrentModel()})`
   to `reviewedExchange`. For the local adapter the protected current.json can
   be the native model snapshot itself. The host compiles EnergyPlus inputs
   in memory. It refuses separate solver, terminal and node overrides.
   For optional inputs use an object with `model` and only the requested
   `epw`, `jets`, `openings`, `occupied` or `radiation` supplements.
4. Use the same approval command below. Review the derived zone, schedules,
   input sources, warnings, fallback assumptions and flow balance before
   authorizing. Each read rebuilds the case against the current model.
   Match project identity, revision and fingerprint again before publication.

### Engineering limits

Use one vertical-walled room with matching surface IDs, site location and a design
day or protected weather. The [terminal mapping](terminal-ports.md) uses
supported ceiling, wall and floor terminals. Balanced prescribed conditions
can use multiple terminals. For live air handlers or VAV boxes use
[detailed air loops](live-hvac.md#detailed-air-loops-from-the-bim-model).
For ideal loads with outdoor air or a live jet, select a single supply and
return pair. The ideal projection treats adjacent faces as adiabatic and
excludes detailed plant control and solar gains through glazing. Confirm
compiler defaults and thermostat limits. Unknown supply temperatures and
clear areas block the study.

For a polygonal footprint or internal solids, inspect the local vertices
and solid element IDs with `room-mesh`. Compare the volume and active cells
in both grids. Only the connected air participates. Supported solids are
fixed, insulated and axis-aligned. The envelope retains gross thermal areas.
For doors and windows use the [detailed air loop workflow](dynamic-openings.md#fitted-openings).
Radiation, jets and interzone studies still require the box workflow.

## Use an existing thermal export

1. Have the agent use the existing room-exchange example and supply the current space and host case IDs. Save just the report's value (the object with status review) as plan.json. It contains no solver inputs.
2. The operator independently selects a protected current.json for the authorized project and branch. Include the full native model snapshot as model, a trusted single-zone export as epJSON, optional weather text as epw and a source record. For example, a source record could be `{"modelId":"lab","revision":42,"spaceId":"s1","caseId":"winter","zone":"Study"}`. Derive it from the thermal export's provenance. Do not trust an agent to establish this mapping. Verify axes, construction, gains, schedules, weather, clock and solver selections in that export. Never use a file path as weather.
3. Run the command from the repository root in a private operator terminal. The agent and operator may use different machines. Keep the trusted export and the terminal on the operator side.

```sh
node --import tsx tools/room-cfd/room-review.mjs plan.json current.json
```

The terminal shows the host-derived review summary and input fingerprint on stderr. Read the case and limits before deciding. To decline press Enter. To authorize one run enter the complete displayed fingerprint at the prompt. A pipe, approval argument or field on the plan cannot approve. Ctrl-C cancels. The host reads the protected binding again before starting, every five seconds and before release. Replace the current file atomically on changes. Remove it to revoke access. An offline snapshot cannot detect project changes that its publisher has not propagated.

Stdout returns a JSON receipt. Exit zero means the exact numerical protocol passed for the research window. A nonzero exit may carry a declined, stale, cancelled, failed or one-way result. Never label that as paired evidence. Keep authorized output private and revalidate the fingerprint before reuse. A saved copy cannot be revoked. Share only the approved evidence with the agent for interpretation. Neither the adapter nor the solver writes design changes.

Use regular files. The plan is limited to 16 KiB and the protected case to 64 MB. The host's smaller thermal and weather limits still apply. For regression tests run `node --import tsx --test tools/room-cfd/room-review.test.mjs`.

For prescribed ventilation see [balanced terminal cases](terminal-ports.md). The selected input mode determines who supplies terminal geometry and flows.

The review also lists [occupied-zone samples](reviewed-exchange.md#occupied-zone-air-samples).
Use the default grid or set `occupied` in the protected current.json to
select a grid or explicit seat coordinates. Check those locations before
entering the fingerprint.

For [mean radiant and operative estimates](reviewed-exchange.md#mean-radiant-and-operative-temperatures),
pair the plan's `withRadiation` request with a protected `radiation` record.
Review the method, the clothing surface temperature in K and the assumption
that grilles radiate at the surrounding face temperature before approval.

For an ordered return-to-supply loop across two to four rooms, follow the
[interzone review](interzone.md). The operator approves the complete route once.

For scheduled [door and window airflow](dynamic-openings.md), request
`withOpenings` and review every protected opening schedule, pressure
reference, effective area and mesh before authorizing the study.

For a [temperature and velocity playback](field-report.md), match
`playbackFrames` in the plan and the protected case. Review the
export scope before signing and use `--html` for an offline section.

For automatic [terminal mapping](terminal-ports.md#map-placed-terminals-from-the-model),
request both `withTerminals` and `withModelTerminals`. Check the independently
derived model faces, effective opening dimensions and balanced flow on the
operator terminal before approving the study.
