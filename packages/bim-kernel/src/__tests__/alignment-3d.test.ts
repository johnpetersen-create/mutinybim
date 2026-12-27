import {
  alignment3dLengthMm,
  alignmentSampleDistances,
  evaluateAlignmentFrame,
  evaluateCant,
  evaluateHorizontalSegment,
  evaluateHorizontal2d,
  evaluateVertical,
  sampleAlignment3d,
  stationAtDistanceMm,
  type Alignment3dSpec,
} from "../math/alignment-3d";

describe("3D infrastructure alignment math (clothoids, vertical curves, cant, linear offsets)", () => {
  it("evaluates Fresnel clothoid transition curve accurately against series expansion", () => {
    // Classic clothoid from straight (R=∞) to R=500m over L=100m (A = sqrt(500*100) = 223.6068m)
    const L = 100_000;
    const R = 500_000;
    const end = evaluateHorizontalSegment(
      { kind: "clothoid", startPoint: { x: 0, y: 0 }, startDirectionRad: 0, lengthMm: L, startRadiusMm: Infinity, endRadiusMm: R },
      L,
    );
    // Exact Fresnel end tangent angle: L / (2R) = 0.1 rad
    expect(end.directionRad).toBeCloseTo(0.1, 8);
    expect(end.curvaturePerMm).toBeCloseTo(1 / R, 12);
    // Analytical Fresnel series: x ≈ L*(1 - theta^2/10), y ≈ L*(theta/3 - theta^3/42)
    const th = 0.1;
    expect(end.x).toBeCloseTo(L * (1 - (th * th) / 10 + (th ** 4) / 216), 2);
    expect(end.y).toBeCloseTo(L * (th / 3 - (th ** 3) / 42), 2);
  });

  it("evaluates parabolic crest vertical curve summit and end gradient accurately", () => {
    // +2% to -2% over 200m -> summit at 100m, rise = 0.02*100 - (0.04/(2*200))*100^2 = 1.0m
    const vMid = evaluateVertical(
      [{ kind: "parabolic_arc", startDistMm: 0, horizontalLengthMm: 200_000, startHeightMm: 10_000, startGradient: 0.02, endGradient: -0.02 }],
      100_000,
    );
    expect(vMid.elevationMm).toBeCloseTo(11_000, 3);
    expect(vMid.gradient).toBeCloseTo(0, 6);

    const vEnd = evaluateVertical(
      [{ kind: "parabolic_arc", startDistMm: 0, horizontalLengthMm: 200_000, startHeightMm: 10_000, startGradient: 0.02, endGradient: -0.02 }],
      200_000,
    );
    expect(vEnd.elevationMm).toBeCloseTo(10_000, 3);
    expect(vEnd.gradient).toBeCloseTo(-0.02, 6);
  });

  it("evaluates Bloss cant ramp, station equations, and canted 3D offset frames", () => {
    const spec: Alignment3dSpec = {
      startStationMm: 1_000_000,
      railHeadDistanceMm: 1500,
      horizontal: [
        { kind: "line", startPoint: { x: 0, y: 0 }, startDirectionRad: 0, lengthMm: 100_000 },
        { kind: "circular_arc", startPoint: { x: 100_000, y: 0 }, startDirectionRad: 0, lengthMm: 50_000, startRadiusMm: 500_000 },
      ],
      vertical: [
        { kind: "constant_gradient", startDistMm: 0, horizontalLengthMm: 150_000, startHeightMm: 20_000, startGradient: 0.01 },
      ],
      cant: [
        { kind: "bloss_curve", startDistMm: 0, horizontalLengthMm: 100_000, startCantLeftMm: 0, endCantLeftMm: 150, startCantRightMm: 0, endCantRightMm: 0 },
      ],
      stationEquations: [{ distanceAlongMm: 100_000, outgoingStationMm: 1_200_000 }],
    };

    expect(alignment3dLengthMm(spec)).toBe(150_000);
    // At Bloss midpoint u=0.5: f(0.5) = 3(0.25) - 2(0.125) = 0.5 -> cant = 75 mm
    const midCant = evaluateCant(spec.cant, 1500, 50_000);
    expect(midCant.cantMm).toBeCloseTo(75, 4);
    expect(stationAtDistanceMm(spec, 50_000)).toBe(1_050_000);
    expect(stationAtDistanceMm(spec, 110_000)).toBe(1_210_000);

    const frame = evaluateAlignmentFrame(spec, 50_000, { lateralOffsetMm: 3000, verticalOffsetMm: 1000, cantMode: "follow" });
    // Exact 3D curve-normal offset on +1% grade shifts X slightly back (~-11.5mm)
    expect(frame.origin.x).toBeCloseTo(49_988.5, 0);
    expect(frame.origin.y).toBeGreaterThan(2900);
    expect(frame.origin.z).toBeGreaterThan(21_500);
    // Orthonormal frame check
    const dotTL = frame.tangent.x * frame.lateral.x + frame.tangent.y * frame.lateral.y + frame.tangent.z * frame.lateral.z;
    expect(Math.abs(dotTL)).toBeLessThan(1e-9);

    const samples = sampleAlignment3d(spec, 25_000);
    expect(samples.length).toBeGreaterThanOrEqual(7);
  });
});

