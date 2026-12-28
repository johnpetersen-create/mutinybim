import * as geometry from "../math/geometry-index";
import { computeTriangleMeshVolumeM3, signedTriangleMeshVolumeM3, correspondingSectionProfiles, interpolateSectionProfile, triangulateProfileLoops, closedTriangleMeshVolumeM3, sweepSectionAlongAlignment, tessellateSectionedSolid, type SectionedStation } from "../math/sectioned-solid";
import type { Alignment3dSpec } from "../math/alignment-3d";

describe("Multi-loop variable-section loft & alignment sweep solids", () => {
  it("interpolates matching boundaries and cells without bridging absent vertices", () => {
    const outer = [{ x: 0, y: 0 }, { x: 0, y: 8 }, { x: 8, y: 0 }];
    const hole = [{ x: 1, y: 1 }, { x: 1, y: 2 }, { x: 2, y: 1 }];
    const scaled = (ring: typeof outer, scale: number) => ring.map(({ x, y }) => ({ x: x * scale, y: y * scale }));
    const a = { outer, holes: [hole] };
    const b = { outer: scaled(outer, 3), holes: [scaled(hole, 3)] };
    expect(interpolateSectionProfile(a, b, 0.5)).toEqual({ outer: scaled(outer, 2), holes: [scaled(hole, 2)] });
    expect(interpolateSectionProfile(a, { outer }, 0.5)).toBeNull();
    expect(interpolateSectionProfile(a, { outer, holes: [hole.slice(1)] }, 0.5)).toBeNull();
    expect(interpolateSectionProfile(a, b, 1.01)).toBeNull();
  });

  it("tessellates a hollow concrete box girder with exact analytical volume parity", () => {
    // 20m straight hollow box girder: 6m x 2m outer, 4m x 1m inner cell -> cross-section area = 12 - 4 = 8 m^2 -> V = 160 m^3
    const outer = [
      { x: -3000, y: -1000 },
      { x: 3000, y: -1000 },
      { x: 3000, y: 1000 },
      { x: -3000, y: 1000 },
    ];
    const hole = [
      { x: -2000, y: -500 },
      { x: 2000, y: -500 },
      { x: 2000, y: 500 },
      { x: -2000, y: 500 },
    ];
    const stations: SectionedStation[] = [
      { frame: { origin: { x: 0, y: 0, z: 0 }, uAxis: { x: 0, y: 1, z: 0 }, vAxis: { x: 0, y: 0, z: 1 }, normal: { x: 1, y: 0, z: 0 } }, outer, holes: [hole] },
      { frame: { origin: { x: 20_000, y: 0, z: 0 }, uAxis: { x: 0, y: 1, z: 0 }, vAxis: { x: 0, y: 0, z: 1 }, normal: { x: 1, y: 0, z: 0 } }, outer, holes: [hole] },
    ];

    const mesh = tessellateSectionedSolid(stations, { capEnds: true });
    expect(mesh).not.toBeNull();
    expect(mesh!.indices.length).toBeGreaterThan(24);
    expect(mesh!.volumeM3).toBeCloseTo(160, 2);
  });

  it("sweeps a haunched (variable-depth) hollow box girder along a curved canted alignment", () => {
    const alignment: Alignment3dSpec = {
      horizontal: [
        { kind: "circular_arc", startPoint: { x: 0, y: 0 }, startDirectionRad: 0, lengthMm: 40_000, startRadiusMm: 400_000 },
      ],
      vertical: [
        { kind: "parabolic_arc", startDistMm: 0, horizontalLengthMm: 40_000, startHeightMm: 10_000, startGradient: 0.02, endGradient: -0.02 },
      ],
      cant: [
        { kind: "constant_cant", startDistMm: 0, horizontalLengthMm: 40_000, startCantLeftMm: 60, startCantRightMm: 0 },
      ],
    };

    const deepOuter = [
      { x: -5000, y: -3000 },
      { x: 5000, y: -3000 },
      { x: 5000, y: 0 },
      { x: -5000, y: 0 },
    ];
    const shallowOuter = [
      { x: -5000, y: -1800 },
      { x: 5000, y: -1800 },
      { x: 5000, y: 0 },
      { x: -5000, y: 0 },
    ];
    const deepHole = [
      { x: -3500, y: -2400 },
      { x: 3500, y: -2400 },
      { x: 3500, y: -400 },
      { x: -3500, y: -400 },
    ];
    const shallowHole = [
      { x: -3500, y: -1300 },
      { x: 3500, y: -1300 },
      { x: 3500, y: -400 },
      { x: -3500, y: -400 },
    ];

    const mesh = sweepSectionAlongAlignment(
      alignment,
      [
        { distanceAlongMm: 0, outer: deepOuter, holes: [deepHole] },
        { distanceAlongMm: 20_000, outer: shallowOuter, holes: [shallowHole] },
        { distanceAlongMm: 40_000, outer: deepOuter, holes: [deepHole] },
      ],
      { stepMm: 5000 },
    );

    expect(mesh).not.toBeNull();
    // Average net area: deep = 30 - 14 = 16 m^2, shallow = 18 - 6.3 = 11.7 m^2 -> avg ~13.85 m^2 * 40m ≈ 554 m^3
    expect(mesh!.volumeM3).toBeGreaterThan(500);
    expect(mesh!.volumeM3).toBeLessThan(610);
  });
});

