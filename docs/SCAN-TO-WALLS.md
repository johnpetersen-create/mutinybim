# Scan to walls

A first slice of scan to model (#2272). A point cloud is linked to a model as
a reference. A script cuts it in plan, fits straight wall candidates, places
the ones the person accepts and checks them against the scan. The Showcase
shows it on sheet G-928.

## What a link is

A link is kept by the host, like a linked IFC model. The model stores no
points. A link names:

- the file, by its `sha384:` digest;
- the unit the person states: `m`, `mm`, `ft` or `us_ft`;
- how the cloud sits in the model: the file's own origin, or a stated
  translation (mm) and rotation (degrees about z);
- `synthetic`, for a made-up demo cloud.

The unit and placement are never read from the file. A LAS file can carry
coordinate system records (GeoTIFF keys or WKT). They are cited with their
record ids and WKT text, and nothing is read from them. A link with no stated
unit or placement is refused. A cloud that lands more than 100 km from the
model's origin is refused: state a translation.

## The file

This slice reads uncompressed LAS 1.2 to 1.4, point formats 0 to 10, up to
250 MB and 10 million points. LAZ (compressed) is refused. No new dependency
is added. A run gets a bounded sample: at most 60,000 points, thinned on a
voxel grid that starts at 20 mm and doubles until the sample fits.

## In a script

Scripts never open the file. Declare the read and the host sends the sample
with the run, after checking the file against its digest:

```ts
reads: { levels: true, pointClouds: ["showcase-scan"] }, // or pointClouds: true
```

- `building.scanLinks(ctx)`: the linked clouds, without points.
- `building.scanSlice(ctx, { link, at, thickness, level })`: a horizontal cut.
- `building.fitWalls(ctx, cut, spec)`: straight wall candidates, longest first.
  Each has `from`, `to` and `thickness` for `building.wall`. When the scan saw
  only one face, `thickness` is null and the side is the person's to choose.
  The confidence score combines face count, line fit and overlap. A high
  score does not establish the identity or accuracy of the proposed wall.
- `building.scanDeviation(ctx, { link, walls, tolerance })`: how far each
  wall's faces sit from the scan, with mean, 95th percentile, largest distance
  and a within/beyond status for nearby sample points. A wall without
  nearby points returns `no_points`.

The worked example is `scan-to-walls` (`npm run example -- scan-to-walls`).
Walls are placed through the normal check, preview and approval.

## On this computer

The local tool server links the Showcase's synthetic room scan
(`packages/bim-script/examples/fixtures/scan-room-synthetic.las`) to every
model it serves. A host passes its own links with `createLocalHost({
pointClouds })`. Set `target: { projectId, modelId }` on each custom file
link. Other models, including working copies with different IDs, cannot
read the file through this provider. An empty list links none.

## Not in this slice

- Showing the points in plan, section or 3D.
- A stored deviation record on each placed wall.
- LAZ, E57, PLY and CSV files.
- Linking a file from the editor or the command line.
- Curved walls, slabs, columns and openings.
