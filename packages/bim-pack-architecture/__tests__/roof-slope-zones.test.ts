/** @jest-environment node */
import { DEFAULT_SETTINGS, signedPolygonArea, executeCommand, kindRowOf, surfaceFaceRow, withUpgradePolicy, type BimElement, type ModelState, type Revision, type Vec2 } from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { measure } from "@permitzip/bim-units";
import { ARCHITECTURE_PACK, ROOF_KIND, SLOPE_ZONE_KEY_PREFIX, asRoof, checkInsulationFit, checkInsulationPenetration, roofFacets } from "../src";

// Idea #258: a roof that falls to a drain. A 12 m square on a level at 3000 mm, with an apex drain in the
// middle and four triangular zones each rising 2 percent away from it.
const packs = PackSet.create([ARCHITECTURE_PACK]);
const outline: readonly Vec2[] = [{ x: 0, y: 0 }, { x: 12000, y: 0 }, { x: 12000, y: 12000 }, { x: 0, y: 12000 }];
const drain: Vec2 = { x: 6000, y: 6000 };
const fourToDrain = [
  { outline: [{ x: 0, y: 0 }, { x: 12000, y: 0 }, drain], rise: 0.02, directionDeg: 270 },
  { outline: [{ x: 12000, y: 0 }, { x: 12000, y: 12000 }, drain], rise: 0.02, directionDeg: 0 },
  { outline: [{ x: 12000, y: 12000 }, { x: 0, y: 12000 }, drain], rise: 0.02, directionDeg: 90 },
  { outline: [{ x: 0, y: 12000 }, { x: 0, y: 0 }, drain], rise: 0.02, directionDeg: 180 },
];

type Zone = { readonly outline: readonly Vec2[]; readonly rise: number; readonly directionDeg: number };
/** The zones as the values a script sends: one JSON text per zone, corners as [x, y]. */
const zoneValues = (zones: readonly Zone[]): Record<string, string> =>
  Object.fromEntries(zones.map((z, i) => [`${SLOPE_ZONE_KEY_PREFIX}${i + 1}`, JSON.stringify({ ...z, outline: z.outline.map((p) => [p.x, p.y]) })]));

const run = <T>(f: () => T): T => withUpgradePolicy(() => true, () => withPackSet(packs, f));

