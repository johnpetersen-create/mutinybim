# Turbulent airflow in a BIM room

An agent can request `withTurbulence: true` in the
[room study](editor-study.md) to screen a room with detailed live air
loops. It works with the supported sealed enclosures and with scheduled
opening bands. Review the saved model, supply and return paths, plate
dimensions, actual schedules, inlet assumptions and wall treatment before
approving the fingerprint. Publication requires another decision after
the numerical checks. Studies without this flag retain their existing
flow model.

## What enters the solver

The host builds the Foundation 14 realizable k-ε Reynolds-averaged
Navier–Stokes (RANS) model. This is an estimate for uniform plate flow.
The [measured jet study](jet-profile.md) is the path for manufacturer
throw data, observed axial decay and prescribed discharge direction.
The two paths cannot be combined.

Each plate and each opening band uses its own clear rectangle. For
width w and height h in metres the hydraulic diameter is
D = 2wh/(w + h). The preliminary mixing length L is 0.07D. D for a
diagonal opening uses the actual along-wall width. Free area sets the
orifice flow spread across the band. The mesh stays fixed.

Each trial reclassifies incoming and outgoing bands and applies the
approved VAV split to measured supply flows. Mass flow divided by
inlet density and patch area gives normal speed U in m/s. Inlet density
uses the room's Boussinesq law. Intensity I is assumed to be 5% at a
supply and 10% at a band. These screening values need a project check.

- Turbulent kinetic energy k = max(0.00001, 1.5(UI)²) in m²/s².
- Dissipation ε = 0.09^0.75 k^1.5 / L in m²/s³.
- Initially still air and reversed returns use k = 0.0001 m²/s² and
  ε = 0.00001 m²/s³. At low velocities the floor can dominate.
- Walls and fixed obstructions use wall functions. Closed ports carry
  zero mass. The operating conditions are recomputed on restart and
  retry, preserving the accepted interior k and ε fields.

For a 0.5 m square supply at 1 m/s, D = 0.5 m, L = 0.035 m and
k = 0.00375 m²/s². The corresponding ε is about 0.00108 m²/s³.

## What to check before release

Run the [reference round jet](jet-profile.md#independent-free-jet-control)
as well as the cavity and the three room refinements. The worker checks
both turbulence transport equations at every substep, requires finite
positive endpoint fields and records the range of dimensionless wall
distance y+ over each wall and obstruction. A missing measurement, an
unconverged linear solve or invalid interval evidence blocks release.

Compare the volume-weighted endpoint means of speed and k independently.
Each absolute change is divided by the refined mean with reference floors
of 0.01 m/s and 0.0001 m²/s² to protect near-still comparisons. The larger
fraction enters the same 15% wall-grid and 5% timestep checks as the
thermal quantities. The existing mass, heat, pressure and Courant limits
still apply.

These checks test numerical sensitivity. The independent jet cannot
establish the throw of an installed diffuser. Inspect wall y+ against
the intended wall treatment, especially near obstructions, walls with
weak air movement and jets impinging on surfaces. Validate the core mesh,
independent inlet data, measured room speeds and temperatures for the
operating period. The transient model estimates mean flow and omits
resolved eddies and swirl. Near-wall heat transfer and local peak speed
remain sensitive to inlet assumptions and wall spacing.

With Foundation 14 sourced and the EnergyPlus 26.1 bindings on
`PYTHONPATH`, run the focused regressions using the following command.

```sh
RUN_ENERGYPLUS=1 node --import tsx --test --test-isolation=none tools/room-cfd/room-rans.test.mjs tools/room-cfd/jet-profile.test.mjs tools/room-cfd/live-jet.test.mjs
```

The short two-way test uses the core mesh and exercises both opening
states. Only the reviewed workflow can qualify a result using all grids.
