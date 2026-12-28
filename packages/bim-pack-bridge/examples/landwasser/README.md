# Landwasser Viaduct

![The curved masonry viaduct above the Landwasser river in MutinyBIM](landwasser-bridge.jpg)

*Native editor view 01. Terrain data © swisstopo.*

Build a standalone model of the [Landwasser Viaduct near Filisur](https://www.rhb.ch/de/aktuelles/blog/fakten-landwasserviadukt/).
The six 20 m openings follow a 142 m alignment with a 100 m radius.
The example leaves the campus Showcase and the [three-span engineering demo](../README.md) unchanged.

From the repository root after installing the workspace dependencies, run

```sh
node --import tsx packages/bim-pack-bridge/examples/run-landwasser.ts --serve
```

Open [the local editor](http://127.0.0.1:3272/m/landwasser-bridge?view=3d).
Under **Drawings**, select **01 · Landwasser**, then **Focus**. Press F9 to return to the editor.
Views 02–05 show the deck, river gorge, alignment and reverse angle. For the 24-second camera path,
open **Settings**, select the sun control, then **Render Stills & Flythrough… → Flythrough → Preview**.

- Supply `--port 4000` to change the loopback port. The editor keeps edits in memory until you stop the process.
- Use `--out ./out` to write the initial `landwasser-bridge.model.json` and `landwasser-bridge.ifc`. Combine it with
  `--serve` or omit the server to run headlessly. With no flags the command builds and checks the model.
- The model includes an editable Civil terrain surface, planting, five views and inline visual assets.
  IFC 4.3 includes the alignment, structure and accessories. It excludes site scenery, the tunnel facade and camera views.

## Geometry and sources

The example uses a level deck and variable-depth bridge sections for the arch barrels.
The arch rings, coping and railings use the pack's stored accessory meshes.
The pack's concrete volume fields describe the geometry here, not a concrete specification.
The pier profiles, footings, datum, track cutting, river, vegetation and tunnel entrance are illustrative.
This reconstruction is unsuitable for construction or material takeoff.

Elevation data © swisstopo, [swissALTI3D](https://www.swisstopo.admin.ch/en/height-model-swissalti3d),
2023, LV95 / LN02. The [source terms](https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices)
apply to the derived elevations. Retain the attribution when sharing the example or its renders.

[relief.ts](relief.ts) contains a 256 m square sampled at 4 m intervals from tile 2771-1172,
rounded to decimetres relative to 1052 m and adjusted at the approach.
Lower-resolution rings extend the horizon with tiles 2769–2772 east and 1170–1173 north.
The alignment was fitted using SWISSIMAGE 2025 © swisstopo. The ground texture is generated from slope and height.
No GeoTIFFs, external asset server or additional downloads are needed.