it.each([0, 30000, 450000000])("measures only complete solids at offset %i mm, including repeated cap vertices", offset => {
  const points = [0, 0, 0, 1000, 0, 0, 0, 2000, 0, 0, 0, 3000, 0, 0, 0].map(v => v + offset);
  const faces = [4, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3];
  expect(closedTriangleMeshVolumeM3(points, faces)).toBeCloseTo(1, 10);
  expect(closedTriangleMeshVolumeM3(points, faces.slice(3))).toBeUndefined();
  expect(closedTriangleMeshVolumeM3(points, [...faces, 0, 2, 1, 0, 1, 2])).toBeUndefined();
  expect(closedTriangleMeshVolumeM3(points, [0, 1, 2, ...faces.slice(3)])).toBeUndefined();
  expect(closedTriangleMeshVolumeM3(points, [404, ...faces.slice(1)])).toBeUndefined();
});

describe("hollow station correspondence", () => {
  const box = (x: number, y: number) => [{ x, y }, { x: -x, y }, { x: -x, y: -y }, { x, y: -y }];
  const outer = box(3000, 1000), hole = box(2000, 500);
  const alignment: Alignment3dSpec = {
    horizontal: [{ kind: "line", startPoint: { x: 0, y: 0 }, startDirectionRad: 0, lengthMm: 20000 }],
  };
  const first = { distanceAlongMm: 0, outer, holes: [hole] };
  const last = { ...first, distanceAlongMm: 20000 };

  it("preserves corners, volume and closure regardless of ring start, winding or extra edge samples", () => {
    for (const reverse of [true, false]) for (let i = 0; i < 4; i++) {
      const rotate = (pts: typeof outer) => {
        const loop = [...pts.slice(i), ...pts.slice(0, i)];
        if (reverse) loop.reverse();
        return [...loop, loop[0]!];
      };
      const extra = [outer[0]!, { x: 100, y: 1000 }, ...outer.slice(1)];
      const end = { ...last, outer: rotate(extra), holes: [rotate(hole)] };
      const mesh = sweepSectionAlongAlignment(alignment, [end, first])!;
      expect(mesh.volumeM3).toBeCloseTo(160, 7);
      expect(closedTriangleMeshVolumeM3(mesh.positionsMm, mesh.indices)).toBeCloseTo(160, 7);
    }
  });

  it("rejects ambiguous stations and invalid voids instead of counting the envelope", () => {
    for (const override of [
      { distanceAlongMm: 0 }, { distanceAlongMm: NaN }, { holes: [] }, { holes: [[]] },
      { holes: [hole.slice(0, 2)] }, { holes: [box(3000, 500)] }, { holes: [box(3100, 500)] },
      { holes: [[...hole, { x: NaN, y: 0 }]] }, { outer: [outer[0]!, outer[2]!, outer[1]!, outer[3]!] },
    ]) expect(sweepSectionAlongAlignment(alignment, [first, { ...last, ...override }])).toBeNull();
    expect(sweepSectionAlongAlignment(alignment, [first, first, last])).toBeNull();
  });

  it.each([[1, 1], [1, -1], [-1, 1], [-1, -1]] as const)("closes a growing chamfer at corner (%i, %i) regardless of ring start", (sx, sy) => {
    const plain = box(3000, 1000);
    const bevel = [{ x: 3000, y: 900 }, { x: 2900, y: 1000 }, ...plain.slice(1)].map(p => ({ x: sx * p.x, y: sy * p.y }));
    const rotate = (p: typeof plain, i: number) => p.slice(i).concat(p.slice(0, i));
    // The removed triangular pyramid grows from zero to 100 mm on each leg.
    const expected = 240 - 0.1 * 0.1 * 20 / 6;
    for (let i = 0; i < plain.length; i++) for (let j = 0; j < bevel.length; j++) {
      const pair = [rotate(plain, i), rotate(bevel, j).reverse()];
      for (const [a, b] of [pair, pair.slice().reverse()]) {
        const mesh = sweepSectionAlongAlignment(alignment, [
          { distanceAlongMm: 0, outer: a! }, { distanceAlongMm: 20000, outer: b! },
        ])!;
        expect(mesh.volumeM3).toBeCloseTo(expected, 8);
        expect(closedTriangleMeshVolumeM3(mesh.positionsMm, mesh.indices)).toBeCloseTo(expected, 8);
      }
    }
  });

  it("matches the two box girder cells by location even when the file lists them in reverse", () => {
    const cell = (cx: number) => box(1000, 500).map(p => ({ ...p, x: p.x + cx }));
    const cells = [cell(-1500), cell(1500)];
    const mesh = sweepSectionAlongAlignment(alignment, [
      { ...first, holes: cells }, { ...last, holes: cells.slice().reverse() },
    ])!;
    expect(mesh.volumeM3).toBeCloseTo(160, 8);
    expect(closedTriangleMeshVolumeM3(mesh.positionsMm, mesh.indices)).toBeCloseTo(160, 8);
  });

  it("tracks stacked voids by position when the wider cell changes over the span", () => {
    const cell = (y: number, w: number) => box(w, 200).map(p => ({ ...p, y: p.y + y }));
    const mesh = sweepSectionAlongAlignment(alignment, [
      { ...first, holes: [cell(-500, 1000), cell(500, 1500)] },
      { ...last, holes: [cell(500, 1000), cell(-500, 1500)] },
    ])!;
    expect(mesh.volumeM3).toBeCloseTo(200, 8);
  });

  it("keeps a bevel inside a void closed and refuses transitions that skip a corner", () => {
    const bevel = [{ x: 2000, y: 400 }, { x: 1900, y: 500 }, ...hole.slice(1)];
    const mesh = sweepSectionAlongAlignment(alignment, [first, { ...last, holes: [bevel] }])!;
    expect(mesh.volumeM3).toBeCloseTo(160 + 0.1 * 0.1 * 20 / 6, 8);
    const small = bevel.map(p => ({ x: p.x / 100 + 2500, y: p.y / 100 + 800 }));
    expect(sweepSectionAlongAlignment(alignment, [
      { distanceAlongMm: 0, outer }, { distanceAlongMm: 20000, outer: small },
    ])).toBeNull();
  });
});

