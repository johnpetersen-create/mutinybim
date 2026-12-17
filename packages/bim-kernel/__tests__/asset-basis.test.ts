import { compareAssetBases, generateAssetBasis, type AssetDesignBasis, type GeneratedAssetBasis } from "../src/coordination/asset-basis";

const source = `sha256:${"8".repeat(64)}`;
const specified = { state: "specified", basis: source } as const;
const provisional = { state: "provisional", why: "Awaiting equipment dimensions" } as const;
const axes = (x: number[], y: number[]) => ({
  x: x.map((at, i) => ({ id: `x${i}`, label: `X${i}`, at })),
  y: y.map((at, i) => ({ id: `y${i}`, label: `Y${i}`, at })),
});

function grow(): AssetDesignBasis {
  return {
    assetId: "growth-lab", revision: "input-a", name: "Research growing hall", unit: "m", grid: axes([0, 4, 8, 12], [0, 5, 10, 14]),
    datum: { mode: "registered", rotationDeg: 90, originMm: { x: 230000, y: 450000, z: 1000 }, toleranceMm: 0.1, sourceDigest: source,
      controls: [
        { id: "peg-a", local: { x: 0, y: 0, z: 0 }, sharedMm: { x: 230000, y: 450000, z: 1000 } },
        { id: "peg-b", local: { x: 12, y: 0, z: 0.2 }, sharedMm: { x: 230000, y: 462000, z: 1200 } },
        { id: "peg-c", local: { x: 0, y: 10, z: -0.5 }, sharedMm: { x: 220000, y: 450000, z: 500 } },
      ] },
    zones: [
      { id: "hall", label: "Growing hall", x0: "x0", x1: "x3", y0: "y0", y1: "y2", floor: 0, top: 4.4, reference: specified },
      { id: "utility", label: "Utility annex", x0: "x2", x1: "x3", y0: "y2", y1: "y3", floor: 0.1, top: 3.2, reference: provisional },
    ],
    members: [
      { id: "gutter-line", label: "Graded eaves", a: { x: "x0", y: "y2", height: 3 }, b: { x: "x3", y: "y2", height: 2.928 }, section: { width: 0.16, depth: 0.22 }, reference: specified },
      { id: "post", label: "End post", a: { x: "x1", y: "y2", height: 2.976 }, b: { x: "x1", y: "y2", height: -0.4 }, section: { width: 0.2, depth: 0.24 }, reference: specified },
      { id: "service-line", label: "Equipment line", a: { x: "x2", y: "y2", height: 2.8 }, b: { x: "x2", y: "y3", height: 2.8 }, section: { width: 0.2, depth: 0.24 }, reference: provisional },
      { id: "carrier", label: "Carrier axis", a: { x: "x0", y: "y0", height: 1.6 }, b: { x: "x3", y: "y0", height: 1.6 }, reference: specified },
    ],
    sections: [{ id: "first-cut", axis: "x", station: "x1" }],
  };
}

function depot(): AssetDesignBasis {
  return {
    assetId: "loading-depot", revision: "basis-one", name: "Transfer depot", unit: "ft", grid: axes([-8, 12, 42], [0, 24, 41, 52]), datum: { mode: "local" },
    zones: [
      { id: "depot", label: "Transfer depot", x0: "x1", x1: "x2", y0: "y0", y1: "y3", floor: 0, top: 18, reference: specified },
      { id: "annex", label: "West annex", x0: "x0", x1: "x1", y0: "y1", y1: "y2", floor: -0.5, top: 10, reference: specified },
    ],
    members: [
      { id: "loading-line", label: "Sloped loading line", a: { x: "x2", y: "y0", height: 11 }, b: { x: "x2", y: "y3", height: 11.13 }, section: { width: 0.5, depth: 0.75 }, reference: specified },
      { id: "brace", label: "Graded diagonal", a: { x: "x1", y: "y1", height: 6 }, b: { x: "x2", y: "y2", height: 10 }, section: { width: 0.375, depth: 0.5 }, reference: specified },
    ], sections: [{ id: "loading-cut", axis: "y", station: "y1" }],
  };
}

function assertClosedNormalSweep(member: GeneratedAssetBasis["members"][number], width: number, depth: number) {
  const { verticesMm, triangles, lengthMm } = member.geometry!;
  const distance = (a: number, b: number) => {
    const u = verticesMm[a]!, v = verticesMm[b]!;
    return Math.hypot(u.x - v.x, u.y - v.y, u.z - v.z);
  };
  expect(distance(0, 1)).toBeCloseTo(width, 5);
  expect(distance(1, 2)).toBeCloseTo(depth, 5);
  expect(distance(0, 4)).toBeCloseTo(lengthMm, 5);
  const edgeCount = new Map<string, number>();
  for (const [a, b, c] of triangles) for (const [i, j] of [[a, b], [b, c], [c, a]]) {
    const key = [i, j].sort().join("-");
    edgeCount.set(key, (edgeCount.get(key) ?? 0) + 1);
  }
  expect(edgeCount.size).toBe(18);
  expect([...edgeCount.values()].every((count) => count === 2)).toBe(true);
  for (const [start, end] of [[0, 3], [4, 7]] as const) {
    const face = verticesMm.slice(start, end + 1);
    const center = start === 0 ? member.a : member.b;
    for (const k of ["x", "y", "z"] as const) expect(face.reduce((sum, p) => sum + p[k], 0) / 4).toBeCloseTo(center[k], 5);
  }
}

