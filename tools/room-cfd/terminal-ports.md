# Balanced terminals in the coupled room worker

Use this research case for a dry rectangular room with prescribed supply conditions. The agent requests a host case by ID with `thermal.planRoomExchange(ctx, {spaceId,caseId,maxCellM,start,intervals,substeps,withTerminals:true})`. Run the `room-exchange` example with the same option. The plan neither approves a job nor contains solver inputs. The default remains a sealed room. A mismatch between the requested mode and the current case stops the job before review.

## Prepare the protected case

Follow [local operator review](room-review.md) or [the host contract](reviewed-exchange.md). Add `terminals` to the trusted current case. A case publisher is responsible for verifying IDs, positions, discharge areas, axis alignment, simultaneous flows and temperatures against the selected room, revision and schedules. Use the mechanical pack's connector flow resolution when publishing from a model. A nominal face plate is insufficient to establish a free area. The example below is synthetic.

For a 3 × 3 × 2.5 m room and maxCellM 1, a balanced three-port fixture is

```json
{
  "terminals": [
    {"id":"S","kind":"supply","patch":"xMin","fromM":[1.04,0.873333333333],"toM":[1.96,1.626666666667],"flowM3s":0.008,"temperatureK":293},
    {"id":"R","kind":"return","patch":"xMax","fromM":[1.04,0.873333333333],"toM":[1.96,1.626666666667],"flowM3s":0.005},
    {"id":"E","kind":"exhaust","patch":"zMax","fromM":[1.04,1.04],"toM":[1.96,1.96],"flowM3s":0.003}
  ]
}
```

- Specify room-local metres from the minimum corner. Use increasing bounds on the two remaining axes in x, y, z order. For xMin this is y and z. Flow is a positive magnitude in m³/s at the reference density of 1.2 kg/m³.
- Use 2–24 unique ports, with at least one inlet and one outlet. The rectangle must lie on grid lines on both refinements. For core count n and span L the core lines are t + i(L−2t)/n where t = min(L/6, L/n, 0.12 m). Overlaps, unresolved edges, a fully removed wall, unbalanced flow and face speeds above 20 m/s are refused. These are input limits, not design criteria.
- The human reviews the actual inputs and fingerprint. A changed terminal schedule invalidates the result even when the room revision is unchanged. Terminal IDs are data. Only generated patch names enter OpenFOAM.

## Check the result

Foundation 14 createPatch separates the apertures from the six walls. The normal flow-rate boundaries set prescribed mass rates. Return and exhaust both remove air, with no recirculation loop. The worker integrates signed mass and temperature flux at substep ends, excluding the initial restart sample. The worker also integrates the diffusive heat flux reported by the thermal transport model. Air receives positive sensible energy. The common 293.15 K datum cancels for balanced streams. Inspect each step's air.ventilation records, mass imbalance, net joules, Courant number and storage residual.

EnergyPlus receives the net terminal watts through a dedicated convective load and the six integrated solid-face rates separately. The adapter reads back both contributions and removes them from the gain measurement before the next air trial. The envelope retains its six gross areas. The CFD wall rates exclude the ports and are spread over the corresponding gross EnergyPlus face. This approximation does not model envelope penetrations. The native passive parent excludes imposed ventilation. Never substitute it for a ventilated baseline.

The controller requires the terminal rate to settle to 0.05 W as well as the usual wall criteria. The host checks terminal heat on both refinements with the same fractional tolerances as wall heat. The convergence and storage checks can withhold a result even when mass is balanced. Laminar flow and the cavity control cannot validate diffuser throw or comfort. Use independently supported operating ranges and benchmark data before applying results in design.

Run in a disposable environment with both [engines configured](coupled-window.md).

```sh
cd tools/room-cfd
RUN_ENERGYPLUS=1 node --import tsx --test terminal-ports.test.mjs reviewed-exchange.test.mjs
RUN_ENERGYPLUS=1 python3 -B -m unittest test_energyplus_exchange.py
```

For a connector with discharge and velocity evidence, see [turbulent jet validation](jet-profile.md).
