import { DEFAULT_PARTITION } from "@permitzip/bim-kernel";

import {
  concreteStructureRecord, buildConcreteStructureMesh, computeConcreteVolumeSummary, concretePointCover, concreteStructurePlanOutline,
  penetrationClearanceMm, penetrationVolumeM3, regionSignedDepthMm, regionTopZAt, signedMeshVolumeM3,
  type ConcreteRegion, type ConcreteStructureSpec, type RcPenetrationSpec,
} from "../src";

const block: ConcreteRegion = {
  id: "base", name: "Base", role: "apron_slab", minXMm: 0, maxXMm: 2000, minYMm: 0, maxYMm: 2000, baseZMm: 0, topZMm: 500,
};
const web = { ...block, id: "wall", role: "back_wall", maxXMm: 1000, baseZMm: 500, topZMm: 3500 } as const;
const host: ConcreteStructureSpec = { id: "H", levelId: "L", name: "Assembly", nominalCoverMm: 40, concreteGrade: "C32/40", regions: [block, web] };
const pen: RcPenetrationSpec = { id: "P", hostId: host.id, levelId: "L", name: "Duct", regionId: web.id,
  throughAxis: "y", shape: "rectangle", centerUMm: 500, centerZMm: 2000, widthMm: 400, heightMm: 500 };
const joint = { id: "J", hostId: host.id, levelId: "L", label: "CJ", baseSlabTopZMm: 500, elevationMm: 500 };

it("measures distance to exposed re-entrant edges on either side of the slab-wall junction", () => {
  for (const regions of [[block, web], [web, block]]) {
    for (const [x, z, distance] of [[970, 460, 50], [970, 540, 30], [1030, 460, 40]] as const) {
      // First point sees the corner, then two controls project onto the adjoining faces.
      expect(concretePointCover({ ...host, regions }, [], { x, y: 1000, z }).coverToSurfaceMm).toBeCloseTo(distance, 7);
    }
    const p = concretePointCover({ ...host, regions }, [], { x: 500, y: 1000, z: 490 });
    expect(p.coverToSurfaceMm).toBeCloseTo(490, 7);
  }
});

it("distinguishes a one millimetre air gap from a shared face", () => {
  const regions = [block, { ...web, baseZMm: 501 }];
  const point = { x: 500, y: 1000, z: 490 };
  expect(concretePointCover({ ...host, regions }, [], point).coverToSurfaceMm).toBeCloseTo(10, 7);
  expect(concretePointCover({ ...host, regions }, [], { ...point, z: 500.5 }).inside).toBe(false);
});

it("handles slope along Y, caps the ordinate outside the span and measures normal depth", () => {
  const r = { ...web, topSlope: { axis: "y" as const, startZMm: 2000, endZMm: 3500 } };
  expect(regionTopZAt(r, 500, -100)).toBe(2000);
  expect(regionTopZAt(r, 500, 3000)).toBe(3500);
  const at = { x: 500, y: 1000, z: 2625 };
  expect(regionSignedDepthMm(r, at)).toBeCloseTo(100, 8);
  expect(concretePointCover({ ...host, regions: [block, r] }, [], at).coverToSurfaceMm).toBeCloseTo(100, 8);
  for (const axis of ["x", "y"] as const) {
    const flat = { ...r, maxXMm: 0, maxYMm: 0, topSlope: { ...r.topSlope, axis } };
    expect(regionTopZAt(flat, 0, 0)).toBe(2000);
    expect(buildConcreteStructureMesh({ ...host, regions: [flat] }).boundsMm).toBeNull();
  }
});

