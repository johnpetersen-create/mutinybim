# Review a diffuser layout and thermostat together

Use `thermal.optimizePlacement` from the script kit. The `joint-placement`
example has synthetic data. Nothing is placed and no solver is launched.
This is a discrete search among surveyed sites, with one thermostat and a
fixed count of interchangeable diffusers. It does not size equipment or
infer which surfaces or spaces are suitable.

1. Survey supply and thermostat candidates in model millimetres. Give each
   site an ID and list blockers such as beams, direct sun, inaccessible
   mounts or unsafe service clearances. Set the minimum three-dimensional
   centre spacing between diffusers and from each diffuser to the sensor.
   Check throw direction independently. Distance does not establish whether
   a sensor sits in the supply jet.
2. Provide occupied seat IDs, operating cases, positive case weights,
   operative temperature targets in °C and limits for speed (m/s), operative
   error (K) and absolute thermostat bias (K). Pass `runs: []` first.
   The agent gets the required studies in `missing`. Review their cost
   and geometry before authorizing any measurement or simulation.
3. For each feasible group of supply IDs and case, give one unique run ID
   and the co-timed values for every seat and unblocked sensor location.
   Use air temperature at the sensors, air and operative temperatures at
   the seats, and local speed at the seats. Never substitute dry bulb for
   operative temperature. Use the same occupancy, loads, controls and
   boundary assumptions when comparing layouts for a case. Check the
   source run against these exact coordinates and the current model.
   IDs label evidence, they cannot establish its provenance. Discard
   stale inputs whenever the geometry or study changes.
4. Review the proposed coordinates, controlling seat and case, per-case
   bias and rejected layouts. An incomplete search returns no proposal.
   Changing the model requires a separate checked preview and approval.

The algorithm evaluates all combinations of up to eight possible supply
sites against up to sixteen thermostat sites, eight operating cases and
64 equally weighted seats. The maximum is 70 layouts and 560 runs.
It applies the existing supply and thermostat checks to each layout.
A sensor reading is compared with the mean occupied air temperature for
that layout and case. Positions outside any hard limit are excluded.
Among the remaining pairs, minimize the largest fraction of the speed,
operative error or bias limit. A zero bias limit requires an exact match.
Break ties by weighted RMS bias and stable identifiers. A result applies
only to these discrete inputs and cannot establish comfort or compliance.
