/** @jest-environment node */
import {
  computeDemGridDimension,
  demSurfaceProperties,
  demTilesSurfaceProperties,
  generateSyntheticSiteContextBundle,
  ingestDemGridToLocalPoints,
  ingestDemTilesToLocalPoints,
  siteBoundingBoxWgs84,
  wgs84ToLocalSiteMm,
  type DemElevationGrid,
} from "../src";

const origin = { latitudeDeg: 43, longitudeDeg: -80 };
const grid: DemElevationGrid = {
  cols: 7, rows: 7, boundsWgs84: siteBoundingBoxWgs84(origin, 90),
  elevationsM: Array.from({ length: 49 }, (_, i) => i),
  demSource: { kind: "live", provider: "Example", resolutionM: 30, spacingM: 30, notice: "© Owner. ".repeat(40) },
};

it("preserves every tagged post and its full credit across callers", () => {
  const points = ingestDemGridToLocalPoints(grid, origin, { maxGridDim: 2 }).points;
  expect(points).toHaveLength(49);
  expect(points[0]?.elevationMm).toBe(0);
  expect(points.at(-1)?.elevationMm).toBe(48000);
  expect(demSurfaceProperties(grid, "Ground")).toEqual({
    name: "Live DEM · Example ≈30 m · 30.0 m spacing · approximate, not survey",
    sourceNotice: grid.demSource!.notice,
  });
  expect(demSurfaceProperties({ ...grid, demSource: { ...grid.demSource!, kind: "synthetic" } }).name).toMatch(/^Synthetic DEM/);
  const { demSource, ...untagged } = grid;
  expect(demSurfaceProperties(untagged, "Ground")).toEqual({ name: "Ground" });
  expect(ingestDemGridToLocalPoints(untagged, origin, { maxGridDim: 2 }).points).toHaveLength(4);
});

it("rejects partial, ambiguous or oversized tagged grids before building any geometry", () => {
  for (const bad of [{ nodataValue: 42 }, { elevationsM: grid.elevationsM.slice(1) }, { rows: 0 }, { cols: 7.5 },
    { boundsWgs84: { ...grid.boundsWgs84, west: grid.boundsWgs84.east } },
    { boundsWgs84: { ...grid.boundsWgs84, south: NaN } }, { datumOffsetM: Infinity },
    { demSource: { ...grid.demSource!, provider: "  " } },
    { elevationsM: [...grid.elevationsM.slice(1), NaN] },
    { cols: 65, elevationsM: Array(455).fill(1) }, { demSource: { ...grid.demSource!, spacingM: 0 } }]) {
    expect(() => ingestDemGridToLocalPoints({ ...grid, ...bad }, origin)).toThrow(/complete grid/);
  }
});

it("keeps the survey warning visible even for long provider names", () => {
  const source = { ...grid.demSource!, provider: "Long provider ".repeat(20), resolutionM: 1 / 3, spacingM: 100, surface: "DSM" as const };
  const { name } = demSurfaceProperties({ ...grid, demSource: source });
  expect(name.length).toBeLessThanOrEqual(120);
  expect(name).toMatch(/approximate, not survey$/);
});

it("scales adaptive DEM dimensions by site extent and honours provider caps", () => {
  // 30 m source (Copernicus GLO-30) scales from 7x7 up to 61x61 across site radii
  expect(computeDemGridDimension(50, 30)).toBe(7);
  expect(computeDemGridDimension(100, 30)).toBe(9);
  expect(computeDemGridDimension(300, 30)).toBe(21);
  expect(computeDemGridDimension(500, 30)).toBe(35);
  expect(computeDemGridDimension(900, 30)).toBe(61);
  expect(computeDemGridDimension(2_000, 30)).toBe(61);
  expect(computeDemGridDimension(10_000, 30)).toBe(61);
  expect(computeDemGridDimension(25_000, 30)).toBe(61);
  // Open-Elevation stays bounded to 7x7 (49 coords) at every radius
  for (const radius of [100, 500, 2_000, 10_000, 25_000]) {
    expect(computeDemGridDimension(radius, 250, { maxDimension: 7 })).toBe(7);
  }
  expect(() => computeDemGridDimension(100, 0)).toThrow(/resolutionM/);
  expect(() => computeDemGridDimension(100, 30, { minDimension: 8 })).toThrow(/odd integers/);
  expect(() => computeDemGridDimension(100, 30, { maxDimension: 20 })).toThrow(/odd integers/);
});

it("scales offline synthetic terrain grid density and full extent up to 25 km", () => {
  const cases = [
    [100, 13],
    [120, 13],
    [300, 21],
    [500, 35],
    [2_000, 61],
    [10_000, 61],
  ] as const;
  for (const [radiusM, expectedDim] of cases) {
    const bundle = generateSyntheticSiteContextBundle(origin, radiusM, {
      includeBuildings: false,
      includeTerrain: true,
      includeImagery: false,
    });
    expect(bundle.demGrid?.cols).toBe(expectedDim);
    expect(bundle.demGrid?.rows).toBe(expectedDim);
    expect(bundle.demGrid?.elevationsM).toHaveLength(expectedDim ** 2);
    const ne = wgs84ToLocalSiteMm(bundle.demGrid!.boundsWgs84.north, bundle.demGrid!.boundsWgs84.east, origin);
    expect(ne.x).toBeCloseTo(radiusM * 1000, -3);
    expect(ne.y).toBeCloseTo(radiusM * 1000, -3);
  }
});

