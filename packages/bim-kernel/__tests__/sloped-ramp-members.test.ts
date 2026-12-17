/**
 * @jest-environment node
 *
 * A parking ramp's members slope (#1208). `create_element` draws a beam whose
 * end offset differs from its start's, and a floor that rises along one
 * plane from its low edge. Every reader takes the floor's top from that one
 * plane (`placement/slab-top.ts`): sections cut it as a sloped band, the plan
 * shows the grade, the mesh export and the floor face follow it, and
 * quantities measure along the slope. Nonsense is refused in words.
 *
 * Fails on the old code: `endOffsetMm` and an area `slope` were refused by the
 * create command, a sloped floor drew flat at its level in sections and the
 * export, the floor face ignored a slab's offset, and a sloped beam's length
 * was its plan length.
 */
import { buildViewScene, slabTop, slabTopAt, slabTopRange, type Beam, type Primitive, type Slab } from "../src";
import { extractExportScene } from "../src/export/mesh-scene";
import { measureElement } from "../src/qto/measure";
import { surfacesAt } from "../src/surfaces/surfaces-at";
import { element, twoLevels } from "./a13a-fixtures";

const RAMP = 18000;
const PITCH = 0.05;
const RISE = RAMP * PITCH;
const RECT = [{ x: 0, y: 0 }, { x: RAMP, y: 0 }, { x: RAMP, y: 7000 }, { x: 0, y: 7000 }];

function ramp() {
  const m = twoLevels("ramp");
  m.ok({ type: "create_element", elementId: "dt", levelId: "L1", kind: "beam", placement: { kind: "line", start: { x: 0, y: 2000 }, end: { x: RAMP, y: 2000 } }, size: { widthMm: 3600, depthMm: 760 }, baseOffsetMm: 0, endOffsetMm: RISE });
  m.ok({ type: "create_element", elementId: "flat", levelId: "L1", kind: "beam", placement: { kind: "line", start: { x: 0, y: 9000 }, end: { x: RAMP, y: 9000 } }, size: { widthMm: 300, depthMm: 600 } });
  m.ok({ type: "create_element", elementId: "top", levelId: "L1", kind: "slab", placement: { kind: "area", outline: RECT, slope: { directionDeg: 0, rise: PITCH } }, size: { thicknessMm: 75 }, baseOffsetMm: 75 });
  return m;
}

describe("sloped beams", () => {
  it("draws each end at its own offset and measures the beam along its slope", () => {
    const m = ramp();
    const dt = element(m.head, "dt") as Beam;
    expect(dt.placement).toMatchObject({ kind: "line", startOffsetMm: 0, endOffsetMm: RISE, vertical: "top" });
    expect(measureElement(m.head.elements, dt)?.values["qto.length"]).toBeCloseTo(Math.hypot(RAMP, RISE) / 1000, 6);
    // Control: a level beam keeps its plan length.
    expect(measureElement(m.head.elements, element(m.head, "flat"))?.values["qto.length"]).toBeCloseTo(RAMP / 1000, 6);
  });

  it("refuses an end offset where it means nothing, in words", () => {
    const m = twoLevels("ramp-refusals");
    const line = { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } };
    expect(m.refused({ type: "create_element", elementId: "w", levelId: "L1", kind: "wall", placement: line, endOffsetMm: 300 })).toMatch(/Only a beam slopes from one end to the other/);
    expect(m.refused({ type: "create_elements", idPrefix: "b", levelId: "L1", kind: "beam", points: [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 6000 }], endOffsetMm: 300 })).toMatch(/draw each sloped beam on its own/);
    expect(m.refused({ type: "create_element", elementId: "b", levelId: "L1", kind: "beam", placement: line, baseOffsetMm: 0, endOffsetMm: 6500 })).toMatch(/steeper than 45°/);
    // Control: exactly 45° is a beam.
    m.ok({ type: "create_element", elementId: "b45", levelId: "L1", kind: "beam", placement: line, endOffsetMm: 6000 });
  });
});