it("keeps internal horizontal, vertical and cant changes between coarse samples", () => {
  const spec: Alignment3dSpec = {
    horizontal: [
      { kind: "line", startPoint: { x: 0, y: 0 }, startDirectionRad: 0, lengthMm: 41_000 },
      { kind: "line", startPoint: { x: 41_000, y: 0 }, startDirectionRad: 0, lengthMm: 59_000 },
    ],
    vertical: [{ kind: "constant_gradient", startDistMm: 30_000, horizontalLengthMm: 40_000, startHeightMm: 0, startGradient: 0 }],
    cant: [
      { kind: "linear_transition", startDistMm: 70_100, horizontalLengthMm: 200, startCantLeftMm: 0, endCantLeftMm: 120, startCantRightMm: 0 },
      { kind: "linear_transition", startDistMm: 70_300, horizontalLengthMm: 200, startCantLeftMm: 120, endCantLeftMm: 0, startCantRightMm: 0 },
    ],
  };
  const distances = alignmentSampleDistances(spec, 10_000);
  expect(distances).toEqual([...new Set(distances)].sort((a, b) => a - b));
  expect(distances).toEqual(expect.arrayContaining([0, 30_000, 41_000, 70_000, 70_100, 70_300, 70_500, 100_000]));
  const frames = sampleAlignment3d(spec, 10_000);
  expect(frames.map(f => f.distanceAlongMm)).toEqual(distances);
  expect(Math.max(...frames.map(f => f.cantRad))).toBeCloseTo(Math.asin(120 / 1500), 10);
  expect(alignmentSampleDistances(spec, 10_000, { startDistMm: 70_200, endDistMm: 70_400 })).toEqual([70_200, 70_250, 70_300, 70_350, 70_400]);
});

describe("alignment limits and frame orientation", () => {
  const base = { startPoint: { x: 0, y: 0 }, startDirectionRad: 0, lengthMm: 100000 };
  it.each(["parabolic_arc", "circular_arc"] as const)("extends %s on its endpoint tangents", kind => {
    const curve = [{ kind, startDistMm: 0, startHeightMm: 500, horizontalLengthMm: 100000, startGradient: 0.1, endGradient: -0.1 }];
    for (const [d, gradient] of [[-1000, 0.1], [101000, -0.1]] as const) {
      expect(evaluateVertical(curve, d).elevationMm).toBeCloseTo(400, 8);
      expect(evaluateVertical(curve, d).gradient).toBeCloseTo(gradient, 10);
    }
    expect(evaluateVertical(curve, 50000).gradient).toBeCloseTo(0, 10);
  });

  it("resolves a shallow circular grade change without losing the rise to cancellation", () => {
    const curve = [{ kind: "circular_arc", startDistMm: 0, startHeightMm: 0, horizontalLengthMm: 100000, startGradient: 0.01, endGradient: 0.01000000001 }] as const;
    expect(evaluateVertical(curve, 100000).elevationMm).toBeCloseTo(1000, 5);
  });

  it.each(["clothoid", "cubic_spiral", "sine_spiral", "cosine_spiral", "bloss_curve"] as const)("integrates mirrored %s transitions to equal and opposite angles", kind => {
    for (const direction of [-1, 1]) {
      const segment = { ...base, kind, startRadiusMm: 0, endRadiusMm: direction * 500000 };
      const spec = { horizontal: [segment] };
      const last = evaluateHorizontalSegment(segment, base.lengthMm);
      expect(last.directionRad).toBeCloseTo(direction * 0.1, 10);
      expect(evaluateAlignmentFrame(spec, -1000).origin.x).toBe(-1000);
      expect(evaluateAlignmentFrame(spec, 101000).origin.y).toBeCloseTo(last.y + 1000 * Math.sin(last.directionRad), 7);
    }
  });

  it("applies offsets before skew without rotating the placement", () => {
    const spec = { horizontal: [{ ...base, kind: "circular_arc", startRadiusMm: Infinity }] } as const;
    const frame = evaluateAlignmentFrame(spec, 5000, { lateralOffsetMm: 150, verticalOffsetMm: 20, longitudinalOffsetMm: 10, skewDeg: 90 });
    expect(frame.origin).toEqual({ x: 5010, y: 150, z: 20 });
    expect(frame.tangent.y).toBeCloseTo(1);
    expect(frame.lateral.x).toBeCloseTo(-1);
  });
});

it("evaluates empty alignments, a zero-length cant step and reversed sampling limits", () => {
  expect(evaluateHorizontal2d([], 500)).toEqual({ x: 0, y: 0, directionRad: 0, curvaturePerMm: 0 });
  const spec: Alignment3dSpec = {
    horizontal: [{ kind: "line", startPoint: { x: 0, y: 0 }, startDirectionRad: 0, lengthMm: 1000 }],
    cant: [{ kind: "constant_cant", startDistMm: 0, horizontalLengthMm: 0, startCantLeftMm: 20, startCantRightMm: 10 }],
  };
  expect(evaluateCant(spec.cant, 1500, 0).cantMm).toBe(10);
  expect(alignmentSampleDistances(spec, 10, { startDistMm: 400, endDistMm: 200 })).toEqual([400]);
  expect(() => alignmentSampleDistances(spec, NaN)).toThrow(RangeError);
  expect(() => alignmentSampleDistances({ horizontal: [{ ...spec.horizontal[0]!, lengthMm: 1e15 }] }, 1)).toThrow(RangeError);
  expect(evaluateCant(spec.cant, 1500, 1000).cantMm).toBe(10);
  expect(evaluateVertical([{ kind: "constant_gradient", startDistMm: 0, horizontalLengthMm: 10, startHeightMm: 0, startGradient: 0.1 }], 20).elevationMm).toBeCloseTo(2);
});