it("stitches adjacent and overlapping DEM tiles with seam deduplication, finer-spacing precedence and full credit", () => {
  const box = siteBoundingBoxWgs84(origin, 1_000);
  const midLat = (box.south + box.north) / 2;
  const midLon = (box.west + box.east) / 2;
  const makeTile = (
    boundsWgs84: DemElevationGrid["boundsWgs84"],
    cols: number,
    rows: number,
    elev: number,
    spacingM: number,
    notice: string,
  ): DemElevationGrid => ({
    cols,
    rows,
    boundsWgs84,
    elevationsM: Array(cols * rows).fill(elev),
    demSource: { kind: "live", provider: "Copernicus GLO-30", resolutionM: 30, spacingM, surface: "DSM", notice },
  });

  // 2x2 adjacent 5x5 tiles share an interior cross seam (9 shared posts: 4*25 - 9*2 + 1? Wait:
  // 2x2 grid of 5x5 tiles produces a 9x9 unique lattice = 81 unique posts, 100 - 81 = 19 deduplicated!).
  const tiles = [
    makeTile({ south: midLat, west: box.west, north: box.north, east: midLon }, 5, 5, 100, 250, "Credit A"),
    makeTile({ south: midLat, west: midLon, north: box.north, east: box.east }, 5, 5, 100, 250, "Credit A"),
    makeTile({ south: box.south, west: box.west, north: midLat, east: midLon }, 5, 5, 100, 250, "Credit A"),
    makeTile({ south: box.south, west: midLon, north: midLat, east: box.east }, 5, 5, 100, 250, "Credit B"),
  ];
  const mosaic = ingestDemTilesToLocalPoints(tiles, origin);
  expect(mosaic.tileCount).toBe(4);
  expect(mosaic.points).toHaveLength(81);
  expect(mosaic.deduplicatedCount).toBe(19);
  const props = demTilesSurfaceProperties(tiles);
  expect(props.name).toContain("Live DEM (4 tiles) · Copernicus GLO-30 ≈30 m DSM · 250.0 m spacing");
  expect(props.name).toMatch(/approximate, not survey$/);
  expect(props.sourceNotice).toBe("Credit A | Credit B");

  // Overlapping finer tile wins over coarser outer tile at coincident coordinates.
  const coarse = makeTile(box, 3, 3, 50, 1000, "Outer");
  const fine = makeTile(box, 3, 3, 72.5, 50, "Inner");
  const nested = ingestDemTilesToLocalPoints([coarse, fine], origin);
  expect(nested.points).toHaveLength(9);
  expect(nested.points.every((p) => p.elevationMm === 72_500)).toBe(true);
  expect(demTilesSurfaceProperties([coarse, fine]).name).toContain("50.0–1000.0 m spacing");

  // Refusals: mixed tagged/untagged, incomplete tagged tile, and exceeding point cap.
  const { demSource: _drop, ...untaggedTile } = coarse;
  expect(() => ingestDemTilesToLocalPoints([fine, untaggedTile], origin)).toThrow(/mix tagged and untagged/);
  expect(() => ingestDemTilesToLocalPoints([fine, { ...coarse, nodataValue: 50 }], origin)).toThrow(/complete grid/);
  expect(() => ingestDemTilesToLocalPoints(tiles, origin, { maxTotalPoints: 50 })).toThrow(/50-point native TIN limit/);
});

it("never presents synthetic posts as live or triangulates across absent tagged tiles", () => {
  const synthetic = { ...grid, demSource: { ...grid.demSource!, kind: "synthetic" as const } };
  expect(() => ingestDemTilesToLocalPoints([grid, synthetic], origin)).toThrow(/mix live and synthetic/);
  expect(() => demTilesSurfaceProperties([synthetic, grid])).toThrow(/mix live and synthetic/);

  const west = { ...grid, boundsWgs84: { ...grid.boundsWgs84, east: -80.0001 } };
  const east = { ...grid, boundsWgs84: { ...grid.boundsWgs84, west: -79.9999 } };
  expect(() => ingestDemTilesToLocalPoints([west, east], origin)).toThrow(/gap/);
  // Joining both sides at the north and south leaves a hole in the centre.
  const north = { ...grid, boundsWgs84: { ...grid.boundsWgs84, south: 43.0001 } };
  const south = { ...grid, boundsWgs84: { ...grid.boundsWgs84, north: 42.9999 } };
  expect(() => ingestDemTilesToLocalPoints([north, west, south, east], origin)).toThrow(/gap/);
  expect(ingestDemTilesToLocalPoints([west, east, grid], origin).tileCount).toBe(3);
});

it("stops at the first unique post over budget before reading more tiles", () => {
  const later = { ...grid, get elevationsM(): never { throw new Error("unnecessary read"); } };
  expect(() => ingestDemTilesToLocalPoints([grid, later], origin, { maxTotalPoints: 48 })).toThrow(/48-point native TIN limit/);
  expect(ingestDemTilesToLocalPoints([grid, grid], origin, { maxTotalPoints: 49 }).points).toHaveLength(49);
});
