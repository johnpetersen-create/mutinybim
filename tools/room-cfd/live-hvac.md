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

The [EnergyPlus adapter](energyplus-exchange.md) accepts one recirculating `ZoneHVAC:IdealLoadsAirSystem` with a dual-setpoint thermostat. Set both humidity controls explicitly to `None`. Use direct named nodes. Separate exhaust, outdoor air, latent control, equipment networks and multiple zones are outside this model. The parent keeps the same live system and native convection. It remains available if a numerical trial fails. This idealized system cannot establish real equipment or diffuser performance.

To model turbulent discharge, provide the [measured operating points](jet-profile.md#live-hvac-supply) for the selected supply. A single fixed-flow profile cannot qualify a changing flow.

## What circulates in each trial

1. EnergyPlus meters supply and return temperature and mass flow at every system reporting step, plus the system's zone sensible heating and cooling rates. Require a contiguous clock across the zone interval and balanced, nonnegative flow. Divide integrated mass and net heating by zone duration. Use mass-weighted temperatures. For a fully off interval, report time averages for diagnostics and impose zero velocity and zero temperature gradient at both terminals.
2. OpenFOAM restarts from the accepted fields with the previous trial's supply temperature and balanced mass flow. The first trial uses the native predictor after replaying accepted history. Use the Boussinesq reference density of 1.2 kg/m³ to express flow in m³/s. Measure actual terminal mass and sensible heat and return the wall rates to EnergyPlus. The native HVAC system responds to those rates. Sending an additional terminal heat load would double count its contribution and is refused.
3. In addition to the wall and terminal convergence checks, require the applied and replayed flows to agree within 0.00001 kg/s, supply and return temperatures within 0.005 K, sensible delivery within 0.05 W and the on/off state to match. Keep the actual `appliedHVAC` and resulting `envelope.hvac` on each accepted interval. Compare flow and native sensible heat independently under mesh and time refinement.
4. The ledger uses the measured CFD terminal heat for CFD storage. Each terminal records energy transported by mass flow (`advectiveJ`) and heat crossing the patch by diffusion (`diffusiveJ`). Both enter the CFD net and the comparison with EnergyPlus. Only the advective component determines the measured stream temperature. The off state requires zero flow and zero diffusive heat. It also records `hvac.nativeJ`, `hvac.differenceJ` (CFD minus EnergyPlus) and `hvac.limitJ`. EnergyPlus uses mixed return conditions and its own air properties. CFD samples the local return and uses 1005 J/(kg K). Withhold the pair if the difference exceeds the larger of 5% of native sensible delivery or 0.1 W averaged over the interval. This numerical screening limit does not validate the physical model.

## Reproduce the tests

Source OpenFOAM Foundation 14 and put the EnergyPlus 26.1 installation on PYTHONPATH. From this directory run these commands.

```sh
RUN_ENERGYPLUS=1 python3 -B -m unittest test_energyplus_exchange.py
RUN_ENERGYPLUS=1 node --import tsx --test live-hvac.test.mjs
```

The synthetic `conditioned_room()` has 60 W of internal sensible gains. At the same accepted checkpoint, ±30 W of candidate wall heat requires 90 or 30 W of sensible cooling. An adaptive 15-minute zone interval exercises two system steps. The linked test runs two one-minute intervals on a uniform grid to check feedback and restart. Only the reviewed host runs the cavity and three refinement cases needed for a qualified numerical result.
