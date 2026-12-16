/**
 * @jest-environment node
 *
 * A wall written as one solid per material layer whose layers don't all start or end at the same place: a board
 * running past the frame at a corner, a board stopping short of it, a finish layer standing a little above the floor.
 * ArchiCAD writes Schependomlaan's timber-frame and knee walls so. Such a wall converts as one wall, its ends, bottom
 * and top where layers making up more than half its thickness have them (its core), when what that drops and adds is
 * at most 5 % of the wall. Layers that differ more, two layers of one thickness ending apart (no core to follow), or a
 * layer in two pieces stay linked. Synthetic STEP only.
 *
 * Fails before this change: every such wall stayed linked as "it isn't one straight, upright piece".
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { landImport } from "@permitzip/bim-kernel";
import { importIfc } from "../src";
import { hostModel, IfcText } from "./i9-fixtures";

type Pt = readonly [number, number];

beforeAll(() => installFirstPartyAddOns());

const opts = { model: hostModel(), referenceId: "ref", sourceKey: "v1", sourceId: "ver-1", label: "Layers", disciplines: ["architecture"] };

/** One layer along x from x0 to x1 and across y from y0, `t` thick, standing from z up `height`. */
interface Layer {
  readonly x0: number;
  readonly x1: number;
  readonly y0: number;
  readonly t: number;
  readonly z?: number;
  readonly height: number;
}

function layered(f: IfcText, name: string, layers: readonly Layer[]): number {
  const rect = (l: Layer): Pt[] => [[l.x0, l.y0], [l.x1, l.y0], [l.x1, l.y0 + l.t], [l.x0, l.y0 + l.t]];
  return f.product("Level 1", "IFCWALL", name, [0, 0, 0], f.body(layers.map((l) => f.extrude(f.polygon(rect(l)), l.height, l.z ? f.axis3([0, 0, l.z]) : null))), ".STANDARD.");
}

function linkedReasons(plan: ReturnType<typeof importIfc>): string[] {
  return plan.report.classes.flatMap((c) => c.linked.flatMap((l) => Array<string>(l.count).fill(l.reason)));
}

function one(layers: readonly Layer[]): ReturnType<typeof importIfc> {
  const f = IfcText.start();
  f.storey("Level 1", 0);
  layered(f, "Wall", layers);
  return importIfc(f.text(), opts);
}

describe("a wall written as one solid per layer, its layers not all ending in the same place", () => {
  it("a board running 120 past the frame at a corner and one stopping 20 short: converts with the frame's ends", () => {
    // As Schependomlaan's timber-frame walls: 15 board, 120 frame, 20 board.
    const plan = one([
      { x0: -120, x1: 3000, y0: -77.5, t: 15, height: 2690 },
      { x0: 0, x1: 3000, y0: -62.5, t: 120, height: 2690 },
      { x0: 20, x1: 3000, y0: 57.5, t: 20, height: 2690 },
    ]);
    expect(linkedReasons(plan)).toEqual([]);
    const walls = plan.records.filter((r) => r.kind === "wall");
    expect(walls).toMatchObject([{ start: { x: 0, y: 0 }, end: { x: 3000, y: 0 }, thickness: 155, height: 2690 }]);
    expect(landImport(opts.model, plan.records).dropped).toEqual([]);
  });

  it("a knee wall whose frame runs 38 past its board at both ends: converts with the frame's length", () => {
    const plan = one([
      { x0: 0, x1: 7738, y0: 0, t: 38, height: 893.5 },
      { x0: 38, x1: 7700, y0: 38, t: 11, height: 893.5 },
    ]);
    expect(linkedReasons(plan)).toEqual([]);
    expect(plan.records.filter((r) => r.kind === "wall")).toMatchObject([{ start: { x: 0, y: 24.5 }, end: { x: 7738, y: 24.5 }, thickness: 49, height: 893.5 }]);
  });

  it("a finish layer standing 70 above the others: converts from the others' bottom", () => {
    const plan = one([
      { x0: 0, x1: 908, y0: 0, t: 11, z: 70, height: 820 },
      { x0: 0, x1: 908, y0: 11, t: 190, height: 890 },
      { x0: 0, x1: 908, y0: 201, t: 5, height: 890 },
    ]);
    expect(linkedReasons(plan)).toEqual([]);
    expect(plan.records.filter((r) => r.kind === "wall")).toMatchObject([{ start: { x: 0, y: 103 }, end: { x: 908, y: 103 }, thickness: 206, height: 890 }]);
  });

  it("counts the space between layers when checking how much material the wall would add", () => {
    const withGap = (gap: number) => one([
      { x0: 0, x1: 1000, y0: 0, t: 80, height: 2700 },
      { x0: 0, x1: 760, y0: 80 + gap, t: 20, height: 2700 },
    ]);
    // Extending the short board adds 4800 mm² in plan. A 0.4 mm seam adds a further 400 mm².
    // 5200 / 100400 exceeds 5%, while 4900 / 100100 for a 0.1 mm seam stays under it.
    const over = withGap(0.4);
    expect(over.records).toEqual([]);
    expect(linkedReasons(over)).toEqual(["it isn't one straight, upright piece"]);
    const under = withGap(0.1);
    expect(linkedReasons(under)).toEqual([]);
    expect(under.records.filter((r) => r.kind === "wall")).toMatchObject([{ thickness: 100.1, height: 2700 }]);
  });

  it("layers that differ by more than 5 % of the wall, two of one thickness ending apart, or a layer in two pieces: stay linked", () => {
    const why = "it isn't one straight, upright piece";
    // The frame stops halfway along the wall's boards.
    const half = one([
      { x0: 0, x1: 3000, y0: 0, t: 15, height: 2680 },
      { x0: 0, x1: 1500, y0: 15, t: 120, height: 2680 },
      { x0: 0, x1: 3000, y0: 135, t: 20, height: 2680 },
    ]);
    // The frame in two pieces with a gap between them, the board running past both.
    const split = one([
      { x0: 0, x1: 2000, y0: 0, t: 38, height: 755.5 },
      { x0: 2151, x1: 5722, y0: 0, t: 38, height: 755.5 },
      { x0: 0, x1: 5722, y0: 38, t: 11, height: 755.5 },
    ]);
    // Two layers 100 thick, one stopping 100 short: neither is most of the wall.
    const even = one([
      { x0: 0, x1: 4000, y0: 0, t: 100, height: 3000 },
      { x0: 0, x1: 3900, y0: 100, t: 100, height: 3000 },
    ]);
    for (const plan of [half, split, even]) {
      expect(plan.records).toEqual([]);
      expect(linkedReasons(plan)).toEqual([why]);
    }
  });
});
