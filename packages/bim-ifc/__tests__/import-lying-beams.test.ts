/**
 * @jest-environment node
 *
 * A beam drawn as its plan footprint pushed straight up (ArchiCAD writes a flat steel strip this way: an 80 mm wide,
 * 6 m long rectangle in plan, pushed up its 8 mm thickness) converts as a beam lying along the footprint's long side,
 * the same beam as one extruded along its length. A beam pushed up further than its footprint is long stands upright,
 * and stays linked as before. Synthetic STEP only.
 *
 * Fails on main: the push up was taken as the beam's length, so the strip stayed linked as "it slopes".
 */
import type { Beam } from "@permitzip/bim-kernel";
import { importIfc } from "../src";
import { hostModel, IfcText } from "./i9-fixtures";

type P3 = readonly [number, number, number];

const opts = { model: hostModel(), referenceId: "ref", sourceKey: "v1", sourceId: "ver-1", label: "Strips", disciplines: ["structure"] };

function beamOf(f: IfcText, name: string, at: P3, item: number, axis?: P3): number {
  return f.product("Level 1", "IFCBEAM", name, at, f.body([item], "Body", "SweptSolid"), ".BEAM.", axis ? { axis } : {});
}

/** Why each object stayed linked, one entry per object. */
function linkedReasons(plan: ReturnType<typeof importIfc>): string[] {
  return plan.report.classes.flatMap((c) => c.linked.flatMap((l) => Array<string>(l.count).fill(l.reason)));
}

/** The beams, by the fields that say where they are and what section they have. */
function beams(plan: ReturnType<typeof importIfc>) {
  return plan.records.filter((r): r is Beam => r.kind === "beam").map((b) => ({ sectionName: b.sectionName, start: b.start, end: b.end, widthMm: b.widthMm, depthMm: b.depthMm, placement: b.placement }));
}

/** The same strip as a file would write it extruded along its length: an 80 wide, 8 deep rectangle pushed along x. */
function alongStrip(at: P3, axis?: P3): ReturnType<typeof importIfc> {
  const f = IfcText.start();
  f.storey("Level 1", 0);
  beamOf(f, "Strip", at, f.extrude(f.rect(80, 8), 6000, f.axis3([0, 0, 0], [1, 0, 0], [0, 1, 0])), axis);
  return importIfc(f.text(), opts);
}

describe("a beam drawn as its plan footprint pushed straight up", () => {
  it("a flat strip from a closed polyline converts lying along its long side, as the same strip extruded along it", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    // 6000 long and 80 wide in plan, its underside 4 mm below the product, pushed up 8.
    beamOf(f, "Strip", [0, 0, 5663], f.extrude(f.polygon([[0, -40], [6000, -40], [6000, 40], [0, 40]]), 8, f.axis3([0, 0, -4])));
    const plan = importIfc(f.text(), opts);
    expect(linkedReasons(plan)).toEqual([]);
    expect(beams(plan)).toEqual(beams(alongStrip([0, 0, 5663])));
    expect(beams(plan)[0]).toMatchObject({ start: { x: 0, y: 0 }, end: { x: 6000, y: 0 }, widthMm: 80, depthMm: 8, placement: { startOffsetMm: 5667, endOffsetMm: 5667, vertical: "top" } });
  });

  it("turned in plan, it keeps its exact line and section", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    beamOf(f, "Strip", [1000, 2000, 3000], f.extrude(f.polygon([[0, -40], [6000, -40], [6000, 40], [0, 40]]), 8, f.axis3([0, 0, -4])), [0.6, 0.8, 0]);
    const plan = importIfc(f.text(), opts);
    expect(linkedReasons(plan)).toEqual([]);
    expect(beams(plan)).toEqual(beams(alongStrip([1000, 2000, 3000], [0.6, 0.8, 0])));
    expect(beams(plan)[0]).toMatchObject({ start: { x: 1000, y: 2000 }, end: { x: 4600, y: 6800 } });
  });

  it("a rectangle profile pushed up converts the same way", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    beamOf(f, "Strip", [0, 0, 5663], f.extrude(f.rect(6000, 80, [3000, 0]), 8, f.axis3([0, 0, -4])));
    const plan = importIfc(f.text(), opts);
    expect(linkedReasons(plan)).toEqual([]);
    const [got] = beams(plan);
    expect(got).toMatchObject({ widthMm: 80, depthMm: 8, placement: { startOffsetMm: 5667, endOffsetMm: 5667 } });
    // Either end may be its start: the line is the strip's centre line.
    expect([got?.start, got?.end].sort((p, q) => (p?.x ?? 0) - (q?.x ?? 0))).toEqual([{ x: 0, y: 0 }, { x: 6000, y: 0 }]);
  });

  it("a beam pushed up further than its footprint is long stands upright, and stays linked as before", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    beamOf(f, "Post", [0, 0, 0], f.extrude(f.rect(200, 200), 3000));
    const plan = importIfc(f.text(), opts);
    expect(beams(plan)).toEqual([]);
    expect(linkedReasons(plan)).toEqual(["it slopes"]);
  });
});
