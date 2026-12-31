// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import {
  asElementId, HOST_VOID_POINT, measureFloorContactCoverage,
  type BimElement, type Slab, type Vec2, type Wall,
} from "../src";
import { contribute, definePack, PACK_CONTRACT_VERSION, PackSet, withPackSet } from "../src/packs";
import { element, twoLevels } from "./a13a-fixtures";

const rectangle = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [
  { x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 },
];

function storedBase(...stations: [number, number][]) {
  return stations.map(([atMm, baseMm]) => ({ atMm, baseMm, topMm: 2500 }));
}

function fixture({
  outline = rectangle(-500, -500, 6500, 1000),
  holes,
  face,
  offsetMm = 0,
  end = "base",
  wallStart = { x: 0, y: 0 },
  wallEnd = { x: 6000, y: 0 },
  thicknessMm = 200,
  bind = true,
}: {
  outline?: Vec2[];
  holes?: Vec2[][];
  face?: "top" | "underside";
  offsetMm?: number;
  end?: "base" | "top";
  wallStart?: Vec2;
  wallEnd?: Vec2;
  thicknessMm?: number;
  bind?: boolean;
} = {}) {
  const m = twoLevels();
  m.ok({ type: "update_level", levelId: "L1", elevationMm: 3500 });
  m.ok({
    type: "create_element", kind: "slab", elementId: "slab", levelId: "L2",
    placement: { kind: "area", outline, holes }, size: { thicknessMm: 200 },
  });
  m.ok({
    type: "create_element", kind: "wall", elementId: "wall", levelId: "L1",
    placement: { kind: "line", start: wallStart, end: wallEnd },
    size: { thicknessMm },
    ...(bind
      ? (end === "base"
        ? { baseSurface: { to: "floor", elementId: "slab", face, offsetMm } }
        : { topSurface: { to: "structure", elementId: "slab", face, offsetMm } })
      : {}),
  });
  const wall = element(m.head, "wall") as Wall;
  const slab = element(m.head, "slab") as Slab;
  return { m, wall, slab, elements: m.head.elements };
}

