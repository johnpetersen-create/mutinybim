import {
  buildAlignmentProfileBands,
  filterElementsByChainage,
  projectDevelopedElevation,
  sliceCorridorCrossSections,
  sweepSectionAlongAlignment,
  type Alignment3dSpec,
} from "../../index";

describe("corridor cross-section strips, developed elevation, profile bands, and chainage cropping", () => {
  const alignment: Alignment3dSpec = {
    startStationMm: 10_000_000, // Ch 10+000
    horizontal: [
      { kind: "circular_arc", startPoint: { x: 0, y: 0 }, startDirectionRad: 0, lengthMm: 60_000, startRadiusMm: 400_000, endRadiusMm: 400_000 },
    ],
    vertical: [
      { kind: "constant_gradient", startDistMm: 0, horizontalLengthMm: 60_000, startHeightMm: 10_000, startGradient: 0.02 },
    ],
    cant: [
      { kind: "constant_cant", startDistMm: 0, horizontalLengthMm: 60_000, startCantLeftMm: 75, endCantLeftMm: 75, startCantRightMm: 0, endCantRightMm: 0 },
    ],
  };

  const outer = [
    { x: -5000, y: -2000 },
    { x: 5000, y: -2000 },
    { x: 5000, y: 0 },
    { x: -5000, y: 0 },
  ];
  const hole = [
    { x: -3500, y: -1500 },
    { x: 3500, y: -1500 },
    { x: 3500, y: -400 },
    { x: -3500, y: -400 },
  ];

  const swept = sweepSectionAlongAlignment(
    alignment,
    [
      { distanceAlongMm: 0, outer, holes: [hole] },
      { distanceAlongMm: 60_000, outer, holes: [hole] },
    ],
    { stepMm: 5000 },
  )!;

  it("slices perpendicular cross-section strips along a curved canted hollow box-girder viaduct", () => {
    const strips = sliceCorridorCrossSections(
      alignment,
      [{ id: "deck-1", kind: "bridge.deck_segment", positionsMm: swept.positionsMm, indices: swept.indices }],
      [15_000, 30_000, 45_000],
    );

    expect(strips).toHaveLength(3);
    for (const st of strips) {
      expect(st.segments.length).toBeGreaterThanOrEqual(8); // outer + inner hollow cell walls
      expect(st.boundsUv).not.toBeNull();
      // Deck width is ~10m (-5000..+5000)
      expect(st.boundsUv!.maxU - st.boundsUv!.minU).toBeGreaterThan(9500);
      expect(st.boundsUv!.maxU - st.boundsUv!.minU).toBeLessThan(10500);
      expect(st.horizontalRadiusMm).toBeCloseTo(400_000, -2);
      expect(st.grade).toBeCloseTo(0.02, 4);
      expect(st.cantMm).toBeCloseTo(75, 0);
    }
    // Elevation climbs by 0.02 * 30m = 600mm between station 15m and 45m
    expect(strips[2]!.boundsUv!.maxV - strips[0]!.boundsUv!.maxV).toBeCloseTo(600, -1);
  });

  it("projects unrolled developed elevation envelopes and builds alignment profile bands", () => {
    const envs = projectDevelopedElevation(alignment, [
      { id: "deck-1", kind: "bridge.deck_segment", positionsMm: swept.positionsMm, indices: swept.indices },
    ]);
    expect(envs).toHaveLength(1);
    expect(envs[0]!.minStationMm).toBeCloseTo(10_000_000, -3);
    expect(envs[0]!.maxStationMm).toBeCloseTo(10_060_000, -3);
    expect(envs[0]!.bins.length).toBeGreaterThan(10);

    const bands = buildAlignmentProfileBands(alignment, [0, 30_000, 60_000]);
    expect(bands.map((b) => b.label)).toEqual(["Horiz Radius", "Vert Grade", "Applied Cant"]);
    expect(bands[0]!.values[1]!.text).toBe("R=400 m");
    expect(bands[1]!.values[1]!.text).toBe("2.00%");
    expect(bands[2]!.values[1]!.text).toBe("75 mm");
  });

  it("formats the radius and cant together without converting station data or grade", () => {
    const metric = buildAlignmentProfileBands(alignment, [30_000], "metric");
    const imperial = buildAlignmentProfileBands(alignment, [30_000], "imperial");
    expect(metric.map((row) => row.values[0]!.text)).toEqual(["R=400 m", "2.00%", "75 mm"]);
    expect(imperial.map((row) => row.values[0]!.text)).toEqual([`R=1,312'-4 1/16"`, "2.00%", `0'-2 15/16"`]);
    expect(imperial.map((row) => row.values[0]!.stationMm)).toEqual([10_030_000, 10_030_000, 10_030_000]);
  });

  it("crops elements cleanly by chainage window", () => {
    const candidates = [
      { id: "pier-0", centerMm: { x: 0, y: 0 } },
      { id: "pier-30", centerMm: { x: 29_972, y: 1124 } },
      { id: "pier-60", centerMm: { x: 59_775, y: 4491 } },
      { id: "far-away", centerMm: { x: 500_000, y: 500_000 } },
    ];
    const windowEls = filterElementsByChainage(alignment, candidates, 20_000, 40_000, { maxLateralMm: 5000 });
    expect(windowEls.map((e) => e.id)).toEqual(["pier-30"]);
    // Even with a wide default lateral corridor (80 m), elements outside longitudinal [20m, 40m] are excluded!
    const wideLatEls = filterElementsByChainage(alignment, candidates, 20_000, 40_000);
    expect(wideLatEls.map((e) => e.id)).toEqual(["pier-30"]);
  });
});