function base(): ModelState {
  const model: ModelState = { modelId: "roof-zones", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const level = executeCommand(model, { type: "create_level", levelId: "L1", name: "Roof", elevationMm: 3000 });
  if (!level.ok) throw new Error(level.error.message);
  return level.model;
}

function makeRoof(values: Record<string, number | string>, footprint: readonly Vec2[] = outline) {
  return run(() => executeCommand(base(), { type: "create_element", elementId: "roof", kind: ROOF_KIND, levelId: "L1", size: { thicknessMm: 200 }, placement: { kind: "area", outline: footprint }, values }));
}

function zoned(): ModelState {
  const made = makeRoof(zoneValues(fourToDrain));
  if (!made.ok) throw new Error(made.error.message);
  return made.model;
}

const refusal = (values: Record<string, number | string>): string => {
  const made = makeRoof(values);
  if (made.ok) throw new Error("expected a refusal");
  return made.error.message;
};

describe("a roof made of slope zones (#258)", () => {
  it("cuts a courtyard through four slopes without changing the planes", () => {
    const hole = [{ x: 5000, y: 5000 }, { x: 7000, y: 5000 }, { x: 7000, y: 7000 }, { x: 5000, y: 7000 }];
    const create = (holes: Vec2[][]) => run(() => executeCommand(base(), {
      type: "create_element", elementId: "roof", levelId: "L1", kind: ROOF_KIND,
      placement: { kind: "area", outline: [...outline], holes }, values: zoneValues(fourToDrain),
    }));
    expect(create([hole, hole]).ok).toBe(false);
    expect(create([hole.map(p => ({ ...p, x: p.x + 6000 }))]).ok).toBe(false);
    const made = create([hole]);
    if (!made.ok) throw new Error(made.error.message);
    const { elements } = made.model;
    const roof = elements.roof!;
    const row = surfaceFaceRow(ROOF_KIND, packs)!;
    const graphics = run(() => kindRowOf(ROOF_KIND)?.planGraphics?.(roof, { elements, levelId: "L1" } as never)) ?? [];
    expect(graphics).toContainEqual({ form: "polyline", points: hole, closed: true, pen: "thin" });
    for (const g of graphics) if (g.form === "line") {
      const x = (g.a.x + g.b.x) / 2;
      const y = (g.a.y + g.b.y) / 2;
      expect(x > 5000 && x < 7000 && y > 5000 && y < 7000).toBe(false);
    }
    expect(row.faceAt(roof, elements, { x: 4000, y: 6000 })?.underside).toBeCloseTo(3040);
    const solid = run(() => kindRowOf(ROOF_KIND)?.solid?.(roof, { elements, floorMm: 0 }));
    if (solid?.form !== "prisms") throw new Error("expected prisms");
    expect(solid.blocks.reduce((a, b) => a + Math.abs(signedPolygonArea(b.outline)), 0)).toBeCloseTo(140_000_000, 2);
    expect(row.planarFacets?.(roof, elements)?.reduce((a, b) => a + Math.abs(signedPolygonArea(b)), 0)).toBeCloseTo(140_000_000, 2);
  });
  it("stores each zone with its plane on the record, not as a value", () => {
    const { elements } = zoned();
    const roof = asRoof(elements.roof as BimElement)!;
    expect(roof.zones).toHaveLength(4);
    expect(roof.zones?.[1]).toEqual({ outline: [{ x: 12000, y: 0 }, { x: 12000, y: 12000 }, drain], rise: 0.02, directionDeg: 0 });
    expect(roof.slope).toBeUndefined();
    expect((elements.roof as { values?: Record<string, unknown> }).values).toBeUndefined();
  });

  it("puts the drain at the low point: its underside is the roof's base, and each edge's middle is 120 mm up", () => {
    const { elements } = zoned();
    const row = surfaceFaceRow(ROOF_KIND, packs)!;
    const at = (p: Vec2) => run(() => row.faceAt(elements.roof as BimElement, elements, p));
    expect(at(drain)).toEqual({ underside: 3000, top: 3200 });
    for (const p of [{ x: 6000, y: 0 }, { x: 12000, y: 6000 }, { x: 6000, y: 12000 }, { x: 0, y: 6000 }]) expect(at(p)?.underside).toBeCloseTo(3120, 6);
    expect(at({ x: 3000, y: 6000 })?.underside).toBeCloseTo(3060, 6);
    // Just past the east edge (a wall end), the east zone's plane carries on.
    expect(at({ x: 12500, y: 6000 })?.underside).toBeCloseTo(3130, 6);
    expect(run(() => row.planarFacets?.(elements.roof as BimElement, elements))).toHaveLength(4);
  });

  it("draws a body of one tilted block per zone, each low at the drain", () => {
    const { elements } = zoned();
    const solid = run(() => kindRowOf(ROOF_KIND)?.solid?.(elements.roof as BimElement, { elements, floorMm: 0 }));
    if (solid?.form !== "prisms") throw new Error("expected prisms");
    expect(solid.blocks).toHaveLength(4);
    for (const b of solid.blocks) {
      expect(b.z0).toBe(3000);
      expect(b.z1).toBe(3200);
      expect(b.tilt0?.at).toEqual(drain);
      expect(Math.hypot(b.tilt0!.rise.x, b.tilt0!.rise.y)).toBeCloseTo(0.02, 9);
    }
  });

  it("draws each zone's edges and a slope arrow with its fall in percent", () => {
    const { elements } = zoned();
    const graphics = run(() => kindRowOf(ROOF_KIND)?.planGraphics?.(elements.roof as BimElement, { elements, levelId: "L1" } as never)) ?? [];
    expect(graphics.filter((g) => g.form === "polyline")).toHaveLength(5);
    expect(graphics.filter((g) => g.form === "text").map((g) => (g as { text: string }).text)).toEqual(["2%", "2%", "2%", "2%"]);
  });

  it("refuses zones that leave part of the roof uncovered, overlap, or run outside it", () => {
    expect(refusal(zoneValues(fourToDrain.slice(0, 3)))).toMatch(/36\.000 m² of the roof in no zone/);
    expect(refusal(zoneValues([...fourToDrain, fourToDrain[0]!]))).toMatch(/Slope zones 1 and 5 overlap/);
    const outside = [{ ...fourToDrain[0]!, outline: [{ x: 0, y: -500 }, { x: 12000, y: -500 }, drain] }, ...fourToDrain.slice(1)];
    expect(refusal(zoneValues(outside))).toMatch(/Slope zone 1 runs outside the roof's outline/);
  });

  it("refuses zones that are unreadable, numbered with a gap, too steep, or given with a roof slope or a gable", () => {
    expect(refusal({ [`${SLOPE_ZONE_KEY_PREFIX}1`]: "[{" })).toMatch(/Slope zone 1 isn't readable JSON/);
    expect(refusal({ [`${SLOPE_ZONE_KEY_PREFIX}1`]: JSON.stringify({ outline: [[0, 0]], rise: 0.02, directionDeg: 0 }) })).toMatch(/Slope zone 1 needs an outline of at least three corners/);
    const { [`${SLOPE_ZONE_KEY_PREFIX}2`]: _second, ...gap } = zoneValues(fourToDrain);
    expect(refusal(gap)).toMatch(/architecture\.slope_zone_2 is missing/);
    expect(refusal(zoneValues([{ ...fourToDrain[0]!, rise: 2 }, ...fourToDrain.slice(1)]))).toMatch(/Slope zone 1's rise is 2/);
    expect(refusal({ ...zoneValues(fourToDrain), "architecture.slope_rise": 0.25 })).toMatch(/takes each zone's own rise/);
    expect(refusal({ ...zoneValues(fourToDrain), "architecture.roof_form": "gable" })).toMatch(/A gable roof has its own planes/);
  });

  it("rejects a step along a shared edge and a self-crossing zone", () => {
    expect(refusal(zoneValues([{ ...fourToDrain[0]!, rise: 0.03 }, ...fourToDrain.slice(1)]))).toMatch(/meet at different heights/);
    const crossed = [outline[0]!, outline[2]!, outline[3]!, outline[1]!];
    expect(refusal(zoneValues([{ ...fourToDrain[0]!, outline: crossed }]))).toMatch(/crosses itself/);
  });

  it("refuses setting zones on a roof after it is made, as other made-once values are", () => {
    const set = run(() => executeCommand(zoned(), { type: "set_element_values", elementIds: ["roof"], values: zoneValues(fourToDrain.slice(0, 1)) }));
    expect(set.ok).toBe(false);
    if (!set.ok) expect(set.error.message).toMatch(/architecture\.slope_zone_1 is read only when a roof is made/);
  });

  it("carries its zones along when the roof slides, and refuses a move that reshapes it", () => {
    const shift = (p: Vec2): Vec2 => ({ x: p.x + 1000, y: p.y - 500 });
    const move = (footprint: readonly Vec2[]) => run(() => executeCommand(zoned(), {
      type: "set_element_placement", elementId: "roof", placement: { kind: "area", levelId: "L1", outline: [...footprint], offsetMm: 0, vertical: "bottom" },
    }));
    const slid = move(outline.map(shift));
    if (!slid.ok) throw new Error(slid.error.message);
    expect(asRoof(slid.model.elements.roof as BimElement)?.zones?.map((z) => z.outline)).toEqual(fourToDrain.map((z) => z.outline.map(shift)));
    const stretched = move(outline.map((p) => ({ x: p.x * 1.5, y: p.y })));
    expect(stretched.ok).toBe(false);
    if (!stretched.ok) expect(stretched.error.message).toMatch(/only follow a move that keeps its shape/);
  });

  it("leaves a roof with no zones as it was", () => {
    const made = makeRoof({ "architecture.slope_rise": 0.25, "architecture.slope_direction_deg": 90 });
    if (!made.ok) throw new Error(made.error.message);
    const roof = asRoof(made.model.elements.roof as BimElement)!;
    expect(roof.zones).toBeUndefined();
    expect(roof.slope).toEqual({ directionDeg: 90, rise: 0.25 });
  });
});

it("normalizes a translated outline and its zone vertices at the same precision", () => {
  const shift = ({ x, y }: Vec2) => ({ x: x + 0.025, y: y + 0.025 });
  const zones = fourToDrain.map(zone => ({ ...zone, outline: zone.outline.map(shift) }));
  const made = makeRoof(zoneValues(zones), outline.map(shift));
  if (!made.ok) throw new Error(made.error.message);
  expect(asRoof(made.model.elements.roof as BimElement)?.zones).toEqual(zones);
});

it("exposes the same ordered zone planes to insulation and surface readers", () => {
  const roof = asRoof(zoned().elements.roof as BimElement)!;
  const faces = roofFacets(roof);
  expect(faces.map(face => face.outline)).toEqual(fourToDrain.map(zone => zone.outline));
  expect(faces[1]?.low).toEqual(drain);
  expect(faces[1]?.rise.x).toBeCloseTo(0.02, 9);
  expect(faces[1]?.rise.y).toBeCloseTo(0, 9);
});

it("leaves contact and clearance unverified for a zoned roof in single-plane checks", () => {
  const mm = (v: number) => measure("length", v, "mm");
  const holds = () => true;
  function check(model: ModelState) {
    return run(() => {
      const made = executeCommand(model, {
        type: "create_element", elementId: "lining", kind: ROOF_KIND, levelId: "L1",
        size: { thicknessMm: 100 }, placement: { kind: "area", outline },
        values: { "architecture.base_offset_mm": 200 },
      });
      if (!made.ok) throw new Error(made.error.message);
      const { elements } = made.model;
      const fit = checkInsulationFit(elements, {
        insulationId: "roof", liningId: "lining", expectedGap: mm(0), tolerance: mm(1),
        interface: { face: "top", outline: outline.map(p => ({ x: mm(p.x), y: mm(p.y) })) },
      }, holds);
      const penetration = checkInsulationPenetration(elements, { insulationId: "lining", counterpartId: "roof" }, holds);
      return [fit.status, penetration.status];
    });
  }
  const flat = makeRoof({});
  if (!flat.ok) throw new Error(flat.error.message);
  expect(check(flat.model)).toEqual(["fit", "clear"]);
  // The actual roof top rises from 3200 to 3320 mm, cutting through the lining at 3200–3300 mm.
  expect(check(zoned())).toEqual(["not_verified", "not_verified"]);
});

it("proves separation below every slope zone in either order but refuses a deck above the drain", () => {
  const model = zoned();
  const check = (offset: number) => run(() => {
    const made = executeCommand(model, {
      type: "create_element", elementId: "deck", kind: ROOF_KIND, levelId: "L1",
      size: { thicknessMm: 100 }, placement: { kind: "area", outline },
      values: { "architecture.base_offset_mm": offset },
    });
    if (!made.ok) throw new Error(made.error.message);
    return ["roof", "deck"].map(insulationId => checkInsulationPenetration(made.model.elements, {
      insulationId, counterpartId: insulationId === "roof" ? "deck" : "roof",
    }, () => true));
  });
  for (const r of check(-100)) expect(r).toMatchObject({ status: "clear", penetrationMm: 0 });
  for (const r of check(-99.5)) expect(r.status).toBe("not_verified");
  for (const r of check(-80)) expect(r.status).toBe("not_verified");
});
