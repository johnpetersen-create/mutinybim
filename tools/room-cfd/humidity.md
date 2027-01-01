# Moisture in a reviewed room study

Ask the agent for `thermal.proposeRoomStudy(ctx, {spaceId, withHumidity:true})`
on a saved model with detailed air loops. The worker reads zone and site
conditions from the same EnergyPlus run as the sensible exchange. Review
the weather or design-day humidity, internal latent gains, equipment,
opening reservoirs and free areas before approving. The private review
reports the range of zone relative humidity and the maximum dew point
over the requested intervals. Release remains a separate decision.

## What the calculation covers

EnergyPlus 26.1 solves one well-mixed moisture balance. OpenFOAM supplies
measured dry-air masses at the two bands of each exterior opening. Supply
and return node humidity and mass are metered on each serving air handler.
Outdoor intake and recirculation already affect the mechanical supply in
EnergyPlus. Adding a second outdoor source would double count that water.

The approved schedule sets the entering dry-bulb temperature. The outdoor
humidity ratio comes from the site conditions at that time. Exhaust uses
the current room humidity ratio. A warm stream can enter at one band and
leave at another. Each signed measured mass is counted exactly once.
Summing inward dry-air mass times site humidity ratio and subtracting
outward dry-air mass times room humidity ratio gives the signed water mass.
The worker divides by interval length and multiplies by EnergyPlus vapor
enthalpy, `2500940 + 1858.95 T` J/kg with T in degrees Celsius, to drive
a dedicated fully latent, fuel-free source. It reads back both latent and
sensible power and clears the source on every native predictor. The
opening transfer must agree with the corrected zone state within 0.05 W.

The zone moisture equation uses supply vapor flow less dry mass flow
times the corrected zone humidity ratio. The return node can still hold
the previous state during the HVAC callback. The worker retains this
separate return measurement for refinement checks. It also checks
the change in storage against the change in water sources between the
native predictor and each trial. Both replays have identical history.
Subtracting the default third-order balances cancels the three preceding
states, leaving `(11/6) ΔW / Δt`, where ΔW is the difference in humidity
ratio between replays. Each source is divided by its own zone dry-air
mass. The tolerance is 1% of gross transfer with a 0.05 W equivalent floor.

## Boundaries and verification

The supported balance requires one HVAC step per zone interval, standard
zone air capacitance and the default third-order EnergyPlus algorithm.
The worker checks RH against the shared mechanical psychrometric engine.
It rejects saturated room air, wet incoming conditions beyond saturation,
opaque or retained glass surface temperatures at or below dew point, interior apertures,
changed meter identities and unconfirmed transfer. Check glass and
unmodeled cold bridges separately. A surface check cannot rule out local
condensation. The CFD field remains dry and has no spatial humidity,
moisture buoyancy, condensate or material moisture transport.

With the pinned EnergyPlus bindings on `PYTHONPATH` and the Foundation 14
environment sourced, run the test from the repository root.

```sh
RUN_ENERGYPLUS=1 node --import tsx --test tools/room-cfd/humidity.test.mjs
```

The test uses a synthetic angled room with an active VAV, window and door.
It checks signed 100 W perturbations, no sensible leakage, missing opening
authorization and the transition to closed apertures. This core-mesh check
does not release a field. Each actual study must pass the mesh and timestep
comparisons and review against project measurements.
