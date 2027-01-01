# Live EnergyPlus supply and return

Use this research mode to see how a zone thermostat responds to heat transferred through the room walls. The [reviewed host](room-review.md) takes the same agent-generated room plan with `spec.withTerminals` set to true. Only the trusted case file can name live nodes. Include these fields alongside the authorized model, source and epJSON. The coordinates below fit a 3 × 3 × 2.5 m box with a 1 m core cell limit and the standard wall refinements.

```json
{
  "liveHVAC": {"supplyNode": "Supply", "returnNode": "Return"},
  "terminals": [
    {"id":"west","kind":"supply","patch":"xMin","fromM":[1.04,0.873333333333],"toM":[1.96,1.626666666667],"flowM3s":0.008,"temperatureK":293},
    {"id":"east","kind":"return","patch":"xMax","fromM":[1.04,0.873333333333],"toM":[1.96,1.626666666667],"flowM3s":0.008}
  ]
}
```

Check both node names, their mapping to the two physical terminals, the equipment and schedules in the case file and the resource limits before entering the fingerprint. Changing the binding invalidates the decision. The two nominal flows and nominal supply temperature are checked as part of terminal geometry setup. Every live trial replaces all three from the current EnergyPlus replay. A failed measurement cannot fall back to nominal conditions.

The [EnergyPlus adapter](energyplus-exchange.md) accepts one recirculating or [mixed-air](#outdoor-air-in-the-supply) `ZoneHVAC:IdealLoadsAirSystem` with a dual-setpoint thermostat. Set both humidity controls explicitly to `None`. Use direct named nodes. Separate exhaust, direct room intakes, latent control, equipment networks and multiple zones are outside this model. The parent keeps the same live system and native convection. It remains available if a numerical trial fails. This idealized system cannot establish real equipment or diffuser performance.

To model turbulent discharge, provide the [measured operating points](jet-profile.md#live-hvac-supply) for the selected supply. A single fixed-flow profile cannot qualify a changing flow.

## What circulates in each trial

1. EnergyPlus meters supply and return temperature and mass flow at every system reporting step, plus the system's zone sensible heating and cooling rates. Require a contiguous clock across the zone interval and balanced, nonnegative flow. Divide integrated mass and net heating by zone duration. Use mass-weighted temperatures. For a fully off interval, report time averages for diagnostics and impose zero velocity and zero temperature gradient at both terminals.
2. OpenFOAM restarts from the accepted fields with the previous trial's supply temperature and balanced mass flow. The first trial uses the native predictor after replaying accepted history. Use the Boussinesq reference density of 1.2 kg/m³ to express flow in m³/s. Measure actual terminal mass and sensible heat and return the wall rates to EnergyPlus. The native HVAC system responds to those rates. Sending an additional terminal heat load would double count its contribution and is refused.
3. In addition to the wall and terminal convergence checks, require the applied and replayed flows to agree within 0.00001 kg/s, supply and return temperatures within 0.005 K, sensible delivery within 0.05 W and the on/off state to match. Keep the actual `appliedHVAC` and resulting `envelope.hvac` on each accepted interval. Compare flow and native sensible heat independently under mesh and time refinement.
4. The ledger uses the measured CFD terminal heat for CFD storage. Each terminal records energy transported by mass flow (`advectiveJ`) and heat crossing the patch by diffusion (`diffusiveJ`). Both enter the CFD net and the comparison with EnergyPlus. Only the advective component determines the measured stream temperature. The off state requires zero flow and zero diffusive heat. It also records `hvac.nativeJ`, `hvac.differenceJ` (CFD minus EnergyPlus) and `hvac.limitJ`. EnergyPlus uses mixed return conditions and its own air properties. CFD samples the local return and uses 1005 J/(kg K). Withhold the pair if the difference exceeds the larger of 5% of native sensible delivery or 0.1 W averaged over the interval. This numerical screening limit does not validate the physical model.

## Outdoor air in the supply

Use this option for a single balanced ideal system with a known outdoor
intake upstream of the diffuser. In the agent’s `room-exchange` example
set both `withTerminals` and `withOutdoorAir` to true. Keep the terminal
pair above. In the trusted binding select a third node.

```json
{"liveHVAC":{"supplyNode":"Supply","returnNode":"Return","outdoorNode":"Intake"}}
```

On the ideal system in the isolated epJSON, name the same
`outdoor_air_inlet_node_name` and the matching
`design_specification_outdoor_air_object_name`. Include one
`OutdoorAir:Node` with the intake name and optional height above ground,
and one `DesignSpecification:OutdoorAir`. The accepted methods are
`Flow/Zone`, `Sum`, `Flow/Area`, `Flow/Person` and `AirChanges/Hour`.
Set the relevant rates explicitly, including the per-person rate for
`Sum`. An optional `outdoor_air_schedule_name` references a constant or
compact fraction schedule. Its values scale the **design outdoor flow**.
The measured fraction of supply can differ as the zone load changes.

Before approving, inspect the intake and supply path, relief provision,
design rates, schedule, weather, time window and terminal free areas.
The operator sees the schedule and rate inputs in `protocol.outdoorAir`.
Changing the export or the selected intake invalidates approval. Use a
sensible-only isolated export. Exclude heat recovery, economizers, demand
control, independent exhausts and infiltration. An outdoor grille opening
directly into a room requires a different boundary condition.

The EnergyPlus 26.1 `ZoneHVAC:IdealLoadsAirSystem` (Engineering Reference, “Ideal Loads Air System”)
mixes and conditions the air. At every system reporting step compare the
intake node mass flow with `Zone Ideal Loads Outdoor Air Mass Flow Rate`
to 0.00000001 kg/s. Require intake no larger than supply, and zero
intake for a zero schedule. Infer equal upstream relief from balanced
supply and return. This model has no independently metered relief duct.
Integrate mass before computing the outdoor fraction. For zero transported
mass, retain time-averaged temperatures only for diagnostics.

Compare the signed sensible heating minus cooling rates for
`Zone Ideal Loads Supply Air` (coil), `Zone Ideal Loads Zone` (room)
and `Zone Ideal Loads Outdoor Air` (conditioning). Require coil = room +
conditioning within 0.1 W or 0.5% of the larger conditioning or coil
magnitude, whichever tolerance is larger. The CFD inlet receives only
the measured conditioned supply. Keep the ventilation load out of
`internalW`, additional room ports and `terminalLoads`. Check intake
flow, temperature and both conditioning and coil rates for convergence
and mesh/time sensitivity with the same limits as the live supply.

Read `steps[i].envelope.hvac.outdoorAir` for the resulting split,
temperature and signed rates. The final ledger’s `intervals[i].hvac.outdoorAir`
records mass in kg and sensible energy in J. These are upstream diagnostics.
They cannot establish outdoor air delivery at a seat or compliance.

## Reproduce the tests

Source OpenFOAM Foundation 14 and put the EnergyPlus 26.1 installation on PYTHONPATH. From this directory run these commands.

```sh
RUN_ENERGYPLUS=1 python3 -B -m unittest test_energyplus_exchange.py test_outdoor_air.py
RUN_ENERGYPLUS=1 node --import tsx --test live-hvac.test.mjs outdoor-air.test.mjs
```

The synthetic `conditioned_room()` has 60 W of internal sensible gains. At the same accepted checkpoint, ±30 W of candidate wall heat requires 90 or 30 W of sensible cooling. An adaptive 15-minute zone interval exercises two system steps. The linked test runs two one-minute intervals on a uniform grid to check feedback and restart. Only the reviewed host runs the cavity and three refinement cases needed for a qualified numerical result.


The `mixed_room()` fixture sets a design outdoor flow of 0.016 m³/s and
cycles its schedule through 0.25, 0 and 1. On the first native minute,
0.004817 kg/s of intake joins the recirculated air. The ideal coil provides
79.245 W of cooling, including 13.334 W for outdoor air and 65.911 W for
the zone. The coupled test repeats the schedule with CFD wall feedback,
including a return to 100% outdoor supply. It checks the total inlet and
return mass and unchanged internal gains over three intervals.
