/** @jest-environment node */
import { sampleSweptDiskCenterline, tessellateSweptDisk, sweptDiskArcs, sweptDiskBoundsMm, sweptDiskPathLengthMm, type SweptDiskPath } from "../math/swept-disk";

function quarter(steps: number, r: number, angle = 0): SweptDiskPath {
  return {
    radiusMm: 8,
    pointsMm: Array.from({ length: steps + 1 }, (_, i) => {
      const t = angle + i * Math.PI / (steps * 2);
      return { x: r * Math.cos(t), y: 21, z: r * Math.sin(t) };
    }),
    arcs: [{ start: 0, end: steps, sweepRad: Math.PI / 2 }],
  };
}

it.each([3, 4, 5, 6, 24, 128])("measures a 1004 mm radius arc independently of its %i display chords", steps => {
  const path = quarter(steps, 1004);
  const length = 1004 * Math.PI / 2;
  expect(sweptDiskPathLengthMm(path)).toBeCloseTo(length, 8);
  expect(sweptDiskPathLengthMm({ ...path, arcs: undefined })).toBeLessThan(length);
  const reversed = [...path.pointsMm].reverse().map(p => ({ x: 4000000 + p.x, y: p.z, z: p.y }));
  expect(sweptDiskPathLengthMm({ ...path, pointsMm: reversed })).toBeCloseTo(length, 6);
});

it.each([3, 6, 24])("measures distance to the finite arc between its %i display chords", (n) => {
  const arc = sweptDiskArcs(quarter(n, 1000))[0]!;
  const t = Math.PI / (4 * n);
  const x = 1000 * Math.cos(t), z = 1000 * Math.sin(t);
  expect(arc.distanceTo({ x, y: 21, z })).toBeCloseTo(0, 7);
  expect(arc.distanceTo({ x, y: 24, z })).toBeCloseTo(3, 7);
  expect(arc.distanceTo({ x: 1000, y: 21, z: -30 })).toBeCloseTo(30, 7);
  expect(arc.distanceTo({ x: -40, y: 21, z: 1000 })).toBeCloseTo(40, 7);
});

it("includes off-station extrema and the return span on a rotated full turn", () => {
  const steps = 24;
  const pointsMm = Array.from({ length: steps }, (_, i) => {
    const t = (i + 0.5) * 2 * Math.PI / steps;
    return { x: 1000 * Math.cos(t), y: 1000 * Math.sin(t), z: 0 };
  });
  const path = { radiusMm: 8, closed: true, pointsMm, arcs: [{ start: 0, end: steps, sweepRad: 2 * Math.PI }] };
  expect(sweptDiskPathLengthMm(path)).toBeCloseTo(2000 * Math.PI, 8);
  const samples = sampleSweptDiskCenterline(path);
  expect(samples).toHaveLength(121);
  expect(samples.at(-1)).toBe(samples[0]);
  expect(samples.filter((_, i) => i % 5 === 0)).toEqual([...pointsMm, pointsMm[0]]);
  const bounds = sweptDiskBoundsMm([path])!;
  expect(bounds.min.x).toBeCloseTo(-1008, 8);
  expect(bounds.min.y).toBeCloseTo(-1008, 8);
  expect(bounds.max.x).toBeCloseTo(1008, 8);
  expect(bounds.max.y).toBeCloseTo(1008, 8);
});

it("preserves straight leads and adjoining spans without counting their internal chords", () => {
  const a = quarter(6, 1000);
  const b = quarter(6, 1000, Math.PI / 2);
  const pointsMm = [{ x: 1000, y: 21, z: -10 }, ...a.pointsMm, ...b.pointsMm.slice(1), { x: -1000, y: 21, z: -30 }];
  const arcs = [{ start: 1, end: 7, sweepRad: Math.PI / 2 }, { start: 7, end: 13, sweepRad: Math.PI / 2 }];
  const samples = sampleSweptDiskCenterline({ radiusMm: 8, pointsMm, arcs });
  expect(samples).toHaveLength(63);
  expect(samples.filter((_, i) => i === 0 || i === 62 || (i - 1) % 5 === 0)).toEqual(pointsMm);
  expect(sweptDiskPathLengthMm({ radiusMm: 8, pointsMm, arcs })).toBeCloseTo(1000 * Math.PI + 40, 8);
});

