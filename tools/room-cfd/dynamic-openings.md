# Scheduled door and window airflow

Use this dry, single-room research study to compare a closed room with a
scheduled opening, wind reversal or cross ventilation. The agent sets
`withOpenings: true` in `thermal.planRoomExchange` or the `room-exchange`
example. Add `withTerminals: true` for balanced prescribed terminals.
A proposal cannot authorize a run or change geometry.

## Mechanical travel in the 3D cloud

Request `withOpenings` and `playbackFrames` together. The agent sees which
opening IDs have modeled motion and which are fixed or missing it. Check
the preview against the project before approving the case. The active
architectural bodies supply the moving parts, hinges, offsets, handedness
and travel limits. The script cannot supply geometry or authorize motion.

- Door leaves use the same swing, slide, fold or lift as the 3D model.
- Window operation (`architecture.window_operation`) is read from the
  instance or its type. Choose `CASEMENT_LEFT` or `CASEMENT_RIGHT` for a
  single panel, or `HUNG_BOTTOM` or `HUNG_TOP` for the moving pane of a
  `DOUBLE_PANEL_HORIZONTAL` window. Fixed, unspecified and incompatible
  glazing stays stationary. Review any proposed model correction separately.
- For an opening with known mechanical positions, include `travel` at every
  interval in its existing operator schedule. Zero is closed and one is full
  travel. A 45° position on a 90° casement has travel 0.5. For example,
  `{"fraction":0.025,"travel":0.5,"temperatureK":293,"pressurePa":0.1}`.
  A closed leaf requires zero free area. Detailed air-loop playback requires
  travel for each active opening. In other modes, omit travel for the entire
  opening if position data is unavailable.

Use `--publish` or `--viewer` after review. Play the temperature cloud in
**Thermal and Loads → Room CFD in 3D**. The viewer checks the room, model
revision, patch extents and hardware before drawing. Mechanical motion is
a visualization of the reviewed schedule. CFD still uses two pressure
bands and a fixed mesh. It does not resolve flow around a moving panel.

## Operator review

Follow [the local review procedure](room-review.md). Use a rectangular
space and the current authorized export for the same project and revision.
In the protected case, add one `openings` entry for **every** filled
rectangular wall door and window. The following three-interval example
uses synthetic window and door IDs. Replace these with the model IDs.

```json
{
  "openings": [
    {
      "elementId": "window",
      "dischargeCoefficient": 0.6,
      "schedule": [
        {"fraction": 0.025, "temperatureK": 293, "pressurePa": 0.1},
        {"fraction": 0, "temperatureK": 293, "pressurePa": 0.1},
        {"fraction": 0.025, "temperatureK": 293, "pressurePa": -0.1}
      ]
    },
    {
      "elementId": "door",
      "dischargeCoefficient": 0.6,
      "schedule": [
        {"fraction": 0.025, "temperatureK": 293, "pressurePa": -0.1},
        {"fraction": 0, "temperatureK": 293, "pressurePa": 0},
        {"fraction": 0.025, "temperatureK": 293, "pressurePa": 0.1}
      ]
    }
  ]
}
```

- Inspect adjacency, orientation and actual room-local extents in the
  review. The host derives them from the analytical shell. Unfilled
  holes, split fills, roof openings and glazed walls are outside this
  method. The limit is 12 openings and 24 total patches counting each
  opening twice and each mechanical terminal once.
- Supply one state per EnergyPlus zone interval beginning at the requested
  start. Verify operability. A fixed pane must have zero fraction throughout.
  Fraction means effective free area divided by gross rectangle area.
  Convert from sash travel or leaf angle and obstructions before input.
  Verify the discharge coefficient separately with measured or rated data.
- Supply the outdoor or adjoining space dry-bulb temperature and gauge
  pressure in Pa at the study room's floor, with one common reference.
  Include wind exposure once. If the pressure excludes wind, an exterior
  state can add `"wind": {"speedMps": 2, "coefficient": -0.4}` to contribute
  −0.96 Pa. The pressure coefficient must correspond to this façade and
  wind direction. The host cannot infer it from a weather file.
- For the default opaque enclosure, review the equivalent epJSON
  and the load assumptions. Remove separate infiltration, ventilation and fenestration
  objects. Only the solid CFD wall area contributes its convective heat.
  Apply the measured net port heat once. A closed aperture is an insulated
  no-flow insert. The equivalent construction still covers the entire
  parent face in EnergyPlus. This approximation omits glazing heat transfer,
  sun, leakage through closed seals and the storage of moving leaves.