describe("sloped floors", () => {
  it("stores one plane rising from its low edge, uphill, and refuses a floor steeper than 45°", () => {
    const m = ramp();
    const top = element(m.head, "top") as Slab;
    expect(top.placement).toMatchObject({ kind: "area", offsetMm: 75, slope: { directionDeg: 0, rise: PITCH } });
    expect(slabTopAt(top, { x: 0, y: 0 })).toBeCloseTo(75, 6);
    expect(slabTopAt(top, { x: RAMP, y: 7000 })).toBeCloseTo(75 + RISE, 6);
    expect(slabTopRange(top)).toEqual({ lowMm: 75, highMm: 75 + RISE });

    // A negative rise is the same plane said the other way: stored uphill, measured from its own low edge.
    m.ok({ type: "create_element", elementId: "down", levelId: "L1", kind: "slab", placement: { kind: "area", outline: RECT, slope: { directionDeg: 0, rise: -PITCH } }, size: { thicknessMm: 75 } });
    const down = element(m.head, "down") as Slab;
    expect(down.placement).toMatchObject({ slope: { directionDeg: 180, rise: PITCH } });
    expect(slabTop(down).at).toEqual({ x: RAMP, y: 0 });
    expect(slabTopAt(down, { x: 0, y: 0 })).toBeCloseTo(RISE, 6);

    expect(m.refused({ type: "create_element", elementId: "wall-ish", levelId: "L1", kind: "slab", placement: { kind: "area", outline: RECT, slope: { directionDeg: 90, rise: 1.5 } } })).toMatch(/steeper than 45°/);
    expect(m.refused({ type: "create_element", elementId: "w", levelId: "L1", kind: "wall", placement: { kind: "area", outline: RECT, slope: { directionDeg: 90, rise: 0.1 } } })).toBeTruthy();
  });

  it("a section cuts the floor as a sloped band, the plan shows the grade", () => {
    const m = ramp();
    const scale = 48;
    m.ok({ type: "create_view", viewId: "sec", name: "Section", viewType: "section", props: { scale, section: { start: { x: -1000, y: 5000 }, end: { x: RAMP + 1000, y: 5000 }, direction: 1, depthMm: 500 } } });
    const fills = buildViewScene(m.head, "sec").scene.primitives.filter((p): p is Extract<Primitive, { kind: "fill" }> => p.kind === "fill" && p.points.length === 4 && p.grey > 0 && p.grey < 1);
    // The band is 75 mm thick everywhere and its two ends differ by the rise (paper y grows downward).
    const band = fills.find((f) => {
      const xs = f.points.map((q) => q.x);
      return Math.abs((Math.max(...xs) - Math.min(...xs)) * scale - RAMP) < 1;
    });
    expect(band).toBeDefined();
    const byX = [...band!.points].sort((a, b) => a.x - b.x);
    const left = byX.slice(0, 2).map((q) => q.y).sort((a, b) => a - b);
    const right = byX.slice(2).map((q) => q.y).sort((a, b) => a - b);
    expect((left[1]! - left[0]!) * scale).toBeCloseTo(75, 0);
    expect((right[1]! - right[0]!) * scale).toBeCloseTo(75, 0);
    expect((left[0]! - right[0]!) * scale).toBeCloseTo(RISE, 0);

    m.ok({ type: "create_view", viewId: "plan", name: "Plan", viewType: "floor_plan", props: { level: "Level 1", scale: 96 } });
    const texts = buildViewScene(m.head, "plan").scene.primitives.filter((p): p is Extract<Primitive, { kind: "text" }> => p.kind === "text").map((p) => p.text);
    expect(texts).toContain("UP 5.0%");
  });

  it("the floor face, the export and quantities follow the plane", () => {
    const m = ramp();
    const at = (x: number) => surfacesAt(m.head, { point: { x, y: 3500 }, levelId: "L1" as never, elevationMm: 2000 });
    const mid = at(RAMP / 2);
    expect(mid.ok && mid.floor?.source.kind === "slab" && mid.floor.elevationMm).toBeCloseTo(75 + RISE / 2, 6);
    // Control: a flat floor raised off its level reports its top, not the level.
    m.ok({ type: "create_element", elementId: "raised", levelId: "L1", kind: "slab", placement: { kind: "area", outline: [{ x: 30000, y: 0 }, { x: 34000, y: 0 }, { x: 34000, y: 4000 }, { x: 30000, y: 4000 }] }, size: { thicknessMm: 150 }, baseOffsetMm: 100 });
    const raised = surfacesAt(m.head, { point: { x: 32000, y: 2000 }, levelId: "L1" as never, elevationMm: 2000 });
    expect(raised.ok && raised.floor?.elevationMm).toBe(100);

    const node = extractExportScene(m.head, { kind: "elements", ids: ["top" as never] }).nodes.find((n) => n.id === "top");
    expect(node).toBeDefined();
    const zs: number[] = [];
    for (let i = 2; i < node!.positions.length; i += 3) zs.push(node!.positions[i]!);
    expect(Math.min(...zs)).toBeCloseTo(0, 3);
    expect(Math.max(...zs)).toBeCloseTo(75 + RISE, 3);

    const q = measureElement(m.head.elements, element(m.head, "top"))!.values;
    expect(q["qto.area"]).toBeCloseTo((RAMP * 7000) / 1e6, 6);
    expect(q["qto.area_surface"]).toBeCloseTo(((RAMP * 7000) / 1e6) * Math.sqrt(1 + PITCH * PITCH), 6);
    expect(q["qto.volume"]).toBeCloseTo((RAMP * 7000 * 75) / 1e9, 6);
  });
});

