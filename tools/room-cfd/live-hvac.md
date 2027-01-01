# Live EnergyPlus supply and return

## Detailed air loops from the BIM model

Start with the [room review](room-review.md) read and plan. Set
`withModelHVAC` and `withAirLoops` in `thermal.planRoomExchange`. A modeled
VAV box or more than two terminals with equipment links selects the detailed
path automatically under model HVAC. The plan includes outdoor air. The host
derives the EnergyPlus case, binds each supply and return to its physical
terminal and rebuilds the fingerprint before approval. Inspect
`hvacReview.airLoops`, the source schedule values, controls, design day or
weather and compiler warnings. Resolve conflicts in the model and replan.

Review up to four independent serving handlers and 24 total ports. Each
handler serves the selected zone through one constant-volume branch or
one VAV box with electric reheat. Supply design flows must sum to the
modeled VAV maximum. Check minimum flow in cfm and heater capacity in kW.
Each handler needs matching total return flow. Within a branch the measured
mass follows separate design proportions on each side. For two supplies
designed for 40 and 80 cfm, a measured 0.036 kg/s divides into 0.012 and
0.024 kg/s. Two equal returns remove 0.018 kg/s each. This assumes fixed
balancing and a common discharge temperature within each branch.

EnergyPlus sizes central equipment using the thermal compiler's assumptions.
Other zones remain in the native model, including when the selected room
has angled walls or fixed obstructions. The compiler identifies the served
zone. Only its air volume is adjusted for obstructions, and only its
surfaces and air receive CFD heat terms. A missing or ambiguous zone or
a face mapped to a different zone blocks exchange. A shared system can
still respond to other zones through its native EnergyPlus controls.
This is one CFD zone per study. Use balanced ducts. For simultaneous door and window operation
see [scheduled openings with detailed equipment](dynamic-openings.md#detailed-air-loops-and-opening-schedules).
Independent exhaust, background infiltration in the selected room, water
plants, heat recovery, cascades, jet profiles and radiant studies are
outside this mode. The worker restricts the entire export to
supported native objects. Unsupported systems or missing readings stop
the run. The worker cannot certify ventilation, duct sizing or performance.

In addition to the aggregate heat and per-handler checks, compare signed
mass and sensible heat at each terminal and each opening band across both
refinements. The common enthalpy datum is 293.15 K. Normalize differences
by the absolute refined value, with minimum scales of 0.00001 kg/s and
0.05 W integrated over the interval. A change over 15% across wall grids
or 5% across time steps blocks publication even if opposite changes cancel
in the room total.

See the EnergyPlus 26.1 Input Output Reference for `AirLoopHVAC`,
`ZoneHVAC:AirDistributionUnit`, `AirTerminal:SingleDuct:VAV:Reheat` and
`Controller:OutdoorAir`. At every system step the worker checks the splitter
total against the return mixer within 1e-8 kg/s and against the handler
outlet within 0.1% or 1e-5 kg/s, whichever is larger. It checks intake
against relief and the native outdoor air meter within 1e-8 kg/s. Summed
signed terminal rates must agree with `Zone Air Heat Balance System Air Transfer Rate`
within 0.1 W. The convergence and sensible energy checks below apply to
each serving branch and to the room total.

For detailed systems the worker observes the native HVAC iteration loop.
[EnergyPlus 26.1 HVACManager](https://github.com/NatLabRockies/EnergyPlus/blob/v26.1.0/src/EnergyPlus/HVACManager.cc)
resimulates the air side after each of the first two HVAC iterations
when that callback runs. This lets a change in VAV demand reach the fan.
The observer reads the outlet before the initial pass and before each
subsequent iteration. It requires at least four observations per system
sample and compares the last observed outlet against the reported value
using the same 0.1% or 1e-5 kg/s limit. The meter still checks all final
branch, return, intake and relief readings independently. It never adjusts
a flow or counts a solver iteration as another elapsed timestep.

Inspect `steps[i].envelope.hvac.airLoops` for intake, relief, discharge
and return temperatures, economizer activity, damper position and reheat.
The handler minimum intake can vary proportionally at part load.
`roomOutdoorKgS` applies the current mixed-air fraction to the room branch
before interval averaging. Outdoor air and reheat are already included
in the delivered supply. Never add either to room gains. Test hot and mild
design days and review free cooling with actual reheat and sensible delivery.

### Return air in a turbulent room

A high return can remove warmer air than the well-mixed EnergyPlus
zone predicts. For detailed air loops with `withTurbulence`, the worker
computes a signed transfer for each handler in every CFD trial. For
each outlet let M be its measured outward mass in kg, T the temperature
in K derived from its integrated advective flux and R the mass-weighted
native return temperature applied in the trial. The adjustment to the
zone air in joules is the sum of `1005 × M × (R − T)`. For example, 1.2 kg
leaving 2 K above the native return removes an extra 2,412 J in a minute
or 40.2 W. Only the advective part is adjusted. The diffusion, supply,
opening and outdoor air terms remain independently measured.

EnergyPlus meters the aggregate adjustment as `envelope.returnW` on a
dedicated signed, fuel-free convective schedule. The source resets to
zero on each native interval. The worker excludes this meter from
internal gains because the full return transfer is already in the CFD
terminal measurements. Require both the sum and each handler's transfer
to settle within 0.05 W between successive trials and against the new
EnergyPlus return conditions. Check `rawDifferenceJ` (CFD minus native heat),
`returnJ` and `differenceJ` (raw difference minus the return adjustment)
for the room and each branch in the private HVAC ledger. The residual
must fit the original 5% of absolute native sensible delivery or 0.1 W,
whichever is larger. Compare the actual terminal temperatures to site
observations before relying on a large adjustment.

This correction closes the selected zone's sensible balance. The native
handler still uses its own return node to calculate mixed air and coil
conditions. It does not model heat exchange along the return duct or
solve return plenum temperatures. A coil sizing or energy study needs
independent checks of return conditions and equipment operation.

## One ideal-loads pair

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
2. OpenFOAM restarts from the accepted fields with the previous trial's supply temperature and balanced mass flow. The first trial uses the native predictor after replaying accepted history. Use the Boussinesq reference density of 1.2 kg/m³ to express flow in m³/s. Measure actual terminal mass and sensible heat and return the wall rates to EnergyPlus. The native HVAC system responds to those rates. Imposing the complete terminal heat load again would double count its contribution and is refused. Only the detailed turbulent room uses the separate return adjustment described above.
3. In addition to the wall and terminal convergence checks, require the applied and replayed flows to agree within 0.00001 kg/s, supply and return temperatures within 0.005 K, sensible delivery within 0.05 W and the on/off state to match. Keep the actual `appliedHVAC` and resulting `envelope.hvac` on each accepted interval. Compare flow and native sensible heat independently under mesh and time refinement.
4. The ledger uses the measured CFD terminal heat for CFD storage. Each terminal records energy transported by mass flow (`advectiveJ`) and heat crossing the patch by diffusion (`diffusiveJ`). Both enter the CFD net and the comparison with EnergyPlus. Only the advective component determines the measured stream temperature. The off state requires zero flow and zero diffusive heat. It also records `hvac.nativeJ`, `hvac.differenceJ` (CFD minus EnergyPlus after any return adjustment) and `hvac.limitJ`. EnergyPlus uses mixed return conditions and its own air properties. CFD samples the local return and uses 1005 J/(kg K). Withhold the pair if the difference exceeds the larger of 5% of native sensible delivery or 0.1 W averaged over the interval. This numerical screening limit does not validate the physical model.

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
RUN_ENERGYPLUS=1 node --import tsx --test live-hvac.test.mjs outdoor-air.test.mjs air-loop.test.mjs
```

The synthetic `conditioned_room()` has 60 W of internal sensible gains. At the same accepted checkpoint, ±30 W of candidate wall heat requires 90 or 30 W of sensible cooling. An adaptive 15-minute zone interval exercises two system steps. The linked test runs two one-minute intervals on a uniform grid to check feedback and restart. Only the reviewed host runs the cavity and three refinement cases needed for a qualified numerical result.


The `mixed_room()` fixture sets a design outdoor flow of 0.016 m³/s and
cycles its schedule through 0.25, 0 and 1. On the first native minute,
0.004817 kg/s of intake joins the recirculated air. The ideal coil provides
79.245 W of cooling, including 13.334 W for outdoor air and 65.911 W for
the zone. The coupled test repeats the schedule with CFD wall feedback,
including a return to 100% outdoor supply. It checks the total inlet and
return mass and unchanged internal gains over three intervals.
