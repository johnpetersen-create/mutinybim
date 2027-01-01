# Synchronizing a sealed thermal zone

This internal process links the [EnergyPlus hook](energyplus-exchange.md), [thermal worker](thermal-foam.md) and existing fixed-point interface under tools/room-cfd. It takes an already authorized case. Its window is a numerical trial. It cannot approve itself or publish a qualified result.

1. Run the original zone with native convection for the complete requested window. Save that parent. The worker derives patch IDs and areas from the epJSON vertices and checks dimensions and area against the approved box.
2. Start the air at the zone's initial temperature with balanced hydrostatic pressure and no velocity. Subsequent steps retain the accepted flow state. EnergyPlus owns envelope conduction, radiative exchange and internal gains. Only the sensible convective component is transferred to the air. Variable occupant splits that change with candidate conditions require a different contract.
3. For each zone interval iterate from its unchanged checkpoint. Hold the candidate inside temperatures during the air substeps. Divide each integrated patch energy by the zone duration. Return the opposite sign to the solid and the same heat to the EnergyPlus zone. Check actual readbacks. EnergyPlus has no general rollback, so each process reproduces the entire accepted history from the original input. Reject even one changed prior measurement. A fresh run from a different thermal history can never satisfy this check.
4. Start temperature relaxation at 0.8. Require maximum change ≤0.005 K, maximum change in rate ≤0.05 W and total absolute interface imbalance ≤0.00001 W. Reject a Courant number above 0.5 and a sensible imbalance above the larger of 0.05 W or 1% of absolute heat throughput. Allow 12 trials and 300 s per interval, subject to the overall job deadline.
5. On convergence keep the exact last pair and advance once. A failed step returns the native parent with a diagnostic and no partial paired result. Failure to obtain even the parent stops the run. External cancellation discards the job.

Run `RUN_ENERGYPLUS=1 node --import tsx --test tools/room-cfd/coupled-window.test.mjs` with Foundation 14 sourced and EnergyPlus 26.1 on PYTHONPATH. The uniform-grid control checks state, directions, conservation, cancellation and fallback. Its coarse wall flux is deliberately unqualified. Require independent cavity and room refinement checks before reporting a study. The first zone step begins from a mixed, still CFD initialization. Run enough preceding coupled intervals to remove startup effects before interpreting results.

## Adaptive air steps

Request `adaptiveTimeStep: true` with `thermal.planRoomExchange` for one
room. The agent uses this mode by default for model-derived HVAC. An
explicit false keeps the original fixed count. Interzone loops retain their
fixed common clock. The operator reviews `timeControl` and approves the
fingerprint before either engine runs. The requested `substeps` is a floor.
The review shows the nominal boundary estimate when a zone frequency is
available. Screen design terminal flows and every scheduled opening at
300 K reference room air, using both wall grids. For a fitted model HVAC
study above the 0.4 target at the requested count, start both grids at the
approved cadence ceiling. Review `initialBaseSteps` and the possible budget
conflict flag `nominalAboveLimit`. A forecast never replaces the checks at
actual operating flow and room temperature.

The host keeps the zone clock fixed and uses a uniform air step per trial.
For the current supply, return, exhaust and opening patches, divide the
absolute normal speed times the air step in seconds by the adjacent cell
depth in metres. This estimates a normal crossing, so it cannot capture
interior acceleration. The solver checks the measured peak as well.
In fitted rooms it also reads the last flux field with the Foundation
CourantNo function object. A pre-step log alone misses that endpoint. See
OpenFOAM Foundation 14, `applications/modules/basicFluidSolver/basicFluidSolver.C`,
`correctCoNum`, for the cell flux and volume definition.

When either peak exceeds 0.5, multiply the base count by the peak divided
by 0.4 and round up to preserve the frame cadence. The 0.4 target gives
headroom for velocity changes. The hard ceiling stays at 1,000 base steps
and 2,000 for the final time refinement, reduced when necessary to retain
evenly spaced frames. If 0.4 cannot fit, try the ceiling only when a linear
estimate can still reach 0.5. Otherwise return a diagnostic. The code
never scales a terminal flow, area, zone duration or tolerance to fit.

For example, 0.01 m³/s through a 0.25 m² port gives 0.04 m/s. Two steps
over 60 seconds across 0.5 m cells give an estimated Courant number of 2.4.
The first correction is 12 steps. The native test then detects a higher
interior peak and repeats from the same checkpoint. Rejected attempts never
advance either solver or supply samples to the published field.

Each change clears the coupling history for that interval. Compare both
meshes at the same count and refine time at twice that count. A later peak
invalidates previous comparisons on a different schedule. Retries and
repeated prefixes share each stage's original 12 attempts and 300 seconds
per interval. The complete job defaults to 30 minutes. A dedicated [extended host](editor-study.md#configure-a-private-host) can offer more total time, disclosed at approval. All existing
conservation, convergence, mesh and playback gates still apply. Inspect
`steps[].timeStep` for counts, step duration, attempts and adjustments.
`diagnostics.timeSteps` records all three comparisons and
`substepsByInterval` gives the final counts for qualified adaptive results.

Run `RUN_ENERGYPLUS=1 node --import tsx --test tools/room-cfd/air-steps.test.mjs`
with the same native prerequisites as above.


## Coupling a fitted room with live terminals

A low-mass surface can oscillate between warmer and colder estimates.
For fitted model HVAC and detailed air loops in rectangular rooms,
the exchange updates the relaxation weight with
vector Aitken acceleration. Given consecutive raw temperature residuals
a and b, multiply the previous weight by −a·(b−a)/||b−a||². Keep it
between 0.1 and 1 and retain the previous weight for negligible changes.
This alters only the next estimate. A small relaxed update cannot satisfy
the raw 0.005 K temperature or 0.05 W heat checks.

For turbulent detailed air loops, predict the next interval's operating
point using the last accepted wall heat rates and return transfer.
Initialize opening heat and water exchange at zero for that prediction.
Opening schedules, current weather and live HVAC are evaluated anew.
Keep the EnergyPlus prefix identical and remeasure all fluxes before
acceptance. The initial interval still uses the native operating point.

Start the next refinement with the preceding grid's converged wall,
opening air and equipment conditions for the same interval. Recompute
all loads, flows and fields from the original case and that grid's own
accepted history. Reject differing IDs, areas, clocks or parent runs.
Every grid still requires at least two independent coupled trials.
