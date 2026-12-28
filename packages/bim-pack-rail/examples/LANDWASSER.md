# Landwasser with metre-gauge rail

![Five red carriages on the curved Landwasser Viaduct in MutinyBIM](landwasser-rail.jpg)

*Native editor view 01. Terrain data © swisstopo.*

This standalone example extends the [bridge model](../../bim-pack-bridge/examples/landwasser/README.md)
with track, overhead electrification and a stationary five-car train. The
[high-speed corridor and its engineering checks](README.md) remain available separately.

After installing workspace dependencies, run either command from the repository root.

```sh
# Open the combined model in the native editor
node --import tsx packages/bim-pack-rail/examples/run-landwasser.ts --serve

# Generate JSON and IFC 4.3 without a browser
node --import tsx packages/bim-pack-rail/examples/run-landwasser.ts --out ./out
```

Open [the railway](http://127.0.0.1:3273/m/landwasser-rail?view=3d) and select **01 · Landwasser** under **Drawings**.
Use **02 · Albula line** for a close-up and **04 · Alignment** to see how the bogies follow the curve.
**Focus** hides the panels. F9 brings them back. The five views and 24-second camera path match the bridge version.
Use `--port` to choose another loopback port. Stopping the server discards session edits.

For a side-by-side comparison, also run the [bridge command](../../bim-pack-bridge/examples/landwasser/README.md)
in a second terminal and open the same view at port 3272. The bridge example runs without the rail add-on.

## What the railway adds

- The bridge alignment carries 142 m of slab track. A separate 54 m ballasted approach meets its end tangent,
  with a falling grade of 2.4%. Both corridors use a 1000 mm gauge.
- Twelve 11 kV supports and two catenary runs follow the two alignments.
- Each car is a separate visual part positioned from the chord between its bogies. Only the camera moves.
- `landwasser-rail.model.json` includes the scenery and train. `landwasser-rail.ifc` contains the bridge and
  railway infrastructure. The train, terrain and other visual context stay out of the exchange.

The reconstruction, rolling stock, approach and overhead line are illustrative. No clearance or engineering
approval is implied. Elevation data © swisstopo. See the [site and source notes](../../bim-pack-bridge/examples/landwasser/README.md#geometry-and-sources).
