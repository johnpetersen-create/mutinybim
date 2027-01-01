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

## Map placed terminals from the model

An agent can run the `room-terminals` example or call
`thermal.roomTerminals(ctx, {spaceId})` with a complete read. The result
lists model and connector IDs, surface IDs, roles, nominal plate bounds,
neck flow in m³/s and any outstanding issues. The coordinates are measured
from the room minimum along the face. Read X then Y for floor or ceiling,
Y then Z on X walls and X then Z on Y walls. The mapping looks up the
selected space on its own level. An exhaust-only room can show an accurate
mapping even though the balanced solver must refuse it.

To request a study, resolve every issue and set both `withTerminals: true`
and `withModelTerminals: true` in `thermal.planRoomExchange`. The agent
cannot specify the final clear opening, positions, flows, or approval.
The host independently identifies the terminals from the protected model
each time it checks the case. On the host, replace the manual `terminals`
list with `modelTerminals` in the current case. Supply one entry per
terminal. For example, a synthetic room uses

```json
{
  "modelTerminals": [
    {"id":"S","clearSizeM":[0.25,0.25],"temperatureK":293},
    {"id":"R","clearSizeM":[0.25,0.25]},
    {"id":"E","clearSizeM":[0.25,0.25]}
  ]
}
```

The operator confirms a centered effective rectangle in metres along
the two ordered face axes, and inlet temperature in kelvin for supply
only. Verify the free area against independent product data. The drawn
plate establishes location and an upper bound on the rectangle. Its
gross area and duct neck diameter do not establish discharge area.
The live system, when enabled, replaces the nominal operating point
as described in [live HVAC](live-hvac.md).

The generic 24-inch supply diffuser, 24-inch return grille and 12-inch
exhaust grille support default ceiling, `on_side` wall and `turned_over`
floor mounting. Cut-sheet, scripted and imported Revit terminals need a
verified rectangular plate centered at the local origin, one duct neck
facing local +Z behind the plate and an identifiable supply, return or
exhaust service. A bounding box or external mesh alone is insufficient.
The plate must face into the room and fit wholly on a solid surface with
axis-aligned edges after mounting and rotation. Check all
terminals on the active level against the model before approval. Verify
there are no missing devices on links or other levels. Point terminals
lack a plate. Oblique edges, overlapping faces, competing room ownership,
nonpositive or unbalanced flows and incompatible clear areas prevent
review. Use the manual case for other geometries only after checking the
actual terminal details. For a polygonal room or internal obstructions,
review the [fitted grid](thermal-foam.md) and use terminals on the outer
planes. Both graded meshes fit every
edge exactly. If the cuts do not fit, adjust the cell size within the
budget and review the new request. A changed mapping or case withdraws
approval.

### Worked check

See `model-terminals.test.mjs`. The second-floor room starts at
(10, −3, 3.5) m. A diffuser centered at (10.745, −1.505) m has a
609.6 mm plate, whose lower X edge is 0.4402 m from the room minimum.
Its 250 mm clear width puts the port edge at 0.620 m. From the exact
international foot of 0.3048 m, 20 cfm equals 20 × 0.3048³ / 60 m³/s.
At the model density of 1.2 kg/m³, one second of that supply is 0.011327 kg
entering the room. The 12 cfm return and 8 cfm exhaust remove the same
mass together. The native test reads the integrated mass at all three
OpenFOAM patches and compares each separately.

## Read HVAC from the active model

Use `withModelHVAC` in [room review](room-review.md) to build the complete
binding. The terminal read reports identifiers and source fields for each
input. Verified `mechanical.clear_width` and `mechanical.clear_depth` are in
local millimetres. An authored `mechanical.effective_area` in m² yields a
reviewable equivalent square. Nominal plate and neck sizes alone do not
establish free area. Supply `mechanical.supply_temperature` in °C on the
terminal takes precedence over upstream equipment, allowing for reheat.
A 14 °C discharge gives 287.15 K. Use the documented equipment values
through the normal parameter review when model data is incomplete.

For [detailed air loops](live-hvac.md#detailed-air-loops-from-the-bim-model),
review each handler intake, VAV limits and branch design shares. Operating
flows and temperatures come from native nodes at each interval.

For ideal loads, a project room rate takes precedence over
an equipment outdoor fraction. For a handler supplying 20% outside air
and a 20 cfm branch, the outdoor share is 4 cfm. Applying the whole
handler intake to each terminal would overcount it. The host checks the
intake again and refuses a request that would silently drop it.

For model HVAC the agent treats the requested cell width as a maximum.
It reserves core grid lines at each clear opening edge. On each axis,
split the core at those edges and sum the rounded-up ratios of span length
to maximum width. When that sum exceeds the available cells, try the next
finer count and repeat within the existing budget. The plan shows the
selected spacing and the operator rechecks both grids. Scheduled door
and window bands can require additional refinement on the host.

A geometrically valid grid can still fail the Courant or heat balance
checks. For example, in the test room a 20 cfm supply through a 250 mm
square has a face velocity of about 0.151 m/s. At 1,000 steps per minute,
the air travels about 9 mm per step at this velocity. This can exceed a
near-wall cell width. Treat any rejected trial as a diagnostic only.
Do not change project flow or free area to obtain a passing result.