describe("slab elevation", () => {
  it("puts the underside at the datum when the deck top is offset by its thickness", () => {
    const m = twoLevels("deck-offset");
    m.ok({
      type: "create_element", elementId: "deck", levelId: "L2", kind: "slab",
      placement: { kind: "area", outline: RECT }, size: { thicknessMm: 38 }, baseOffsetMm: 38,
    });
    const point = { x: 3000, y: 3500 };
    expect(surfacesAt(m.head, { point, levelId: "L1" as never, elevationMm: 1000 })).toMatchObject({
      ok: true, structureAbove: { source: { kind: "slab" }, elevationMm: 4000 },
    });
    expect(surfacesAt(m.head, { point, levelId: "L2" as never, elevationMm: 4100 })).toMatchObject({
      ok: true, floor: { source: { kind: "slab" }, elevationMm: 4038 },
    });
  });

  it("keeps a stored zero grade at its offset and evaluates the low edge once per range", () => {
    const slab = element(ramp().head, "top") as Slab;
    const placement = slab.placement;
    if (placement?.kind !== "area") throw new Error("Expected a slab area");
    const flat: Slab = { ...slab, placement: { ...placement, slope: { directionDeg: 90, rise: 0 } } };
    expect(slabTopAt(flat, RECT[0]!)).toBe(75);
    let visits = 0;
    const outline = slab.outline.map(({ x, y }) => ({ get x() { visits++; return x; }, y }));
    expect(slabTopRange({ ...slab, outline })).toEqual({ lowMm: 75, highMm: 975 });
    expect(visits).toBeLessThanOrEqual(4 * outline.length);
  });
});

describe("ramp opening", () => {
  function perforatedRamp() {
    const m = twoLevels("ramp-opening");
    const hole = [{ x: 8000, y: 2500 }, { x: 10000, y: 2500 }, { x: 10000, y: 4500 }, { x: 8000, y: 4500 }];
    m.ok({
      type: "create_element", elementId: "deck", levelId: "L1", kind: "slab",
      placement: { kind: "area", outline: RECT, holes: [hole], slope: { directionDeg: 0, rise: PITCH } },
      size: { thicknessMm: 75 }, baseOffsetMm: 75,
    });
    return m;
  }

  it("does not offer support or overhead structure in a hole, and keeps the adjacent ramp elevations", () => {
    const m = perforatedRamp();
    const probe = (x: number, elevationMm: number) => surfacesAt(m.head, { point: { x, y: 3500 }, levelId: "L1" as never, elevationMm });
    expect(probe(9000, 2000)).toMatchObject({ ok: true, floor: { source: { kind: "level" }, elevationMm: 0 } });
    expect(probe(9000, 0)).toMatchObject({ ok: true, structureAbove: null });
    expect(probe(7000, 2000)).toMatchObject({ ok: true, floor: { source: { kind: "slab" }, elevationMm: 425 } });
    expect(probe(7000, 0)).toMatchObject({ ok: true, structureAbove: { elevationMm: 350 } });
    const quantities = measureElement(m.head.elements, element(m.head, "deck"))!.values;
    expect(quantities["qto.area"]).toBeCloseTo(122, 6);
    expect(quantities["qto.volume"]).toBeCloseTo(122 * 0.075, 6);
    expect(quantities["qto.area_surface"]).toBeCloseTo(122 * Math.hypot(1, PITCH), 6);
  });

  it("cuts two sloped bands through the opening and one continuous band beside it", () => {
    const m = perforatedRamp();
    const scale = 48;
    function bands(y: number) {
      const viewId = "cut-" + y;
      m.ok({ type: "create_view", viewId, name: viewId, viewType: "section", props: {
        scale, section: { start: { x: -1000, y }, end: { x: RAMP + 1000, y }, direction: 1, depthMm: 500 },
      } });
      return buildViewScene(m.head, viewId).scene.primitives.flatMap(p => {
        if (p.kind !== "fill" || p.points.length !== 4 || p.grey <= 0 || p.grey >= 1) return [];
        const xs = p.points.map(q => q.x);
        const ys = p.points.map(q => q.y);
        return [{ run: Math.round((Math.max(...xs) - Math.min(...xs)) * scale), height: Math.round((Math.max(...ys) - Math.min(...ys)) * scale) }];
      });
    }
    expect(bands(3500)).toEqual([{ run: 8000, height: 475 }, { run: 8000, height: 475 }]);
    expect(bands(5500)).toEqual([{ run: RAMP, height: 975 }]);
  });
});