it("discards stale, overlapping or malformed arc claims after an edit or projection", () => {
  const path = quarter(6, 1000);
  const arc = path.arcs![0]!;
  for (const arcs of [[arc, arc], [{ ...arc, end: 7 }], [{ ...arc, start: -1 }], [{ ...arc, sweepRad: NaN }], [{ ...arc, sweepRad: Math.PI }]]) {
    expect(sweptDiskArcs({ ...path, arcs })).toHaveLength(0);
  }
  const pointsMm = path.pointsMm.map(p => ({ ...p, z: 0 }));
  expect(sweptDiskArcs({ ...path, pointsMm })).toHaveLength(0);
  expect(sweptDiskPathLengthMm({ ...path, pointsMm })).toBeCloseTo(1000, 8);
});

it.each([2, 8, 40])("limits display chord error for a %i mm tube radius", radiusMm => {
  const path = { ...quarter(6, 1000), radiusMm };
  const samples = sampleSweptDiskCenterline(path);
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1]!;
    const b = samples[i]!;
    const radial = Math.hypot(a.x + b.x, a.z + b.z) / 2;
    expect(1000 - radial).toBeLessThanOrEqual(Math.min(0.5, radiusMm * 0.05));
  }
  expect(sampleSweptDiskCenterline({ ...path, arcs: undefined })).toEqual(path.pointsMm);
  expect(sampleSweptDiskCenterline({ ...path, arcs: [path.arcs![0]!, path.arcs![0]!] })).toEqual(path.pointsMm);
});

it.each([0.00005, 0.0001])("retains the endpoint and bounds of a %f degree open arc", degrees => {
  const sweepRad = degrees * Math.PI / 180;
  const pointsMm = Array.from({ length: 4 }, (_, i) => ({
    x: 1000 * Math.cos(i * sweepRad / 3), y: 1000 * Math.sin(i * sweepRad / 3), z: 0,
  }));
  const path = { radiusMm: 8, pointsMm, arcs: [{ start: 0, end: 3, sweepRad }] };
  expect(sampleSweptDiskCenterline(path)).toEqual(pointsMm);
  // The sweep is monotone in y. Polygonal cleanup drops either all but the first point or the last one.
  const bounds = sweptDiskBoundsMm([path]);
  expect(bounds?.max.y).toBeCloseTo(8 + 1000 * Math.sin(sweepRad), 9);
  expect(bounds?.min.y).toBeCloseTo(-8, 9);
});

it("caps refinement per interval and per mesh even for many huge arcs", () => {
  const path = quarter(6, 1e7);
  expect(sampleSweptDiskCenterline(path)).toHaveLength(6 * 64 + 1);
  const paths = Array.from({ length: 40 }, () => path);
  const mesh = tessellateSweptDisk(paths, { radialSegments: 4 });
  const rings = (mesh.positionsMm.length / 3 - 2 * paths.length) / 4;
  const source = path.pointsMm.length * paths.length;
  expect(rings).toBeGreaterThan(source);
  expect(rings).toBeLessThanOrEqual(source + 8192);
});

it("rejects arc metadata with coincident guide points, a subnormal angle or a broken lead", () => {
  const q = quarter(3, 500);
  expect(sweptDiskArcs({ ...q, pointsMm: [q.pointsMm[0]!, ...q.pointsMm.slice(0, 3)] })).toEqual([]);
  expect(sweptDiskArcs({ ...q, arcs: [{ ...q.arcs![0]!, sweepRad: Number.MIN_VALUE }] })).toEqual([]);
  const gap = { ...q, pointsMm: [...q.pointsMm, { x: 0, y: 0, z: NaN }] };
  expect(sweptDiskArcs(gap)).toEqual([]);
  expect(sweptDiskBoundsMm([q, gap])).toBeNull();
  expect(tessellateSweptDisk([q, gap]).boundsMm).toBeNull();
});