- Verify the optional [prescribed mechanical flow](terminal-ports.md).
  A [BIM study](editor-study.md) with live air loops can request
  [estimated turbulence](room-rans.md), [zone humidity](humidity.md)
  and solar effects. Only exterior windows kept closed throughout can
  retain native glazing in the solar study. Review measured jet profiles
  and radiant probes separately. An adjacent space is a prescribed
  reservoir. Its temperature and pressure receive no feedback.
- Approve the exact fingerprint only after checking these assumptions.
  The host rechecks the space, openings, connected space identities and
  schedules on approval and readback. A changed binding withdraws the study.

## Method and interpretation

The pressure balance follows the orifice relation and stack-pressure
difference described in the EnergyPlus 26.1 Engineering Reference,
§13.1.3.3, “Linkage models”, including Figure 13.3 on vertical openings.
This implementation uses two equal-area midpoint strips and a single
room pressure unknown. For strip height z in metres above the floor,

```text
Δp = p_reservoir + 0.5 ρ Cp V² − p_room + ρ g z (T_reservoir − T_room) / 300
Q  = Cd A fraction sign(Δp) sqrt(2 |Δp| / ρ)
```

Use ρ = 1.2 kg/m³, g = 9.81 m/s² and the CFD Boussinesq coefficient
1/300 K⁻¹. At each trial use the latest EnergyPlus zone air temperature
and bisect on floor pressure until net opening flow balances. The two
bands can flow in opposite directions. With equal temperatures, two
opposing 2 m² openings at ±0.1 Pa, Cd 0.6 and 2.5% free area each have
two strips carrying 0.006124 m³/s each. Any closed strip transfers zero
mass and heat. With all strips closed, room pressure is indeterminate.

Each strip applies its flow across the full strip, approximating a
distributed opening. The mesh redistributes core cells to align edges
and mid-heights while preserving the cell budget, wall layers and maximum
spacing. If those constraints conflict, revise the spacing and replan.
A partially open leaf's local jet shape and motion are unresolved.

For an entering strip the scheduled reservoir temperature sets the total
sensible energy carried into the room. Foundation 14's
`externalTemperature` mixed boundary uses h = ρ |Q| cₚ / A with the
gross strip area A and cₚ = 1,005 J/(kg K). Free area is already in Q.
At face temperature T, the inward diffusive term h A (T_reservoir − T)
adds to the advective term ρ |Q| cₚ (T − 293.15 K). Their sum should equal
ρ |Q| cₚ (T_reservoir − 293.15 K). Both terms tend to zero as Q tends
to zero. Outgoing strips use zero normal temperature gradient. Recompute
the boundary on every trial, including reversals and restarts.

The solver checks actual mass and integrated heat at each entering strip.
Local density and thermal diffusivity may vary. Refuse an interval if the
time average of the absolute power error exceeds 0.05 W on any strip.
In `air.ventilation.records`, `temperatureK` is the mass-weighted face
temperature. Use the matched record in `air.openings.ports` for the
reservoir temperature.

Inspect `steps[i].air.openings` for pressure, fraction and per-band
`intoRoomM3s` (positive inward). Match each ID to `air.ventilation.records`
for measured kg (positive outward) and heat J (positive inward).
The replay includes both advection and inlet diffusion. Check each direction
before summing. Require flow convergence within 0.1% using a 0.00001 m³/s
denominator floor. Each strip must also pass the mesh and time sensitivity
limits for both flow and measured heat, using the same 0.05 W heat denominator
floor as the [room release checks](reviewed-exchange.md).
An unstable or unqualified window cannot support a design change.

With both engines installed, exercise the synthetic tests from here.
The optional refinement test simulates operator approval.

```sh
RUN_ENERGYPLUS=1 node --import tsx --test dynamic-openings.test.mjs
RUN_OPENING_REFINEMENT=1 node --import tsx --test --test-name-pattern="operator can review" dynamic-openings.test.mjs
```

## Live outdoor air and an open window in the same run

Select all three flags `withOpenings`, `withTerminals` and `withOutdoorAir`.
Bind the [live mixed-air pair](live-hvac.md) in the same protected case.
The supply and return already balance, so the opening pressure solve
balances the low and high bands independently. Each CFD trial updates both
the mixed supply and the opening bands using the current thermal estimate.

