/**
 * @jest-environment node
 *
 * Some exporters write a wall of several material layers (a timber frame with a board on each face) as one solid per
 * layer, laid side by side. ArchiCAD does it with one extrusion per layer. Such a wall converts as one wall, as thick
 * as its layers together, when the layers are four-corner pieces of one height whose sides meet along their whole
 * length, so their ends are cut in the same places: their footprint together is then one straight piece, square or
 * cut at an angle. Layers that step at an end, or of different heights, stay linked. Synthetic STEP only.
 *
 * Fails before this change: every such wall stayed linked as "it isn't one straight, upright piece".
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { landImport, lengthText } from "@permitzip/bim-kernel";
import { importIfc } from "../src";
import { hostModel, IfcText } from "./i9-fixtures";

type Pt = readonly [number, number];

beforeAll(() => installFirstPartyAddOns());

const opts = { model: hostModel(), referenceId: "ref", sourceKey: "v1", sourceId: "ver-1", label: "Layers", disciplines: ["architecture"] };

/** A wall written as one extrusion per layer, each a footprint `height` tall, standing `z` up. */
function layered(f: IfcText, name: string, layers: readonly (readonly Pt[])[], height: number, z = 0): number {
  return f.product("Level 1", "IFCWALL", name, [0, 0, z], f.body(layers.map((pts) => f.extrude(f.polygon(pts), height))), ".STANDARD.");
}

/** Layers along x from x0 to x1, the given thicknesses side by side from y0 up. */
function strips(x0: number, x1: number, y0: number, thicknesses: readonly number[]): Pt[][] {
  let y = y0;
  return thicknesses.map((t) => {
    const out: Pt[] = [[x0, y], [x1, y], [x1, y + t], [x0, y + t]];
    y += t;
    return out;
  });
}

/** Why each object stayed linked, one entry per object. */
function linkedReasons(plan: ReturnType<typeof importIfc>): string[] {
  return plan.report.classes.flatMap((c) => c.linked.flatMap((l) => Array<string>(l.count).fill(l.reason)));
}

describe("a wall written as one solid per layer", () => {
  it("three layers side by side: converts as one wall, as thick as the three", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    // A timber-frame wall: 15 board, 120 frame, 20 board; 3000 long and 2680 tall, standing 70 below its level.
    layered(f, "Frame wall", strips(0, 3000, -77.5, [15, 120, 20]), 2680, -70);
    const plan = importIfc(f.text(), opts);
    expect(linkedReasons(plan)).toEqual([]);
    const walls = plan.records.filter((r) => r.kind === "wall");
    expect(walls).toHaveLength(1);
    expect(walls[0]).toMatchObject({ start: { x: 0, y: 0 }, end: { x: 3000, y: 0 }, thickness: 155, height: 2680 });
    expect(landImport(opts.model, plan.records).dropped).toEqual([]);
  });

  it("layers whose one end is cut at an angle, each in the same place: converts along the layers", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    // The start end runs from (0, -77.5) to (69, 77.5): every layer's end lies on that one line.
    const cut = (y: number): number => ((y + 77.5) * 69) / 155;
    const ys = [-77.5, -57.5, 62.5, 77.5];
    const layers = [0, 1, 2].map((i): Pt[] => [[cut(ys[i] as number), ys[i] as number], [3000, ys[i] as number], [3000, ys[i + 1] as number], [cut(ys[i + 1] as number), ys[i + 1] as number]]);
    layered(f, "Mitred frame wall", layers, 2680);
    const plan = importIfc(f.text(), opts);
    expect(linkedReasons(plan)).toEqual([]);
    const [wall] = plan.records.filter((r) => r.kind === "wall");
    expect(wall).toMatchObject({ start: { x: 34.5, y: 0 }, end: { x: 3000, y: 0 }, thickness: 155, height: 2680 });
  });

  it("two layers 49 thick: converts", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    layered(f, "Knee wall", strips(0, 908, 0, [38, 11]), 755.5);
    const plan = importIfc(f.text(), opts);
    expect(linkedReasons(plan)).toEqual([]);
    expect(plan.records.filter((r) => r.kind === "wall")).toMatchObject([{ start: { x: 0, y: 24.5 }, end: { x: 908, y: 24.5 }, thickness: 49, height: 755.5 }]);
  });

  it("layers that end in different places, of different heights, or a stub shorter than its layers are thick: stay linked", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    // The middle layer stops 50 short of the others at one end: a stepped end.
    layered(f, "Stepped", [...strips(0, 3000, 0, [15]), ...strips(0, 2950, 15, [120]), ...strips(0, 3000, 135, [20])], 2680);
    // The first layer starts 70 higher than the others.
    const f2 = IfcText.start();
    f2.storey("Level 1", 0);
    f2.product("Level 1", "IFCWALL", "Uneven", [0, 0, 0], f2.body([
      f2.extrude(f2.polygon(strips(0, 908, 0, [11])[0] as Pt[]), 820, f2.axis3([0, 0, 70])),
      ...strips(0, 908, 11, [190, 5]).map((pts) => f2.extrude(f2.polygon(pts), 890)),
    ]), ".STANDARD.");
    // A piece 68 long whose two layers are 140 and 11 thick: read from its footprint alone it is a wall 151 long and
    // 68 thick, across its layers. Read along them, it is too short for a wall, and says so.
    const f3 = IfcText.start();
    f3.storey("Level 1", 0);
    layered(f3, "Stub", strips(0, 68, 0, [140, 11]), 179);
    for (const [text, why] of [
      [f.text(), "it isn't one straight, upright piece"],
      [f2.text(), "it isn't one straight, upright piece"],
      [f3.text(), `it is ${lengthText(68)} long, shorter than the ${lengthText(100, undefined, { round: "up" })} shortest wall the model takes`],
    ] as const) {
      const plan = importIfc(text, opts);
      expect(plan.records).toEqual([]);
      expect(linkedReasons(plan)).toEqual([why]);
    }
  });
});