describe("asset-neutral design basis", () => {
  it("allows contact on a common floor and rejects overlap regardless of zone order", () => {
    const basis = grow();
    const hall = basis.zones[0]!;
    const above = { ...hall, id: "above", label: "Upper hall", floor: hall.top, top: hall.top + 2 };
    expect(generateAssetBasis({ ...basis, zones: [above, ...basis.zones] }).zones).toHaveLength(3);
    expect(() => generateAssetBasis({ ...basis, zones: [{ ...above, floor: hall.top - 0.001 }, ...basis.zones] })).toThrow(/overlap/);
  });

  it("uses supplied eave slope, annex footprint, vertical extents and independent registered controls", () => {
    const r = generateAssetBasis(grow());
    expect(r.grids).toHaveLength(8);
    expect(r.planBounds).toEqual({ min: { x: 0, y: 0, z: 0 }, max: { x: 12000, y: 14000, z: 0 } });
    expect(r.bounds.min.z).toBe(-400);
    expect(r.bounds.max.z).toBe(4400);
    expect(r.zones[1]?.footprint).toEqual([
      { x: 8000, y: 10000, z: 100 }, { x: 12000, y: 10000, z: 100 }, { x: 12000, y: 14000, z: 100 }, { x: 8000, y: 14000, z: 100 },
    ]);
    expect(r.frame.controls.map((c) => c.actualSharedMm)).toEqual([
      { x: 230000, y: 450000, z: 1000 }, { x: 230000, y: 462000, z: 1200 }, { x: 220000, y: 450000, z: 500 },
    ]);
    expect(r.members[0]).toMatchObject({ runMm: 12000, riseMm: -72, slope: -0.006 });
    expect(r.sections[0]?.intersections).toContainEqual({ memberId: "growth-lab-member-gutter-line", points: [{ alongMm: 10000, elevationMm: 2976 }] });
    assertClosedNormalSweep(r.members[0]!, 160, 220);
    assertClosedNormalSweep(r.members[1]!, 200, 240);
  });

  it("uses the same operations on a non-uniform imperial depot and sloped diagonal", () => {
    const r = generateAssetBasis(depot());
    expect(r.frame.registered).toBe(false);
    expect(r.planBounds.min.x).toBe(-2438.4);
    expect(r.zones[1]?.max).toEqual({ x: 3657.6, y: 12496.8, z: 3048 });
    expect(r.members[0]).toMatchObject({ runMm: 15849.6, riseMm: 39.624, slope: 0.0025 });
    expect(r.sections[0]?.intersections).toContainEqual({ memberId: "loading-depot-member-loading-line", points: [{ alongMm: 12801.6, elevationMm: 3371.088 }] });
    assertClosedNormalSweep(r.members[1]!, 114.3, 152.4);
  });

  it("preserves algorithm-tagged source pins without accepting obsolete digests", () => {
    const basis = grow();
    if (basis.datum.mode !== "registered") throw new Error("Fixture required registered basis");
    const sourceDigest = `sha384:${"4".repeat(96)}`;
    basis.datum.sourceDigest = sourceDigest;
    basis.zones[0]!.reference = { state: "specified", basis: `sha512:${"5".repeat(128)}` };
    expect(generateAssetBasis(basis).frame).toMatchObject({ registered: true, sourceDigest });
    basis.datum.sourceDigest = `md5:${"4".repeat(32)}`;
    expect(() => generateAssetBasis(basis)).toThrow();
  });

  it("keeps missing and provisional members as reference axes instead of inventing physical geometry", () => {
    const r = generateAssetBasis(grow());
    expect(r.provisional.map((row) => row.id)).toEqual(["growth-lab-zone-utility", "growth-lab-member-service-line"]);
    expect(r.members[2]).toMatchObject({ body: "reference-line-only", geometry: null });
    expect(r.members[3]).toMatchObject({ body: "reference-line-only", geometry: null });
    expect(r.missingMemberSectionIds).toEqual(["growth-lab-member-carrier"]);
  });

  it("refuses an unaligned transform or unsupported assumptions before a result", () => {
    const basis = grow();
    if (basis.datum.mode !== "registered") throw new Error("Fixture required registered basis");
    basis.datum.controls[2]!.sharedMm.x += 2;
    expect(() => generateAssetBasis(basis)).toThrow("peg-c differs by 0.002 m");
    const collinear = grow();
    if (collinear.datum.mode !== "registered") throw new Error("Fixture required registered basis");
    collinear.datum.controls[2]!.local.y = 0;
    expect(() => generateAssetBasis(collinear)).toThrow("non-collinear");
    expect(() => generateAssetBasis({ ...grow(), estimatedWindLoad: 14 })).toThrow();
    expect(() => generateAssetBasis({ ...grow(), sections: [{ id: "lost", axis: "y", station: "y12" }] })).toThrow("Unrecognized y station y12");
  });

  it("reports only changed objects with stable identities, and does not allow mutation under the same revision", () => {
    const before = grow(), after = grow();
    after.zones[1]!.top += 0.5;
    expect(() => compareAssetBases(before, after)).toThrow("distinct revision ID");
    after.revision = "input-b";
    const compared = compareAssetBases(before, after);
    expect(compared).toMatchObject({ changed: ["growth-lab-zone-utility"], added: [], removed: [], frameChanged: false });
    expect(compared.unchanged).toContain("growth-lab-member-gutter-line");
    expect(compared.previous).not.toBe(compared.revised);
    expect(generateAssetBasis(grow()).sha256).toBe(compared.previous);
    expect(() => compareAssetBases(grow(), depot())).toThrow("same asset");
  });
});