describe("concrete volume and topology boundaries", () => {
  const box = (x: number, y: number, w: number, h: number) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
  const outer = box(0, 0, 1000, 1000);
  const section = (x: number): SectionedStation => ({ outer, frame: { origin: { x, y: 0, z: 0 },
    uAxis: { x: 0, y: 1, z: 0 }, vAxis: { x: 0, y: 0, z: 1 }, normal: { x: 1, y: 0, z: 0 } } });
  it("measures the physical volume even when the presentation omits end caps", () => {
    const stations = [section(0), section(1000)];
    const open = tessellateSectionedSolid(stations, { capEnds: false })!;
    expect(open.indices).toHaveLength(24);
    expect(open.volumeM3).toBeCloseTo(1, 10);
    expect(closedTriangleMeshVolumeM3(open.positionsMm, open.indices)).toBeUndefined();
    const shifted = tessellateSectionedSolid(stations, { originShiftMm: { x: 100, y: 200, z: 300 } })!;
    expect(shifted.positionsMm.slice(0, 3)).toEqual([-100, -200, -300]);
    expect(shifted.volumeM3).toBeCloseTo(1, 10);
  });
  it("does not invent coordinates for broken triangle buffers or accept a flat shell", () => {
    expect(computeTriangleMeshVolumeM3([], [])).toBe(0);
    const tetra = [0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3];
    const points = [0, 0, 0, 1000, 0, 0, 0, 1000, 0, 0, 0, 1000];
    expect(closedTriangleMeshVolumeM3(points, tetra)).toBeCloseTo(1 / 6, 9);
    expect(computeTriangleMeshVolumeM3(points, tetra)).toBeCloseTo(1 / 6, 9);
    expect(signedTriangleMeshVolumeM3(points, tetra)).toBeCloseTo(1 / 6, 9);
    const insideOut = [...tetra].reverse();
    expect(signedTriangleMeshVolumeM3(points, insideOut)).toBeCloseTo(-1 / 6, 9);
    expect(computeTriangleMeshVolumeM3(points, insideOut)).toBeCloseTo(1 / 6, 9);
    expect(closedTriangleMeshVolumeM3(points, insideOut)).toBeCloseTo(1 / 6, 9);
    const sparse = tetra.slice();
    delete sparse[2];
    expect(closedTriangleMeshVolumeM3(points, sparse)).toBeUndefined();
    expect(() => signedTriangleMeshVolumeM3(points, sparse)).toThrow(RangeError);
    expect(closedTriangleMeshVolumeM3([...points.slice(0, 9), 20, 20, 0], tetra)).toBeUndefined();
    expect(closedTriangleMeshVolumeM3(points, [0, 0, ...tetra.slice(2)])).toBeUndefined();
    for (const [pos, idx] of [[[NaN, ...points.slice(1)], tetra], [points, [...tetra, 0]], [points.slice(1), tetra],
      [points, [100, ...tetra.slice(1)]], [points, [0.5, ...tetra.slice(1)]]] as const) {
      expect(closedTriangleMeshVolumeM3(pos, idx)).toBeUndefined();
      expect(() => computeTriangleMeshVolumeM3(pos, idx)).toThrow(RangeError);
    }
  });
  it("withholds ambiguous cells, lost profiles and coincident stations", () => {
    expect(correspondingSectionProfiles([])).toEqual([]);
    const pair = (a: number, b: number) => ({ outer, holes: [box(a, 100, 50, 50), box(b, 100, 50, 50)] });
    expect(correspondingSectionProfiles([pair(100, 250), pair(300, 650)])).toBeNull();
    const skipped = [{ x: 100, y: 100 }, { x: 900, y: 900 }, { x: 100, y: 900 }];
    const five = [{ x: 100, y: 100 }, { x: 400, y: 100 }, { x: 450, y: 120 }, { x: 900, y: 900 }, { x: 100, y: 900 }];
    expect(correspondingSectionProfiles([{ outer, holes: [skipped] }, { outer, holes: [box(650, 200, 80, 80)] }])).toBeNull();
    expect(correspondingSectionProfiles([{ outer, holes: [box(100, 100, 800, 800)] }, { outer, holes: [five] }])).toBeNull();
    const hair = [{ x: 0, y: 0 }, { x: 0.0000005, y: 0 }, { x: 1000, y: 1000 }];
    expect(correspondingSectionProfiles([{ outer: hair }])).toBeNull();
    expect(correspondingSectionProfiles([{ outer, holes: [hair.map(p => ({ x: p.x / 2 + 10, y: p.y / 2 + 10 }))] }])).toBeNull();
    expect(tessellateSectionedSolid([])).toBeNull();
    expect(tessellateSectionedSolid([section(0), { ...section(1), outer: [] }])).toBeNull();
    expect(tessellateSectionedSolid([section(NaN), section(1)])).toBeNull();
    // A sub-micron notch can pass the ring area check while all usable ears
    // are below the triangulator tolerance. Never return an open skin as solid.
    const tiny = Array.from({ length: 10 }, (_, i) => {
      const r = i % 2 ? 0.0000175 : 0.000035;
      return { x: r * Math.cos(i * Math.PI / 5), y: r * Math.sin(i * Math.PI / 5) };
    });
    expect(tessellateSectionedSolid([0, 100].map(x => ({ ...section(x), outer: tiny })))).toBeNull();
    expect(tessellateSectionedSolid([section(1), section(1)])).toBeNull();
    const route = { horizontal: [] };
    expect(sweepSectionAlongAlignment(route, [])).toBeNull();
    expect(sweepSectionAlongAlignment({ horizontal: [{ kind: "line", startPoint: { x: 0, y: 0 }, startDirectionRad: 0, lengthMm: 1000 }] },
      [0, 500, 1000].map(distanceAlongMm => ({ outer, distanceAlongMm })))!.volumeM3).toBeCloseTo(1, 9);
    expect(sweepSectionAlongAlignment(route, [{ outer, distanceAlongMm: 0 }, { outer, distanceAlongMm: 1e12 }])).toBeNull();
  });
  it.each([1, -1])("keeps every straight-edge sample without a quadratic ear search (winding %i)", sign => {
    const square = Array.from({ length: 256 }, (_, i) => {
      const t = i % 64;
      const x = i < 64 ? t : i < 128 ? 64 : i < 192 ? 64 - t : 0;
      const y = i < 64 ? 0 : i < 128 ? t : i < 192 ? 64 : 64 - t;
      return { x: 4e9 + x, y: 6e9 + y };
    });
    const check = (points: { x: number; y: number }[], expected: number) => {
      const ring = points.map((p, id) => ({ ...p, id }));
      // Count checked vertex reads instead of timing a shared CI runner.
      const reads = jest.spyOn(geometry, "geometryAt");
      let ids: number[] | null;
      try {
        ids = triangulateProfileLoops(sign > 0 ? ring : ring.slice().reverse(), []);
        // Include coverage and source-ID remapping in one traversal.
        expect(reads.mock.calls.length).toBeLessThan(18 * ring.length);
      } finally {
        reads.mockRestore();
      }
      expect(ids).toHaveLength(3 * (ring.length - 2));
      if (!ids) throw new Error("Missing face");
      expect(new Set(ids).size).toBe(ring.length);
      let area = 0;
      for (let i = 0; i < ids.length; i += 3) {
        const a = ring[ids[i]!]!, b = ring[ids[i + 1]!]!, c = ring[ids[i + 2]!]!;
        const twice = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
        expect(twice * sign).toBeGreaterThan(0);
        area += twice / 2;
      }
      expect(area).toBe(sign * expected);
    };
    check(square, 64 * 64);
    // Both subdivided edges can belong to the same triangle.
    check([...square.slice(0, 65), ...square.slice(192)], 64 * 64 / 2);
    // A sampled edge can meet a single, unsplit edge at the pivot.
    check(square.slice(0, 193), 64 * 64);
  });

  it("retains source IDs across hole bridges and repeated corners without changing the input", () => {
    const point = (x: number, y: number, id: number) => Object.freeze({ x, y, id });
    const rim = Object.freeze([point(0, 0, 11), point(0, 10, 13), point(10, 10, 17), point(10, 0, 19), point(0, 0, 23)]);
    const hole = Object.freeze([point(2, 2, 29), point(6, 2, 31), point(6, 2, 37), point(6, 6, 41), point(2, 6, 43)]);
    const ids = triangulateProfileLoops(rim, [hole]);
    expect(ids).toHaveLength(24);
    expect(new Set(ids)).toEqual(new Set([13, 17, 19, 23, 29, 37, 41, 43]));
    const points = new Map([...rim, ...hole].map(p => [p.id, p]));
    let area = 0;
    for (let i = 0; ids && i < ids.length; i += 3) {
      const a = points.get(ids[i]!)!, b = points.get(ids[i + 1]!)!, c = points.get(ids[i + 2]!)!;
      const twice = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
      expect(twice).toBeLessThan(0);
      area += twice / 2;
    }
    expect(area).toBe(-84);
  });

  it("triangulates a three-point face and refuses an impossible cap", () => {
    const vertices = outer.map((p, id) => ({ ...p, id }));
    expect(triangulateProfileLoops(vertices.slice(0, 3), [])).toEqual([0, 1, 2]);
    expect(triangulateProfileLoops(vertices, [vertices])).toBeNull();
    expect(triangulateProfileLoops(vertices, [vertices.slice(0, 2)])).toBeNull();
    const outside = box(2000, 2000, 200, 200).map((p, i) => ({ ...p, id: i + 4 }));
    expect(triangulateProfileLoops(vertices, [outside])).toBeNull();
    expect(triangulateProfileLoops(vertices, [[outside[0]!, outside[0]!, outside[0]!]])).toBeNull();
    expect(triangulateProfileLoops(vertices, [outside.map(p => ({ ...p, x: NaN }))])).toBeNull();
    expect(triangulateProfileLoops(vertices, [[{ ...outside[0]!, x: Infinity }, ...outside.slice(1)]])).toBeNull();
    expect(triangulateProfileLoops([vertices[2]!, vertices[1]!, vertices[0]!, vertices[3]!], [])).toHaveLength(6);
    expect(triangulateProfileLoops(vertices.slice(1).concat(vertices[0]!), [])).toHaveLength(6);
  });
});
