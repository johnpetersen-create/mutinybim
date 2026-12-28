/**
 * @jest-environment node
 *
 * Tests for the trade-neutral 3D swept-disk geometry engine and translucent solid look:
 * analytical arc lengths, watertight manifoldness, signed volume accuracy, Bishop frame
 * stability on 3D non-planar paths, rigid-body invariance, and 250-case fuzzing including
 * oversized fillets and degenerate inputs.
 */
import {
  sampleSweptDiskCenterline,
  SOLID_LOOKS,
  sweptDiskBoundsMm,
  sweptDiskPathLengthMm,
  tessellateSweptDisk,
  type SweptDiskPath,
  CLASS_SOLIDS_POINT,
  ELEMENT_KIND_POINT,
  CLASS_POINT,
  DEFAULT_SETTINGS,
  asElementId,
  type BimElement,
  type ModelState,
  type Revision,
} from "../index";
import { kindRowFaceProblems } from "../registry/kind-row-faces";
import { elementSolid, solidOfShape, planPointsOf } from "../drawing/solids";
import { exportGlb } from "../export/mesh-targets";
import { contribute, definePack, PACK_CONTRACT_VERSION, PackSet, bindModelPacks, unbindModelPacks, withPackSet } from "../packs";

function signedMeshVolume(positions: Float64Array, indices: Uint32Array): number {
  let vol6 = 0;
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const i0 = (indices[i] ?? 0) * 3;
    const i1 = (indices[i + 1] ?? 0) * 3;
    const i2 = (indices[i + 2] ?? 0) * 3;
    const x0 = positions[i0] ?? 0;
    const y0 = positions[i0 + 1] ?? 0;
    const z0 = positions[i0 + 2] ?? 0;
    const x1 = positions[i1] ?? 0;
    const y1 = positions[i1 + 1] ?? 0;
    const z1 = positions[i1 + 2] ?? 0;
    const x2 = positions[i2] ?? 0;
    const y2 = positions[i2 + 1] ?? 0;
    const z2 = positions[i2 + 2] ?? 0;
    vol6 += x0 * (y1 * z2 - z1 * y2) - y0 * (x1 * z2 - z1 * x2) + z0 * (x1 * y2 - y1 * x2);
  }
  return vol6 / 6;
}