describe("bounded corridor sections", () => {
  const straight: Alignment3dSpec = {
    horizontal: [{ kind: "line", startPoint: { x: 0, y: 0 }, startDirectionRad: 0, lengthMm: 10_000 }],
  };
  const triangle = { id: "deck", positionsMm: [500, -4000, 1000, 500, 4000, 3000, 1000, 0, 2000], indices: [0, 1, 2] };
  const cut = (positionsMm: number[], indices = triangle.indices) => sliceCorridorCrossSections(
    straight, [{ ...triangle, positionsMm, indices }], [500], { maxHalfWidthMm: 1000 },
  )[0]!;
  it("interpolates the height at both crop edges even when neither end falls inside", () => {
    for (const indices of [[0, 1, 2], [1, 0, 2]]) {
      const strip = cut(triangle.positionsMm, indices);
      expect(strip.boundsUv).toEqual({ minU: -1000, maxU: 1000, minV: 1750, maxV: 2250 });
      expect(strip.segments).toHaveLength(1);
      expect(strip.chainageMm).toBe(500);
      expect(strip.horizontalRadiusMm).toBeNull();
    }
    const half = cut([500, -4000, 1000, 500, 0, 3000, 1000, 1000, 0]);
    expect(half.boundsUv).toEqual({ minU: -1000, maxU: 0, minV: 2500, maxV: 3000 });
  });
  it("ignores empty, nonfinite, distant and tangent triangles", () => {
    for (const pts of [[], [500, 0, 2, 520, 200, 300, 540, 0, 0],
      [500, -4000, 0, 500, -2000, 200, 550, 0, 0], [400, 0, 1, 500, 0, NaN, 600, 0, 3],
      [499.8, 0, 0, 499.9, 0, 1, 499.9, 1, 1], [550, 0, 0, 560, 0, 1, 570, 0, 2],
      [500, 1200, 200, 500, 1200, 300, 500, 2300, 300]]) {
      expect(cut(pts)).toMatchObject({ segments: [], boundsUv: null });
    }
    expect(cut(triangle.positionsMm, [0, 1, 8]).segments).toEqual([]);
  });

  it("uses the left of travel for every heading and retains vertical and tiny corner cuts correctly", () => {
    for (const heading of [Math.PI / 4, 3 * Math.PI / 4, 5 * Math.PI / 4, 7 * Math.PI / 4]) {
      const alignment = { horizontal: [{ ...straight.horizontal[0]!, startDirectionRad: heading }] };
      const cs = Math.cos(heading), sn = Math.sin(heading);
      const positionsMm = [-200, 200, 0].flatMap((u, i) => [500 * cs - u * sn, 500 * sn + u * cs, 10 * i]);
      const cut = sliceCorridorCrossSections(alignment, [{ ...triangle, positionsMm }], [500])[0]!;
      expect(cut.boundsUv?.minU).toBeCloseTo(-200);
      expect(cut.boundsUv?.maxU).toBeCloseTo(200);
    }
    expect(cut([500, 1400, 100, 500, 1200, 200, 1000, 0, 300]).boundsUv).toBeNull();
    expect(cut([500, 0, 100, 500, 0, 110, 510, 0, 120]).boundsUv).toEqual({ minU: 0, maxU: 0, minV: 100, maxV: 110 });
    expect(cut([500, 0, 100, 500, 0, 100.001, 510, 0, 120]).segments).toEqual([]);
  });

  it("applies station resets to labels without moving the physical section or clamping a far lateral vertex", () => {
    const route = { ...straight, stationEquations: [{ distanceAlongMm: 4000, outgoingStationMm: 14000 }] };
    expect(buildAlignmentProfileBands(route, [6000])[0]!.values).toEqual([{ stationMm: 16000, text: "TAN" }]);
    expect(sliceCorridorCrossSections(route, [], [6000])[0]).toMatchObject({ chainageMm: 16000, centerlineMm: { x: 6000 } });
    const deck = { ...triangle, label: "Deck", positionsMm: [2000, 120000, 30, 6000, 120000, 50, 9000, 120000, 40] };
    expect(projectDevelopedElevation(route, [deck], { sampleStepMm: 500, binSizeMm: 500 })[0]!.bins.map(b => b.stationMm)).toEqual([2000, 16000, 19000]);
    const envelopes = projectDevelopedElevation(route, [deck, { ...triangle, positionsMm: [] },
      { ...triangle, positionsMm: [0, 0, NaN] }, { ...triangle, positionsMm: [NaN, 0, 100] }]);
    expect(envelopes).toHaveLength(1);
    expect(envelopes[0]).toMatchObject({ label: "Deck", minStationMm: 2000, maxStationMm: 19000 });
    expect(envelopes[0]!.bins.map(b => b.stationMm)).toEqual([2000, 16000, 20000]);
  });

  it("keeps bounding boxes straddling a reversed window and ignores unlocated records", () => {
    const crossing = { id: "crossing", boundsMm: { minX: 2500, minY: -10, maxX: 3100, maxY: 10 } };
    const far = { id: "far", boundsMm: { minX: 0, minY: 1500, maxX: 10000, maxY: 3000 } };
    const elements = [{ id: "none" }, crossing, far];
    expect(filterElementsByChainage(straight, elements, 6000, 3000, { maxLateralMm: 500 })).toEqual([crossing]);
    expect(filterElementsByChainage(straight, elements, 20000, 30000)).toEqual([]);
  });
});