it("retains both pour totals for a split on the common face, excluding dangling and foreign cuts", () => {
  const cuts = [pen, { ...pen, hostId: "other" }, { ...pen, regionId: "missing" }];
  expect(computeConcreteVolumeSummary(host, cuts, joint)).toMatchObject({
    grossVolumeM3: 8, voidVolumeM3: 0.4, lowerPourVolumeM3: 2, upperPourVolumeM3: 5.6, netVolumeM3: 7.6,
  });
  const undivided = computeConcreteVolumeSummary(host, cuts);
  expect(undivided).toMatchObject({ lowerPourVolumeM3: 7.6, upperPourVolumeM3: 0 });
  expect(signedMeshVolumeM3(buildConcreteStructureMesh(host, [pen]))).toBeCloseTo(7.6, 9);
  expect(concretePointCover(host, cuts, { x: 500, y: 1000, z: 2000 })).toMatchObject({ inside: false, clashingPenetrationId: "P" });
});

it("measures finite tunnel ends and rectangle corners, including a 3-4-5 offset from the rim", () => {
  expect(penetrationClearanceMm(pen, web, { x: 500, y: -25, z: 2000 })).toBe(25);
  expect(penetrationClearanceMm(pen, web, { x: 730, y: 2040, z: 2000 })).toBe(50);
  expect(penetrationClearanceMm(pen, web, { x: 730, y: 1000, z: 2290 })).toBe(50);
  expect(penetrationVolumeM3(pen, { ...web, maxYMm: 0 })).toBe(0);
});

it("does not turn a missing opening size or unusable region into a valid concrete body", () => {
  for (const shape of ["circle", "rectangle"] as const) {
    const cut = { ...pen, shape, widthMm: undefined, heightMm: undefined };
    expect(penetrationVolumeM3(cut, web)).toBe(0);
    expect(computeConcreteVolumeSummary(host, [cut], joint).voidVolumeM3).toBe(0);
    expect(penetrationClearanceMm(cut, web, { x: 500, y: 1000, z: 2000 })).toBe(0);
    expect(buildConcreteStructureMesh(host, [cut]).boundsMm).toBeNull();
  }
  expect(buildConcreteStructureMesh({ ...host, regions: [block, { ...web, topZMm: 500 }] }).boundsMm).toBeNull();
  const empty = { ...host, regions: [] };
  expect(concreteStructurePlanOutline(empty)).toBeNull();
  expect(signedMeshVolumeM3(buildConcreteStructureMesh(empty))).toBe(0);
});

it("rejects malformed mesh indices instead of substituting the origin in the volume calculation", () => {
  const body = buildConcreteStructureMesh(host);
  for (const indices of [new Uint32Array([0, 1, 200]), new Uint32Array([0, 1])]) {
    expect(() => signedMeshVolumeM3({ ...body, indices })).toThrow(RangeError);
  }
});

it("reports an out-of-bounds opening and uses local depth if a damaged neighbour has no finite exterior", () => {
  const misplaced = { ...pen, centerUMm: -100 };
  expect(concretePointCover(host, [misplaced], { x: -100, y: 500, z: 2000 })).toMatchObject({
    inside: false, clashingPenetrationId: "P", coverToSurfaceMm: -100,
  });
  const malformed = { ...web, minXMm: NaN };
  expect(concretePointCover({ ...host, regions: [block, malformed] }, [], { x: 100, y: 200, z: 300 })).toMatchObject({
    inside: true, coverToSurfaceMm: 100,
  });
});

it("creates a complete partition and retains signed orientation in shared mesh measurements", () => {
  expect(concreteStructureRecord(host, "Roof").partition).toEqual({ ...DEFAULT_PARTITION, level: "Roof", discipline: "structure" });
  const body = buildConcreteStructureMesh(host, [pen]);
  const mirrored = body.positionsMm.map((v, i) => i % 3 === 0 ? -v : v);
  expect(signedMeshVolumeM3({ ...body, positionsMm: mirrored })).toBeCloseTo(-7.6, 9);
  const invalid = { ...pen, heightMm: Infinity };
  expect(buildConcreteStructureMesh(host, [invalid]).boundsMm).toBeNull();
  expect(penetrationVolumeM3(invalid, web)).toBe(0);
});