function assertWatertightManifold(positions: Float64Array, indices: Uint32Array): void {
  const vertexCount = positions.length / 3;
  expect(vertexCount).toBeGreaterThanOrEqual(6);
  expect(indices.length % 3).toBe(0);
  // Check every entry without constructing millions of Jest matchers in the fuzz cases.
  expect(positions.every(Number.isFinite)).toBe(true);
  expect(indices.every((index) => index >= 0 && index < vertexCount)).toBe(true);
  const directed = new Map<string, number>();
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = indices[i]!;
    const b = indices[i + 1]!;
    const c = indices[i + 2]!;
    if (a === b || b === c || c === a) throw new Error(`Repeated vertex in triangle ${i / 3}: ${a}, ${b}, ${c}`);
    for (const [u, v] of [
      [a, b],
      [b, c],
      [c, a],
    ] as const) {
      const key = `${u}:${v}`;
      directed.set(key, (directed.get(key) ?? 0) + 1);
    }
  }
  for (const [key, count] of directed) {
    const [u, v] = key.split(":");
    if (count !== 1 || directed.get(`${v}:${u}`) !== 1) throw new Error(`Unpaired or repeated mesh edge ${key}`);
  }
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("swept-disk kernel primitive", () => {
  it("computes exact analytical lengths for straight, 90-degree L-bend, and U-bend paths", () => {
    const straight: SweptDiskPath = {
      pointsMm: [
        { x: 0, y: 0, z: 0 },
        { x: 1000, y: 0, z: 0 },
      ],
      radiusMm: 8,
    };
    expect(sweptDiskPathLengthMm(straight)).toBeCloseTo(1000, 6);

    const r = 40;
    const lBend: SweptDiskPath = {
      pointsMm: [
        { x: 0, y: 0, z: 0 },
        { x: 500, y: 0, z: 0 },
        { x: 500, y: 300, z: 0 },
      ],
      radiusMm: 8,
      filletRadiusMm: r,
    };
    // Exact: (500 - 40) + (300 - 40) + (pi/2)*40 = 720 + 20*pi
    expect(sweptDiskPathLengthMm(lBend)).toBeCloseTo(720 + (Math.PI / 2) * r, 4);

    const uBend: SweptDiskPath = {
      pointsMm: [
        { x: 0, y: 0, z: 0 },
        { x: 0, y: 400, z: 0 },
        { x: 300, y: 400, z: 0 },
        { x: 300, y: 0, z: 0 },
      ],
      radiusMm: 8,
      filletRadiusMm: 40,
    };
    expect(sweptDiskPathLengthMm(uBend)).toBeCloseTo(1100 - 4 * 40 + Math.PI * 40, 4);
  });

  it("produces watertight outward-oriented manifold mesh with accurate signed volume", () => {
    const path: SweptDiskPath = {
      pointsMm: [
        { x: 0, y: 0, z: 0 },
        { x: 800, y: 0, z: 0 },
        { x: 800, y: 400, z: 0 },
        { x: 800, y: 400, z: 500 },
      ],
      radiusMm: 10,
      filletRadiusMm: 40,
    };
    const mesh = tessellateSweptDisk([path], { radialSegments: 24, arcSegmentsPerQuarter: 8 });
    assertWatertightManifold(mesh.positionsMm, mesh.indices);

    const exactVol = Math.PI * 10 * 10 * sweptDiskPathLengthMm(path);
    const meshVol = signedMeshVolume(mesh.positionsMm, mesh.indices);
    expect(meshVol).toBeGreaterThan(0);
    // 24-gon polygon area factor is sin(2pi/24)/(2pi/24) = 0.9886 -> within 2% of exact circle.
    expect(Math.abs(meshVol - exactVol) / exactVol).toBeLessThan(0.025);
    expect(mesh.boundsMm).not.toBeNull();
    expect(sweptDiskBoundsMm([path])).not.toBeNull();
  });

  it("sweeps a bore through both ends without filling it, alongside a solid path", () => {
    const pointsMm = [{ x: 0, y: 0, z: 0 }, { x: 1000, y: 0, z: 0 }];
    const tube = { pointsMm, radiusMm: 8, innerRadiusMm: 4 };
    const solid = { pointsMm: pointsMm.map((p) => ({ ...p, y: 30 })), radiusMm: 2 };
    const radialSegments = 24;
    const areaFactor = radialSegments * Math.sin(2 * Math.PI / radialSegments) / 2;
    const mesh = tessellateSweptDisk([tube, solid], { radialSegments });
    assertWatertightManifold(mesh.positionsMm, mesh.indices);
    const volume = signedMeshVolume(mesh.positionsMm, mesh.indices);
    expect(volume).toBeCloseTo(1000 * areaFactor * (8 ** 2 - 4 ** 2 + 2 ** 2), 6);
    const hollow = tessellateSweptDisk([tube], { radialSegments });
    for (let i = 0; i < hollow.positionsMm.length; i += 3) {
      const radius = Math.hypot(hollow.positionsMm[i + 1]!, hollow.positionsMm[i + 2]!);
      expect(Math.min(Math.abs(radius - 8), Math.abs(radius - 4))).toBeLessThan(1e-8);
    }
  });

  it("closes both skins of a bent hollow loop without a seam cap", () => {
    const loop = {
      pointsMm: [{ x: 0, y: 0, z: 0 }, { x: 500, y: 0, z: 0 }, { x: 500, y: 500, z: 0 }, { x: 0, y: 500, z: 0 }],
      radiusMm: 8, filletRadiusMm: 100, closed: true,
    };
    const solid = tessellateSweptDisk([loop]);
    const hollow = tessellateSweptDisk([{ ...loop, innerRadiusMm: 4 }]);
    assertWatertightManifold(hollow.positionsMm, hollow.indices);
    expect(hollow.indices.length).toBe(solid.indices.length * 2);
    expect(signedMeshVolume(hollow.positionsMm, hollow.indices)).toBeCloseTo(signedMeshVolume(solid.positionsMm, solid.indices) * 0.75, 5);
    expect(hollow.boundsMm).toEqual(solid.boundsMm);
  });

  it.each([0, -1, 8, 9, NaN, Infinity])("withholds a set with an invalid inner radius (%s)", (innerRadiusMm) => {
    const solid = { pointsMm: [{ x: 0, y: 0, z: 0 }, { x: 1000, y: 0, z: 0 }], radiusMm: 8 };
    const broken = { ...solid, innerRadiusMm };
    for (const paths of [[solid, broken], [broken, solid]]) {
      expect(sweptDiskBoundsMm(paths)).toBeNull();
      const mesh = tessellateSweptDisk(paths);
      expect(mesh.positionsMm).toHaveLength(0);
      expect(mesh.indices).toHaveLength(0);
      expect(mesh.boundsMm).toBeNull();
    }
  });

  it("bounds a fillet between samples at any tessellation density", () => {
    const path: SweptDiskPath = {
      pointsMm: [{ x: -1000, y: -1000, z: 0 }, { x: 0, y: 0, z: 0 }, { x: 1000, y: -1000, z: 0 }],
      radiusMm: 10,
      filletRadiusMm: 500,
    };
    // The 45° sides put the bend centre 500√2 below the vertex. Only the arc midpoint reaches the crest.
    const bounds = sweptDiskBoundsMm([path])!;
    expect(bounds.max.y).toBeCloseTo(510 - 500 * Math.SQRT2, 8);
    for (const arcSegmentsPerQuarter of [3, 4, 16]) {
      const mesh = tessellateSweptDisk([path], { radialSegments: 8, arcSegmentsPerQuarter });
      expect(mesh.boundsMm!.max.y).toBeLessThanOrEqual(bounds.max.y + 1e-8);
    }
    const inverted = path.pointsMm.map(({ x, y }) => ({ x, y: 0, z: -y }));
    expect(sweptDiskBoundsMm([{ ...path, pointsMm: inverted }])!.min.z).toBeCloseTo(500 * Math.SQRT2 - 510, 8);
  });

  it("safely clamps oversized fillet radii and handles collinear / duplicate vertices without NaN", () => {
    const oversized: SweptDiskPath = {
      pointsMm: [
        { x: 0, y: 0, z: 0 },
        { x: 50, y: 0, z: 0 },
        { x: 100, y: 0, z: 0 }, // collinear interior point
        { x: 100, y: 0, z: 0 }, // duplicate vertex
        { x: 100, y: 80, z: 0 },
        { x: 200, y: 80, z: 0 },
      ],
      radiusMm: 8,
      filletRadiusMm: 5000, // far larger than any segment!
    };
    const pts = sampleSweptDiskCenterline(oversized, 4);
    expect(pts.length).toBeGreaterThan(4);
    for (const p of pts) {
      expect(Number.isFinite(p.x)).toBe(true);
      expect(Number.isFinite(p.y)).toBe(true);
      expect(Number.isFinite(p.z)).toBe(true);
    }
    const mesh = tessellateSweptDisk([oversized], { radialSegments: 8 });
    assertWatertightManifold(mesh.positionsMm, mesh.indices);
    expect(signedMeshVolume(mesh.positionsMm, mesh.indices)).toBeGreaterThan(0);
  });

  it("preserves length and volume under arbitrary 3D rigid-body translation and rotation", () => {
    const base: SweptDiskPath = {
      pointsMm: [
        { x: 0, y: 0, z: 0 },
        { x: 600, y: 0, z: 0 },
        { x: 600, y: 350, z: 200 },
        { x: 200, y: 350, z: 500 },
      ],
      radiusMm: 8,
      filletRadiusMm: 32,
    };
    const angle = 1.17;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const moved: SweptDiskPath = {
      ...base,
      pointsMm: base.pointsMm.map((p) => ({
        x: p.x * cos - p.y * sin + 14250,
        y: p.x * sin + p.y * cos - 8310,
        z: p.z + 2450,
      })),
    };
    expect(sweptDiskPathLengthMm(moved)).toBeCloseTo(sweptDiskPathLengthMm(base), 4);
    const m1 = tessellateSweptDisk([base], { radialSegments: 12 });
    const m2 = tessellateSweptDisk([moved], { radialSegments: 12 });
    const v1 = signedMeshVolume(m1.positionsMm, m1.indices);
    const v2 = signedMeshVolume(m2.positionsMm, m2.indices);
    expect(Math.abs(v1 - v2) / v1).toBeLessThan(1e-4);
  });

  it("fuzzes 250 randomized 3D paths (including closed loops and extreme fillets) with zero NaN and watertight meshes", () => {
    const rand = mulberry32(20261210);
    for (let trial = 0; trial < 250; trial++) {
      const count = 2 + Math.floor(rand() * 7);
      const pts = [{ x: (rand() - 0.5) * 1000, y: (rand() - 0.5) * 1000, z: (rand() - 0.5) * 1000 }];
      for (let i = 1; i < count; i++) {
        const prev = pts[i - 1]!;
        const step = 40 + rand() * 500;
        const theta = rand() * Math.PI * 2;
        const phi = (rand() - 0.5) * Math.PI;
        pts.push({
          x: prev.x + Math.cos(theta) * Math.cos(phi) * step,
          y: prev.y + Math.sin(theta) * Math.cos(phi) * step,
          z: prev.z + Math.sin(phi) * step,
        });
      }
      const radiusMm = 4 + rand() * 20;
      const filletRadiusMm = rand() < 0.2 ? 0 : rand() < 0.7 ? radiusMm * (2 + rand() * 4) : 10000;
      const closed = count >= 4 && rand() < 0.25;
      const path: SweptDiskPath = { pointsMm: pts, radiusMm, filletRadiusMm, closed };
      const mesh = tessellateSweptDisk([path], { radialSegments: 8, arcSegmentsPerQuarter: 3 });
      if (mesh.indices.length > 0) {
        assertWatertightManifold(mesh.positionsMm, mesh.indices);
      }
      expect(Number.isFinite(sweptDiskPathLengthMm(path))).toBe(true);
    }
  });

  it("exposes translucent in SOLID_LOOKS", () => {
    expect(SOLID_LOOKS).toContain("translucent");
  });

  it("planPointsOf uses kindRow.shape.points and exportGlb emits BLEND alpha for translucent class solids", () => {
    const pack = definePack(
      { id: "tst", name: "Test Pack", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` },
      [
        contribute(CLASS_POINT, [{ id: "tst.envelope", label: "Envelope", discipline: "structure", ifc: { entity: "IfcBuildingElementProxy" }, recognize: { elementKinds: ["tst.envelope"] }, drawsUnder: "structure" }]),
        contribute(ELEMENT_KIND_POINT, [
          {
            kind: "tst.envelope",
            label: "Envelope",
            classId: "tst.envelope",
            shape: { fields: [{ name: "box", form: "text" }], points: (el) => el.version === 1 ? [{ x: 100, y: 200 }, { x: 900, y: 800 }] : [] },
            anchor: () => ({ x: 500, y: 500 }),
          },
        ]),
        contribute(CLASS_SOLIDS_POINT, [
          {
            classId: "tst.envelope",
            label: "Translucent test envelope",
            solids: () => [
              {
                look: "translucent",
                shape: {
                  form: "prism",
                  outline: [{ x: 100, y: 200 }, { x: 900, y: 200 }, { x: 900, y: 800 }, { x: 100, y: 800 }],
                  z0: 0,
                  z1: 500,
                  category: "structure",
                  role: "architecture",
                },
              },
            ],
          },
        ]),
      ],
    );
    const set = PackSet.create([pack]);
    const el = { id: asElementId("env-1"), kind: "tst.envelope", version: 1, authoredRev: {}, classId: "tst.envelope", box: "ok" } as unknown as BimElement;
    const pts = withPackSet(set, () => planPointsOf(el));
    expect(pts).toEqual([{ x: 100, y: 200 }, { x: 900, y: 800 }]);
    expect(withPackSet(set, () => planPointsOf({ ...el, version: 2 }))).toEqual([{ x: 500, y: 500 }]);
    expect(planPointsOf(el)).toEqual([]);
    expect(withPackSet(set, () => elementSolid({ elements: { [el.id]: el } } as ModelState, el, 0)?.pieces)).toHaveLength(1);

    const model: ModelState = { modelId: "glb-translucent-test", revision: 0 as Revision, elements: { [el.id]: el }, connections: [], settings: DEFAULT_SETTINGS };
    bindModelPacks(model.modelId, set);
    try {
      const glb = exportGlb(model, { kind: "model" });
      expect(glb.scene.materials.some((m) => m.alphaMode === "BLEND" && m.baseColorFactor[3] < 0.8 && m.doubleSided)).toBe(true);
    } finally {
      unbindModelPacks(model.modelId);
    }
  });
});

it("lets unequal adjacent turns share their straight piece in either direction", () => {
  const points = [
    { x: 0, y: 0, z: 0 },
    { x: 1000, y: 0, z: 0 },
    { x: 1000, y: 120, z: 0 },
    { x: 1500, y: 120 + 500 * Math.sqrt(3), z: 0 },
  ];
  // A 90° turn trims 80 mm, a 30° turn trims 21.44 mm. Both fit the same 120 mm piece.
  const length = 2120 + 80 * (Math.PI * 2 / 3 - 2 * (1 + Math.tan(Math.PI / 12)));
  for (const pointsMm of [points, [...points].reverse()]) {
    const path = { pointsMm, radiusMm: 8, filletRadiusMm: 80 };
    expect(sweptDiskPathLengthMm(path)).toBeCloseTo(length, 8);
    expect(sampleSweptDiskCenterline(path)).toContainEqual({ x: expect.closeTo(920, 8), y: expect.closeTo(0, 8), z: expect.closeTo(0, 8) });
    const mesh = tessellateSweptDisk([path]);
    assertWatertightManifold(mesh.positionsMm, mesh.indices);
  }
});

it("keeps the cap perpendicular to the straight direction when a bend reaches the endpoint", () => {
  const points = [{ x: 0, y: 0, z: 0 }, { x: 200, y: 0, z: 0 }, { x: 200, y: 100, z: 0 }];
  for (const pointsMm of [points, [...points].reverse()]) {
    const mesh = tessellateSweptDisk([{ pointsMm, radiusMm: 8, filletRadiusMm: 100 }]);
    expect(mesh.boundsMm!.max.y).toBeCloseTo(100, 8);
  }
});

describe("swept disk section boundaries", () => {
  it.each([4, 5, 8, 10, 16, 31, 32])("conserves the signed volume of a %i-sided section at survey coordinates", radialSegments => {
    const factor = radialSegments / 2 * Math.sin(2 * Math.PI / radialSegments);
    for (const innerRadiusMm of [undefined, 0.5, 4, 7.99]) {
      for (const x of [0, 2e6, 4e8]) {
        for (const [dx, dy, dz] of [[0, 0, 2000], [600, 800, 0], [360, 480, 800], [0, -100, 0]] as const) {
          const a = { x, y: -x, z: x / 100 };
          const b = { x: x + dx, y: a.y + dy, z: a.z + dz };
          const volume = factor * (8 ** 2 - (innerRadiusMm ?? 0) ** 2) * Math.hypot(dx, dy, dz);
          for (const pointsMm of [[a, b], [b, a]]) {
            const mesh = tessellateSweptDisk([{ pointsMm, radiusMm: 8, innerRadiusMm }], { radialSegments });
            assertWatertightManifold(mesh.positionsMm, mesh.indices);
            // Shift the tetrahedron origin back near the tube to avoid cancellation.
            const local = mesh.positionsMm.map((v, i) => v - [a.x, a.y, a.z][i % 3]!);
            expect(Math.abs(signedMeshVolume(local, mesh.indices) / volume - 1)).toBeLessThan(1e-5);
          }
        }
      }
    }
  });

  it.each([-1, 0, 8, 9, Infinity, NaN])("rejects a mixed set with bore %s in either order", innerRadiusMm => {
    const valid = { radiusMm: 8, pointsMm: [{ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1000 }] };
    const bad = { ...valid, innerRadiusMm };
    for (const paths of [[valid, bad], [bad, valid]]) {
      expect(sweptDiskBoundsMm(paths)).toBeNull();
      expect(tessellateSweptDisk(paths).indices).toHaveLength(0);
    }
  });
});

it("draws every disk in a multi-part class and remaps faces without joining the bars", () => {
  const shape = (y: number) => ({ form: "swept_disk", category: "structure", role: "architecture",
    paths: [{ radiusMm: 8, pointsMm: [0, 2500].map(x => ({ x, y, z: 100 })) }] } as const);
  const run = { form: "run", category: "structure", role: "equipment", a: { x: 0, y: 0, z: 0 }, b: { x: 200, y: 0, z: 0 },
    size: { shape: "round", diameter: 10 }, sizeMm: 10 } as const;
  expect(solidOfShape("run", run)?.pieces).toHaveLength(1);
  const bar = solidOfShape("a", shape(0))!;
  expect(bar.sizeMm).toBe(16);
  expect(bar.centerline).toHaveLength(1);
  expect(solidOfShape("b", { ...shape(0), paths: [] })).toBeNull();
  const pack = definePack({ id: "bars", name: "Bars", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [
    contribute(CLASS_SOLIDS_POINT, [{ classId: "bars.pair", label: "Pair", solids: el => el.version === 2 ? [{ shape: shape(0) }] :
      el.version === 3 ? [{ shape: { ...shape(0), paths: [] } }] : el.version === 4 ? [{ shape: run }] : [{ shape: shape(0) }, { shape: shape(200) }] }]),
  ]);
  const el = { id: asElementId("pair"), kind: "component", classId: "bars.pair" } as unknown as BimElement;
  const model: ModelState = { modelId: "bars", revision: 0 as Revision, elements: { pair: el }, connections: [], settings: DEFAULT_SETTINGS };
  const both = withPackSet(PackSet.create([pack]), () => elementSolid(model, el, 0)!.mesh!);
  expect(both.positions.length).toBe(2 * bar.mesh!.positions.length);
  expect(both.indices.length).toBe(2 * bar.mesh!.indices.length);
  expect(Math.min(...both.indices.slice(bar.mesh!.indices.length))).toBe(bar.mesh!.positions.length / 3);
  assertWatertightManifold(both.positions, both.indices);
  withPackSet(PackSet.create([pack]), () => {
    expect(elementSolid(model, { ...el, version: 2 }, 0)?.mesh?.indices).toEqual(bar.mesh!.indices);
    expect(elementSolid(model, { ...el, version: 3 }, 0)).toBeNull();
    const round = { ...el, version: 4, category: "footing" } as BimElement;
    const glb = exportGlb({ ...model, elements: { pair: round } }, { kind: "model" });
    expect(glb.scene.triangleCount).toBeGreaterThan(0);
  });
});

describe("swept-disk path integrity", () => {
  const a = { x: 0, y: 0, z: 0 }, b = { x: 500, y: 0, z: 0 }, c = { ...b, y: 500 };
  const path = { radiusMm: 8, pointsMm: [a, b, c] };
  it("never bridges a missing station or silently drops a failed member of the set", () => {
    for (const bad of [
      { ...path, pointsMm: [a, { ...b, x: NaN }, c] },
      { ...path, pointsMm: [a, { ...b, y: Infinity }, b] },
      { ...path, pointsMm: [a, a] },
      { ...path, pointsMm: [a, b, { ...b, x: 900 }], closed: true },
      { ...path, pointsMm: [{ ...a, x: -Number.MAX_VALUE }, { ...a, x: Number.MAX_VALUE }] },
      { ...path, pointsMm: [{ ...a, x: -Number.MAX_VALUE }, a, { ...a, x: Number.MAX_VALUE }], closed: true },
      { ...path, pointsMm: [a, b], closed: true },
      { ...path, pointsMm: [] },
    ]) {
      expect(sweptDiskPathLengthMm(bad)).toBe(0);
      expect(sampleSweptDiskCenterline(bad).length).toBeLessThan(2);
      for (const paths of [[bad, path], [path, bad]]) {
        expect(sweptDiskBoundsMm(paths)).toBeNull();
        expect(tessellateSweptDisk(paths)).toMatchObject({ boundsMm: null, indices: new Uint32Array(0) });
      }
    }
    expect(sweptDiskBoundsMm([])).toBeNull();
    expect(tessellateSweptDisk([{ ...path, radiusMm: 1e-8 }]).indices.length).toBeGreaterThan(0);
  });

  it("keeps a repeated seam single and treats exact reversals as polygonal corners", () => {
    for (const closed of [true, false]) {
      const pointsMm = [a, b, a, c, ...(closed ? [a] : [])];
      const disk = { ...path, pointsMm, closed, filletRadiusMm: 0.0001 };
      expect(sweptDiskPathLengthMm(disk)).toBeCloseTo(1000 + (closed ? 2 : 1) * Math.hypot(500, 500), 8);
      const mesh = tessellateSweptDisk([disk]);
      expect(mesh.positionsMm.every(Number.isFinite)).toBe(true);
      expect(mesh.indices.length).toBeGreaterThan(0);
    }
    const sliver = { ...path, pointsMm: [a, b, { ...b, x: 1000, y: 0.05 }], filletRadiusMm: 10 };
    expect(sampleSweptDiskCenterline(sliver)).toEqual(sliver.pointsMm);
  });

  it("keeps tiny real turns and bend length stable at large project offsets", () => {
    const translate = (n: number) => ({ ...path, filletRadiusMm: 40, pointsMm: path.pointsMm.map(p => ({ ...p, x: p.x + n, y: p.y - n })) });
    const far = translate(1e12);
    expect(sweptDiskPathLengthMm(far)).toBeCloseTo(920 + 20 * Math.PI, 7);
    expect(sampleSweptDiskCenterline(far)).toHaveLength(sampleSweptDiskCenterline(translate(0)).length);
  });
});


it("validates display, travel and IFC callbacks together on a kind", () => {
  expect(kindRowFaceProblems("bars.set", { ifcAttributes: {}, ifcPredefinedType: "MAIN", displaySupplement: [], moveObstacle: "reference" })).toEqual([
    "element kind bars.set: displaySupplement must be a function",
    "element kind bars.set: moveObstacle must be a function",
    "element kind bars.set: ifcPredefinedType must be a function",
    "element kind bars.set: ifcAttributes must be a function",
  ]);
});

test("a missing station cannot become a chord, a partial mesh or an arc", () => {
  const pointsMm = new Array<{ x: number; y: number; z: number }>(4);
  pointsMm[0] = { x: 0, y: 0, z: 0 };
  pointsMm[2] = { x: 200, y: 20, z: 0 };
  pointsMm[3] = { x: 300, y: 30, z: 0 };
  const path = { radiusMm: 6, pointsMm, arcs: [{ start: 0, end: 3, sweepRad: Math.PI / 2 }] };
  expect(sampleSweptDiskCenterline(path)).toEqual([]);
  expect(sweptDiskPathLengthMm(path)).toBe(0);
  expect(sweptDiskBoundsMm([path])).toBeNull();
  expect(tessellateSweptDisk([path]).indices).toHaveLength(0);
});
