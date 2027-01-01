# Turbulent discharge in a reviewed room

Use the [balanced-terminal workflow](terminal-ports.md). An agent can find
`thermal.diffuserJets` and `thermal.planRoomExchange` through
`bim_script_reference`. Resolve each available product table with the
first function, inspect the connector flow, then request the host case by
ID with `withTerminals: true`. A trusted case publisher can add `jets` to
the local binding alongside `terminals`. Only the local operator can approve
the resulting fingerprint. A change to the observations, flow, placement
rotation, type or profile invalidates approval. Without `jets`, the existing
laminar cases are unchanged unless [BIM turbulence](room-rans.md) is requested. Use the fixed-flow example below for prescribed
discharge. A [live HVAC supply](#live-hvac-supply) requires measurements
at multiple flows.

The following synthetic fragment illustrates the format for a 3 × 3 × 2.5 m
room with maxCellM 1. The flow is 100 cfm at the reference density. Replace the
IDs, evidence, observations, geometry and conditions with those of the same
discharge test and current model.

```json
{
  "terminals": [
    {"id":"s","kind":"supply","patch":"zMax","fromM":[1.04,1.04],"toM":[1.96,1.96],"flowM3s":0.047194745,"temperatureK":294},
    {"id":"r","kind":"return","patch":"zMin","fromM":[1.04,1.04],"toM":[1.96,1.96],"flowM3s":0.047194745}
  ],
  "jets": [{
    "profile": {
      "elementId":"unit","connectorId":"neck","typeId":"type",
      "manufacturer":"Synthetic","product":"Example","source":"Example table A",
      "minM3s":0.01,"maxM3s":0.1,
      "jets":[{"fraction":1,"effectiveAreaM2":0.8464,"localDirection":[0,0,-1]}]
    },
    "rotationDeg":0,"observationSource":"Synthetic final-time data B",
    "outlets":[{
      "portId":"s","turbulenceIntensity":0.05,"lengthScaleM":0.05,
      "observations":[{"distanceM":0.5,"axialMps":0.04},{"distanceM":1.5,"axialMps":0.03}]
    }]
  }]
}
```

## Discharge assumptions

- Match the profile to the current supply connector, type and operating range.
  Use the part's rotation about Z with no mount transform. Map one distinct
  rectangular supply port to each jet in order. The publisher verifies room
  ownership, port positions and product evidence. The worker checks flow
  and rotation against the live model, but cannot authenticate a citation.
- The mechanical pack splits the flow and computes local velocities from
  effective areas. The rotated inward component times the **mesh opening**
  area must equal that port's flow. A purely horizontal ceiling jet needs
  a different boundary model. The worker refuses it. It preserves both
  tangential components and scales the vector by reference density divided
  by supply density using the same fixed supply temperature and Boussinesq
  law as the thermal solver. Existing port monitors check actual signed mass
  and integrate advection and diffusion.
- Foundation 14 solves transient realizable k-ε RANS with wall functions
  for k, ε, eddy viscosity and thermal diffusivity. For speed U, intensity
  fraction I (0.001–0.5) and length L (0.00001–2 m), the imposed values
  are k = 1.5(UI)² and ε = 0.09^0.75 k^1.5 / L. Initial and reverse-flow
  k and ε are 0.0001 m²/s² and 0.00001 m²/s³. The numerical k floor is
  0.00001 m²/s². Check inlet levels against that floor and wall resolution
  against the intended regime. The worker checks the selected RANS model
  and both transport solves. Rejected trials restart all fields.
- Give 2–16 independent measurements per outlet along the discharge axis,
  measured from its centre in increasing distance and decreasing axial speed.
  Use values representative of the final time in the review window. The
  worker interpolates cell-centred velocity on the graded grid and projects it
  onto that axis. Each step records `air.jetValidation`. At the **final endpoint**
  of all three refinements the predicted speeds must decrease and every
  absolute error divided by measured speed must be at most 0.20.
  Otherwise only a one-way result and diagnostics are available. The limit
  is a research screening choice. It does not establish wall attachment,
  swirl, room comfort, convergence to steady state or performance elsewhere.

## Live HVAC supply

Pass both `withTerminals: true` and `withLiveJets: true` to `thermal.planRoomExchange`. The protected case must match this request.

Add the [live supply and return nodes](live-hvac.md) to the protected case.
Use one jet, one supply and one return. Keep the connector, rated flow,
rotation, profile and port mapping in the preceding example. Replace its
`outlets` list with this synthetic example and document the independent test
series in `observationSource`.

```json
[
  {
    "portId": "s",
    "operatingPoints": [
      {
        "flowM3s": 0.01, "turbulenceIntensity": 0.25, "lengthScaleM": 0.04,
        "observations": [{"distanceM":0.5,"axialMps":0.008},{"distanceM":1.5,"axialMps":0.004}]
      },
      {
        "flowM3s": 0.09, "turbulenceIntensity": 0.12, "lengthScaleM": 0.06,
        "observations": [{"distanceM":0.5,"axialMps":0.08},{"distanceM":1.5,"axialMps":0.045}]
      }
    ]
  }
]
```

Supply 2–16 strictly increasing positive flow measurements within the product
range. Use the same 2–16 downstream stations in each row. Speed must fall with
distance and rise with flow at each station. Check that the measured
conditions, including supply temperatures, jet geometry and interval duration,
represent this study. A single rated observation set is refused. The operator
reviews the full table before approval. Any changed row invalidates the review.

Each trial uses zone-interval mean supply mass flow divided by 1.2 kg/m³.
The nominal connector and every positive applied and replayed operating
flow must fall within the table. The worker interpolates intensity, length
scale and each measured speed linearly between adjacent rows. It recomputes
density-corrected velocity, k and ε using the current supply temperature,
preserving the accepted interior fields on retries and restarts. There is
no extrapolation. The model does not resolve shorter on/off cycles within
an interval or interpolate temperature-dependent performance curves.

Inspect `air.jetValidation` for the flow, bracketing measurements, inlet
turbulence and station errors. Every active interval must meet the 20% decay
test on all three refinements. The free-jet control, HVAC balance and room
checks still apply. A fully off interval imposes zero supply velocity and
zero gradients for supply temperature, k and ε. Its report has `state: "off"`
and `passed: null`. Off intervals cannot qualify an all-off window or hide
an earlier mismatch.

Run `RUN_ENERGYPLUS=1 node --import tsx --test tools/room-cfd/live-jet.test.mjs`
from the repository root with both engines configured. The synthetic coarse
room switches on, off and back on. Its selected probes fail the supplied
decay curve, exercising the refusal even when the engines exchange heat.

## Independent free-jet control

Each approved jet study also runs a 5,400-cell axisymmetric, isothermal
Foundation 14 case with the same turbulence model. It compares the
dimensionless centreline decay constant and half-velocity spreading rate
with the round jet of Hussein, Capp and George,
[J. Fluid Mech. 258, 31–75 (1994)](https://doi.org/10.1017/S002211209400323X).
The reference targets are 5.8 and 0.094. This checks far-field behaviour
at matching Reynolds number. The geometry, inlet turbulence and ambient
boundary are approximations. The separate observations above are required
for a specific diffuser.

A 0.1 m nozzle at 15 m/s and ν = 0.000015 m²/s gives Re = 100,000.
The inlet has 5% intensity and L = 0.07D. Total-pressure ambient boundaries
allow entrainment. The domain extends 80 diameters downstream and 40 radially.
At x/D = 20, 30, 40, 50 and 60 the innermost velocity approximates centreline
speed Uc. Interpolate the radial crossing of Uc/2 to obtain r½. Require
monotone decay and broadening. Taking differences between the first and last
stations cancels the virtual origin. The decay constant is Δ(x/D) divided by
Δ(U₀/Uc), and spread is Δ(r½/D) divided by Δ(x/D). Both must agree within
20% of the published targets and change by no more than 5% between iterations
1,200 and 1,400. Failure withholds the coupled result. See
`diagnostics.jetReference` and `diagnostics.jets`.

Run the synthetic fixtures from the repository root with Foundation 14 sourced.

```sh
node --import tsx --test --test-concurrency=1 tools/room-cfd/jet-profile.test.mjs tools/room-cfd/reviewed-exchange.test.mjs
```

The oblique room test uses synthetic targets to exercise rejection, retry,
restart and comparison. Its pass cannot validate a catalog product.
