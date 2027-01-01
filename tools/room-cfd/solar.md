# Solar effects in a fitted room

Request `withSolar: true` on `thermal.proposeRoomStudy` or a reviewed
`thermal.planRoomExchange` with the model's detailed air loops and adaptive
steps. Choose the solver clock to cover the sun position being studied.
Check the saved BIM site, true north, case date, time zone, design-day sky
or trusted weather, wall absorptance, glazing U-factor and solar heat gain
coefficient. Inspect the compiler warnings, retained windows, opaque
substitutions and shading omissions before approving the fingerprint.

## Geometry and energy accounting

- The thermal compiler supplies `Building.solar_distribution`, exterior
  faces, shade geometry and glazing constructions. EnergyPlus 26.1 resolves
  the sunlit fraction and irradiance at each exposed surface. Concave rooms
  may use FullExterior. Inspect this distribution before using the result.
- Schedule every opening. Only simple exterior window panes that have
  zero free area and no travel for the entire study retain native glass.
  The compiler's opening ID, surface ID, host face, position, area and
  both pressure strips must agree. A moving pane uses the equivalent opaque
  host even when temporarily shut. Review the omitted inserts in the
  warning list. A zero-flow interval cannot restore omitted optics.
- On a retained host the reported area covers the complete CFD face.
  Its EnergyPlus replacement flux uses the wall area minus glass. The
  native window film remains active. Its measured convection, positive
  into the room, goes once to the adjacent OpenFOAM cells. Foundation 14
  `patchCells` selects those cells from the two sealed strips. Each
  `heatSource` distributes the pane's signed watts by local volume. Neither
  mass nor advective or diffusive port heat may cross these strips.
- Incident power is the sum of each exposed host's net area times its
  incident irradiance plus the native window terms. Transmitted solar
  radiation heats the EnergyPlus surfaces and affects their next
  temperatures. Adding this power directly to CFD air would count the
  gain twice. The room ledger keeps glass convection separate from
  mechanical delivery, opening flows, opaque walls and internal gains.
- The sum of absolute changes in glass convection may not exceed 0.05 W
  between the applied and measured trial. Compare the same pane identities,
  irradiation and shading across grids and timesteps. Check pane temperature,
  pane convection and absorbed surface solar power in the refinement study.
  The operator sees peak incident and transmitted power and the integral
  of transmitted power over the study. Zero transmission at night does
  not imply zero glass convection.

Window convection uses the EnergyPlus zone air film. CFD does not feed back
local velocities at the glass. The adjacent cell source approximates its
distribution. No moving optics, interior blinds, ray tracing through CFD
obstructions, surface condensation or local window comfort certification.
Check site observations and run the mesh and timestep comparisons before
using a particular case.

## Reproduce the checks

With Foundation 14 sourced and EnergyPlus 26.1 on `PYTHONPATH`, run

```sh
RUN_ENERGYPLUS=1 node --import tsx --test --test-isolation=none tools/room-cfd/solar.test.mjs tools/room-cfd/face-ledger.test.mjs
```

The synthetic case compares day, night and a shaded diagonal window.
A short turbulent trial exercises the actual source and its heat balance.
It does not approve a study or publish a field.

Use the EnergyPlus 26.1 Input Output Reference and the case variable
dictionary for the surface measurements, including the sign of
`Surface Inside Face Convection Heat Gain Rate`. The OpenFOAM Foundation
14 sources `heatSource.C` and `patchCells_zoneGenerator.C` describe cell
selection and source normalization.