describe("Issue #416: measureFloorContactCoverage (required contact spans vs ordinary elevation binding)", () => {
  it("returns clear with coverageRatio 1 when the wall is fully supported across the required span", () => {
    const { elements, wall, slab } = fixture();
    const res = measureFloorContactCoverage(elements, wall, slab, { intent: "contact_required" });
    expect(res).toMatchObject({
      lineId: wall.id,
      surfaceId: slab.id,
      end: "base",
      face: "top",
      offsetMm: 0,
      intent: "contact_required",
      bindingKind: "named_elevation_binding",
      status: "clear",
      spanStartMm: 0,
      spanEndMm: 6000,
      requiredLengthMm: 6000,
      supportedLengthMm: 6000,
      unsupportedLengthMm: 0,
      coverageRatio: 1,
      unsupportedSpans: [],
      witnesses: [],
    });
  });

  it("reports exact beyond_edge interval, lengthMm, coverageRatio, and witness when a wall overhangs the slab edge", () => {
    const { elements, wall, slab } = fixture({ outline: rectangle(-500, -500, 4500, 1000) });
    const res = measureFloorContactCoverage(elements, wall, slab, { intent: "contact_required" });
    expect(res.status).toBe("gap");
    expect(res.requiredLengthMm).toBeCloseTo(6000, 6);
    expect(res.supportedLengthMm).toBeCloseTo(4500, 6);
    expect(res.unsupportedLengthMm).toBeCloseTo(1500, 6);
    expect(res.coverageRatio).toBeCloseTo(0.75, 6);
    expect(res.unsupportedSpans).toEqual([
      { startMm: 4500, endMm: 6000, lengthMm: 1500, kind: "beyond_edge", maxGapMm: 0 },
    ]);
    expect(res.witnesses).toHaveLength(1);
    expect(res.witnesses[0]).toMatchObject({
      kind: "beyond_edge",
      stationMm: 5250,
      point: { x: 5250, y: 0 },
      lineElevationMm: 4000,
      offAxis: false,
      spanStartMm: 4500,
      spanEndMm: 6000,
      spanLengthMm: 1500,
      gapMm: 1500,
    });
  });

  it("reports both beyond_edge intervals when a wall overhangs both ends of the slab", () => {
    const { elements, wall, slab } = fixture({ outline: rectangle(1000, -500, 4500, 1000) });
    const res = measureFloorContactCoverage(elements, wall, slab);
    expect(res.status).toBe("gap");
    expect(res.unsupportedSpans).toEqual([
      { startMm: 0, endMm: 1000, lengthMm: 1000, kind: "beyond_edge", maxGapMm: 0 },
      { startMm: 4500, endMm: 6000, lengthMm: 1500, kind: "beyond_edge", maxGapMm: 0 },
    ]);
    expect(res.supportedLengthMm).toBeCloseTo(3500, 6);
    expect(res.unsupportedLengthMm).toBeCloseTo(2500, 6);
    expect(res.coverageRatio).toBeCloseTo(3500 / 6000, 6);
  });

  it("reports exact over_opening interval when a wall crosses a slab opening", () => {
    const opening = rectangle(1500, -150, 3500, 150).reverse();
    const { elements, wall, slab } = fixture({ holes: [opening] });
    const res = measureFloorContactCoverage(elements, wall, slab);
    expect(res.status).toBe("gap");
    expect(res.requiredLengthMm).toBeCloseTo(6000, 6);
    expect(res.supportedLengthMm).toBeCloseTo(4000, 6);
    expect(res.unsupportedLengthMm).toBeCloseTo(2000, 6);
    expect(res.coverageRatio).toBeCloseTo(4000 / 6000, 6);
    expect(res.unsupportedSpans).toEqual([
      { startMm: 1500, endMm: 3500, lengthMm: 2000, kind: "over_opening", maxGapMm: 0 },
    ]);
    expect(res.witnesses[0]).toMatchObject({
      kind: "over_opening",
      stationMm: 2500,
      point: { x: 2500, y: 0 },
      spanLengthMm: 2000,
      gapMm: 2000,
    });
  });

  it("counts off-axis slab bearing when an opening leaves positive bearing width along the wall thickness", () => {
    // Wall thickness is 200 mm ([-100, +100]); opening stops at y = 50, leaving [50, 100] solid bearing.
    const partialOpening = rectangle(1500, -150, 3500, 50).reverse();
    const { elements, wall, slab } = fixture({ holes: [partialOpening] });
    const res = measureFloorContactCoverage(elements, wall, slab);
    expect(res.status).toBe("clear");
    expect(res.coverageRatio).toBe(1);
    expect(res.unsupportedSpans).toEqual([]);
  });

  it("reports exact vertical_gap interval with maxGapMm and signedDeltaMm when vertical clearance exceeds tolerance", () => {
    const { elements, wall, slab } = fixture();
    // Sloped base: L1=3500, slab top=4000 (offset 500 above L1).
    // Base rises linearly from 500 mm (delta=0) at s=0 to 560 mm (delta=-60) at s=6000.
    // With tolerance 12 mm, |delta| > 12 starts at s = 1200 mm and reaches maxGapMm = 60 mm at s = 6000 mm.
    const slopedWall: Wall = { ...wall, bodyProfile: storedBase([0, 500], [6000, 560]) };
    const res = measureFloorContactCoverage(elements, slopedWall, slab, { toleranceMm: 12 });
    expect(res.status).toBe("gap");
    expect(res.unsupportedSpans).toHaveLength(1);
    expect(res.unsupportedSpans[0]).toMatchObject({ kind: "vertical_gap" });
    expect(res.unsupportedSpans[0]!.startMm).toBeCloseTo(1200, 4);
    expect(res.unsupportedSpans[0]!.endMm).toBeCloseTo(6000, 4);
    expect(res.unsupportedSpans[0]!.lengthMm).toBeCloseTo(4800, 4);
    expect(res.unsupportedSpans[0]!.maxGapMm).toBeCloseTo(60, 4);
    expect(res.unsupportedSpans[0]!.signedDeltaMm).toBeCloseTo(-60, 4);
    expect(res.coverageRatio).toBeCloseTo(0.2, 6);
    expect(res.witnesses[0]).toMatchObject({
      kind: "vertical_gap",
      stationMm: 6000,
      point: { x: 6000, y: 0 },
      lineElevationMm: 4060,
      gapMm: 60,
      signedDeltaMm: -60,
    });
  });

  it("supports top-end contact against an overhead slab underside", () => {
    const { elements, wall, slab } = fixture({ end: "top", offsetMm: -20 });
    expect(measureFloorContactCoverage(elements, wall, slab, { end: "top" }).status).toBe("clear");
    // Drop stored top by 50 mm below intended 3780 -> vertical_gap with maxGapMm = 50, signedDeltaMm = +50
    const shortWall: Wall = { ...wall, height: wall.height - 50 };
    const gap = measureFloorContactCoverage(elements, shortWall, slab, { end: "top", toleranceMm: 10 });
    expect(gap.status).toBe("gap");
    expect(gap.face).toBe("underside");
    expect(gap.offsetMm).toBe(-20);
    expect(gap.unsupportedSpans[0]).toMatchObject({
      kind: "vertical_gap", startMm: 0, endMm: 6000, lengthMm: 6000, maxGapMm: 50, signedDeltaMm: 50,
    });
  });

  it("clears when a partial required span intentionally excludes an overhang or opening", () => {
    const opening = rectangle(4200, -150, 5200, 150).reverse();
    const { elements, wall, slab } = fixture({
      outline: rectangle(-500, -500, 5500, 1000),
      holes: [opening],
    });
    // Full span has both an over_opening [4200, 5200] and a beyond_edge [5500, 6000].
    const full = measureFloorContactCoverage(elements, wall, slab, { span: "full" });
    expect(full.status).toBe("gap");
    expect(full.unsupportedSpans.map(s => [s.kind, s.startMm, s.endMm])).toEqual([
      ["over_opening", 4200, 5200],
      ["beyond_edge", 5500, 6000],
    ]);

    // Required contact span [0, 4200] intentionally excludes the light-well and wing overhang -> clear!
    const partial = measureFloorContactCoverage(elements, wall, slab, {
      span: { startMm: 0, endMm: 4200 },
      intent: "contact_required",
    });
    expect(partial).toMatchObject({
      status: "clear",
      spanStartMm: 0,
      spanEndMm: 4200,
      requiredLengthMm: 4200,
      supportedLengthMm: 4200,
      unsupportedLengthMm: 0,
      coverageRatio: 1,
      unsupportedSpans: [],
      witnesses: [],
    });
  });

  it("never flags an ordinary elevation-bound wall as a failure when checked with intent elevation_only", () => {
    const { elements, wall, slab } = fixture({ outline: rectangle(-500, -500, 4500, 1000) });
    const res = measureFloorContactCoverage(elements, wall, slab, { intent: "elevation_only" });
    expect(res.status).toBe("not_required");
    expect(res.intent).toBe("elevation_only");
    expect(res.bindingKind).toBe("named_elevation_binding");
    expect(res.requiredLengthMm).toBeCloseTo(6000, 6);
    expect(res.supportedLengthMm).toBeCloseTo(4500, 6);
    expect(res.unsupportedLengthMm).toBeCloseTo(1500, 6);
    expect(res.coverageRatio).toBeCloseTo(0.75, 6);
    expect(res.unsupportedSpans).toEqual([
      { startMm: 4500, endMm: 6000, lengthMm: 1500, kind: "beyond_edge", maxGapMm: 0 },
    ]);
    expect(res.note).toBeDefined();
  });

  it("handles rotated walls accurately in local station coordinates", () => {
    // Wall along 3-4-5 diagonal from (0,0) to (3000,4000) -> length 5000 mm.
    // Slab x in [-500, 1800], y in [-500, 5000]. Wall crosses x=1800 at t=0.6 -> station 3000 mm.
    // With wall thickness 200 mm (half=100), wall strip edge at local y=-100 crosses x=1800 at:
    // x = s*(0.6) - (-100)*(0.8) = 0.6s + 80 = 1800 => s = 1720/0.6; wait:
    // local y = +100 has x = 0.6s - 80 = 1800 => s = 1880 / 0.6 = 3133.333... mm (last touching corner of strip!).
    const { elements, wall, slab } = fixture({
      outline: rectangle(-500, -500, 1800, 5000),
      wallStart: { x: 0, y: 0 },
      wallEnd: { x: 3000, y: 4000 },
      thicknessMm: 200,
    });
    const res = measureFloorContactCoverage(elements, wall, slab);
    expect(res.status).toBe("gap");
    expect(res.unsupportedSpans).toHaveLength(1);
    expect(res.unsupportedSpans[0]!.kind).toBe("beyond_edge");
    expect(res.unsupportedSpans[0]!.startMm).toBeCloseTo(1880 / 0.6, 4);
    expect(res.unsupportedSpans[0]!.endMm).toBeCloseTo(5000, 4);
  });

  it("fails closed with status not_verified on missing, sloped, invalid, or cutter-hosted geometry", () => {
    const { elements, wall, slab } = fixture();

    // Missing wall / slab
    expect(measureFloorContactCoverage(elements, undefined, slab)).toMatchObject({
      status: "not_verified", coverageRatio: null, unsupportedSpans: [],
    });
    expect(measureFloorContactCoverage(elements, wall, undefined)).toMatchObject({
      status: "not_verified", coverageRatio: null, unsupportedSpans: [],
    });

    // Wrong element kind
    expect(measureFloorContactCoverage(elements, slab, wall)).toMatchObject({
      status: "not_verified", coverageRatio: null,
    });

    // Sloped slab (even with intent: elevation_only, must still fail closed!)
    if (slab.placement?.kind !== "area") throw new Error("Expected area placement");
    const slopedSlab: Slab = { ...slab, placement: { ...slab.placement, slope: { directionDeg: 0, rise: 0.05 } } };
    expect(measureFloorContactCoverage({ ...elements, [slab.id]: slopedSlab }, wall, slopedSlab, { intent: "elevation_only" }))
      .toMatchObject({ status: "not_verified", coverageRatio: null, reason: expect.stringMatching(/sloped/i) });

    // Missing slab level (even if another level shares the name)
    const { L2: missingL2, ...withoutL2 } = elements;
    if (missingL2?.kind !== "level") throw new Error("Expected L2");
    const otherL2 = { ...missingL2, id: asElementId("other-L2") };
    expect(measureFloorContactCoverage({ ...withoutL2, [otherL2.id]: otherL2 }, wall, slab))
      .toMatchObject({ status: "not_verified", coverageRatio: null });

    // Span out of wall bounds or inverted
    expect(measureFloorContactCoverage(elements, wall, slab, { span: { startMm: 0, endMm: 7000 } }))
      .toMatchObject({ status: "not_verified", coverageRatio: null });
    expect(measureFloorContactCoverage(elements, wall, slab, { span: { startMm: 3000, endMm: 2000 } }))
      .toMatchObject({ status: "not_verified", coverageRatio: null });

    // Negative tolerance
    expect(measureFloorContactCoverage(elements, wall, slab, { toleranceMm: -1 }))
      .toMatchObject({ status: "not_verified", coverageRatio: null });

    // Registered hosted slab cutter
    const shaft = { id: asElementId("shaft"), kind: "zz.shaft", version: 1, authoredRev: {}, hostId: slab.id } as unknown as BimElement;
    const pack = definePack({ id: "zz", name: "Shaft", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [
      contribute(HOST_VOID_POINT, [{ kind: "zz.shaft", label: "Shaft", hostKinds: ["slab"], voidOf: () => null }]),
    ]);
    withPackSet(PackSet.create([pack]), () => {
      const cut = measureFloorContactCoverage({ ...elements, shaft }, wall, slab);
      expect(cut).toMatchObject({ status: "not_verified", coverageRatio: null, reason: expect.stringMatching(/cutter/i) });
    });
  });
});
