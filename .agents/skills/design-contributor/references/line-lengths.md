# Review a refrigerant line against an equipment limit

Use the installation instructions for the exact equipment pairing and revision.
Record which line or combination the limit covers, the endpoints, units,
allowances and whether the limit includes equality. Check lift, equivalent
length and charge separately. A fitting's equivalent length represents flow
resistance. It does not measure the tube installed.

## Run the check

Load [line-lengths.bimscript.js](line-lengths.bimscript.js) with
`bim_check_output` and `bim_run_script` on the intended branch. It reports
only. Give `first` the segment ID at either end of one refrigerant pipe.
The pipe can be a suction, liquid or discharge line, or a plain
`refrigerant` one.
The script follows up to 64 rigid legs, verifies both ends and reads the
angles even when the legs were drawn in different directions. An equipment
service link alone, such as the line set on Showcase M-215, has no pipe
geometry to measure.

For continuous tube with one confirmed radius, a synthetic input is

```json
{"first":"study-s1","fieldBends":true,"radiusMm":100,"limitM":12,"uncertaintyMm":20}
```

Use `openStudy: true` only for deliberately open ends. An unverified response
names the first obstacle. A positive `differenceM` means the estimated length
exceeds the supplied limit. A zero limit omits the comparison. Choose
uncertainty from project evidence. A zero uncertainty compares only the
modelled geometry. For mixed radii or jointed fittings use the individual
details below instead of assuming one radius.

## Trace the route

1. Start at the named equipment ports. Follow the model links for each line.
   A shared system, an ID prefix or drawing order can include another line or
   miss a replacement fitting. Keep the gas and liquid paths separate.
2. On the intended branch use `routes.reviewSelection` with the exact system
   and member IDs. See the `data-hall-route-review` example for the call.
   Read the selected members, their neighbours, levels and connected parts
   and types. Record the revision. Check for one connected path, no excluded
   members, no unexpected open ends and no routing issues. For connected
   equipment, the review can say `incomplete` because the equipment is
   outside the selection. Match both `outside` links to the intended ports.
   Inspect any other links, splits or loops before totaling. Declare only
   deliberately open study ends in `expectedOpen`.
3. Check each segment's 3D `axisLength` in metres and each fitting's
   `turnDegrees`. The review lists members by ID. Use the links to identify
   the legs on either side of a bend. An elbow's nominal turn can differ
   from the angle between the two axes. The script reports the fitting's
   `nominalDegrees` and uses the actual 3D change of direction (`angle` in
   degrees) for both setbacks and arc length. It withholds the total when
   the legs do not meet at a common corner in model space.
   Verify the installed detail separately.
   A modelled elbow alone cannot identify a continuous field bend.

## Estimate a continuous bend

Use this geometry only for straight axes that meet at theoretical corners
and a specified circular bend tangent to both legs. Confirm the centreline
radius for each turn. Leave the estimate unresolved for missing angles,
radii or endpoints. For jointed fittings use the product takeouts and
connection details. If the measured path already contains arcs or ends at
the tangent points, do not deduct those straights again.

For a change of direction `θ` in radians (degrees × π / 180, between 0 and π)
and radius `R` in metres, the right triangle from the corner to the tangent
point and circle centre gives a setback of `R tan(θ/2)` on each leg. Replace
both setbacks with the arc `R θ`. Check that the setbacks at both ends of
every leg fit together with any required straight lengths. Stop if they
overlap. Record end allowances separately.

Report the axis total, bend adjustments, allowances, assumptions and resulting
estimate. Compare unrounded values in the same units. If uncertainty spans
the limit, leave the decision open. Repeat on saved geometry after an edit.
Verify actual installed length and the manufacturer's procedure before
determining charge.

## Rehearse with synthetic cases

- A 12.060 m path has one 90° and one 45° continuous bend, each of radius
  0.100 m, with ample straight lengths and no end allowances. The respective
  deductions are about 0.042920 m and 0.004303 m. The estimate is 12.012777 m,
  above a hypothetical 12.000 m limit. Counting two right angles would give
  11.974159 m and reverse the comparison.
- Put those bends 0.130 m apart. They require about 0.141421 m of shared
  straight before allowances. Report the short leg and withhold the estimate.
- Omit the connecting elbow from a two-leg selection. The two components
  and links to the omitted fitting disqualify the total. Restore the elbow
  and check the endpoints again.