Check `air.ventilation.openingJ` against `envelope.openingW` times the
interval duration. EnergyPlus receives only that measured opening heat.
The supply and return heat already belong to the live system. Compare
their sum with native HVAC delivery after subtracting opening heat from
the combined CFD measurement. An intake fraction of zero is valid with
an open door, and an airtight interval can still have outdoor air at the
air handler. Review the schedules independently. This approximation
excludes unbalanced mechanical pressurization and duct pressure feedback.

## Detailed air loops and opening schedules

Use the read-only `room-study` example on a complete model. It detects
the opening IDs, modeled travel and connected equipment. For a custom
period use `thermal.planRoomExchange` with `withModelHVAC`, `withAirLoops`,
`withOpenings` and `playbackFrames`. The plan includes outdoor air. A
trusted host assembles the [air loops](live-hvac.md) from the current BIM
copy and binds each opening to the operator schedules. No agent-supplied
solver files or approval tokens are used. The person reviews the complete
case before execution and decides separately whether to release results.
Changing hardware, HVAC conditions or schedules requires a new review.

Check all opening and terminal edges together. This path supports one
room with up to 24 combined boundary ports, including fitted rooms. Each door and window
requires two ports. Use positive free area only on modeled operable leaves.
For playback, provide a travel value for every interval of each active
opening. Keep fixed windows closed. The effective area and position remain
separate measurements.

The host matches thermal inserts to scheduled element IDs before projecting
them to gross opaque wall faces. Any paired insert on the far side receives
the same treatment. Unrelated glazing in other zones is retained. With
[solar exchange](solar.md), eligible exterior windows kept closed for the
entire window retain native glazing. Other inserts omit solar gain and
heat transfer through closed leaves. Air crossing an opening sees a
prescribed reservoir. The model omits moving panel aerodynamics and
airflow feedback to adjacent zones.

At each iteration the air loops meter their own supply, return, intake and
relief. OpenFOAM balances the pressure bands independently. During each
interval sum the two band heat integrals per opening and compare their total
with `envelope.openingW` times elapsed seconds. The remaining ventilation
heat must agree with the native delivery overall and per handler, including
the [return adjustment](live-hvac.md#return-air-in-a-turbulent-room) in
turbulent cases. Keep the return and opening meters separate. For example,
60 J from openings in a 60 s interval gives 1 W of added heat.
The mechanical intake remains part of native supply. Any failed check
withholds the field.

With the EnergyPlus 26.1 Python API available and OpenFOAM Foundation 14
sourced, run `RUN_ENERGYPLUS=1 node --import tsx --test mixed-hvac.test.mjs`
in this directory to exercise both solvers on a synthetic room.

## Fitted openings

Use the installed `room-study` example on a saved space with modeled
supply, return and air-handler paths. For a custom clock request
`withModelHVAC`, `withAirLoops` and `withOpenings` together. The host
derives each jamb from the BIM and binds the protected schedules. Before
approving, compare the displayed room-local XY jambs with the footprint.
Check sill and head heights above the floor, connected air volume and
solid IDs. A change to the model or schedules requires a new review.

The [fitted mesh](thermal-foam.md#fitted-room-grid) cuts both horizontal
axes at the jambs and the vertical axis at sill, mid-height and head.
For oriented jamb displacement (dx, dy), the width is
L = √(dx² + dy²) and the outward unit normal is (dy, −dx, 0)/L.
A band of height h covers Lh. Positive inward volume flow Q gives velocity
−Q/(Lh) along that outward normal. Free area enters the pressure law once.
Both grids must recover the full surface area of each band. An obstructed
or overlapping port fails preparation.

For example, the synthetic window from (3.5, 2) to (2.5, 3) m has
width √2 m. A 1 m high band occupies √2 m². The room has 12 m² of
floor area and 2.5 m clear height. A 1 m³ cabinet leaves 29 m³ of air.
Exercise the example with both engines configured from the repository root.

```sh
RUN_ENERGYPLUS=1 node --import tsx --test tools/room-cfd/fitted-openings.test.mjs
```

This path supports one vertical-walled zone with a level floor and top,
rectangular inserts and fixed axis-aligned obstructions. Grilles retain
the existing terminal constraints. A diagnostic run alone cannot authorize
publication. Check wall and time refinement before using the results.
