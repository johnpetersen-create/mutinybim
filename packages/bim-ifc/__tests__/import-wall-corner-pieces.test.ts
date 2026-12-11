/**
 * @jest-environment node
 *
 * Short wall pieces at corners, and walls in pieces whose outer end is mitred. Synthetic STEP only.
 *
 * - A wall written as pieces around its doors (#863) converts when the first or last piece's outer end is cut at an
 *   angle (a mitred corner), as one solid with an angled end does (#765). An end facing a door's gap must be square.
 * - A corner stub that is one straight piece but for being shorter than it is thick, alone or as layers (#915), says
 *   that, or that it is shorter than the model's shortest wall (100 mm), instead of naming shapes it isn't.
 * - A wall the file gives only an axis line, no body (#913), says that.
 *
 * Fails before this change: the mitred run stayed linked as "it isn't one straight, upright piece", and its doors with
 * it; the stubs and the axis-only wall gave reasons that named the wrong thing.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { hostVoidsOf, landImport, lengthText } from "@permitzip/bim-kernel";
import { importIfc } from "../src";
import { hostModel, IfcText } from "./i9-fixtures";

type Pt = readonly [number, number];

beforeAll(() => installFirstPartyAddOns());

const opts = { model: hostModel(), referenceId: "ref", sourceKey: "v1", sourceId: "ver-1", label: "Corners", disciplines: ["architecture"] };

/** A wall of one extrusion per footprint, each `height` tall. */
function wallOf(f: IfcText, name: string, footprints: readonly (readonly Pt[])[], height = 2700): number {
  return f.product("Level 1", "IFCWALL", name, [0, 0, 0], f.body(footprints.map((pts) => f.extrude(f.polygon(pts), height))), ".STANDARD.");
}

/** The reason a wall too short for the model gives, in the model's units. */
const tooShort = (mm: number): string => `it is ${lengthText(mm)} long, shorter than the ${lengthText(100, undefined, { round: "up" })} shortest wall the model takes`;

const FOOTPRINT = "its footprint isn't one straight piece of one thickness (it is curved, tapered or stepped, an end is cut sharper than 30 degrees, or it is shorter than it is thick)";

/** Why each object stayed linked, one entry per object. */
function linkedReasons(plan: ReturnType<typeof importIfc>): string[] {
  return plan.report.classes.flatMap((c) => c.linked.flatMap((l) => Array<string>(l.count).fill(l.reason)));
}

describe("a wall in pieces around its doors, with a mitred outer end", () => {
  // Pieces along x, 100 thick (y -50 to 50), 2000 tall: the first runs from its mitred end to x 1500; the last from
  // 2400 to 4000. The first piece's outer end is cut at 45 degrees: from (0, -50) to (100, 50).
  const mitredFirst: Pt[] = [[0, -50], [1500, -50], [1500, 50], [100, 50]];
  const last: Pt[] = [[2400, -50], [4000, -50], [4000, 50], [2400, 50]];

  it("converts from the middle of the mitred end to the far end, with the door in it", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    const wall = wallOf(f, "Mitred run", [mitredFirst, last], 2000);
    f.door("Level 1", wall, [0, 0], 1950, 900, 2100, "D1");
    const plan = importIfc(f.text(), opts);
    expect(linkedReasons(plan)).toEqual([]);
    const record = plan.records.find((r) => r.kind === "wall");
    expect(record).toMatchObject({ start: { x: 50, y: 0 }, end: { x: 4000, y: 0 }, thickness: 100, height: 2000 });
    const door = plan.records.find((r) => r.kind === "opening");
    expect(door).toMatchObject({ hostId: record?.id, width: 900 });
    // Nothing meets the mitred end here, so it is drawn square: the report says so.
    expect(plan.report.notes.some((n) => n.startsWith("Mitred run: the file cuts it at an angle"))).toBe(true);
    const landed = landImport(opts.model, plan.records);
    expect(landed.dropped).toEqual([]);
    expect(hostVoidsOf(landed.model.elements, record!.id).map((v) => v.elementId)).toEqual([door!.id]);
  });

  it("an end beside a door's gap cut at an angle: stays linked, and the door with it", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    // The first piece's end beside the gap is cut at 45 degrees instead.
    const wall = wallOf(f, "Mitred at the gap", [[[0, -50], [1500, -50], [1400, 50], [0, 50]], last], 2000);
    f.door("Level 1", wall, [0, 0], 1950, 900, 2100, "D1");
    const plan = importIfc(f.text(), opts);
    expect(plan.records).toEqual([]);
    expect(linkedReasons(plan).sort()).toEqual(["it isn't one straight, upright piece", "the wall it is in stays on the linked model"]);
  });
});

describe("corner stubs", () => {
  it("a corner stub, 100 thick, square at one end and cut at 42 degrees at the other: says it is too short", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    // As #915 has it: its centre line is 71 mm long.
    wallOf(f, "Corner stub", [[[3810, 4735], [3710, 4735], [3710, 4719.3], [3810, 4608.5]]]);
    const plan = importIfc(f.text(), opts);
    expect(plan.records).toEqual([]);
    expect(linkedReasons(plan)).toEqual([tooShort(71)]);
  });

  it("a piece 300 thick and 270 long on its centre line: the reason names being shorter than it is thick", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    // Faces y = 0 and y = 300; one end square at x = 0, the other cut at 45 degrees from (120, 0) to (420, 300).
    wallOf(f, "Thick stub", [[[0, 0], [120, 0], [420, 300], [0, 300]]]);
    const plan = importIfc(f.text(), opts);
    expect(plan.records).toEqual([]);
    expect(linkedReasons(plan)).toEqual([FOOTPRINT]);
  });

  it("two layers, 140 and 11 thick, 68 long along them: reads along its layers, and says it is too short", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    // A dormer cheek as #915 has it: layers running along x.
    wallOf(f, "Cheek", [[[0, 0], [68, 0], [68, 140], [0, 140]], [[0, 140], [68, 140], [68, 151], [0, 151]]], 179);
    const plan = importIfc(f.text(), opts);
    expect(plan.records).toEqual([]);
    expect(linkedReasons(plan)).toEqual([tooShort(68)]);
  });
});

describe("a wall with only an axis line", () => {
  it("stays linked, and says the file gives it no body", () => {
    const f = IfcText.start();
    f.storey("Level 1", 0);
    const line = f.add("IFCPOLYLINE", `(#${f.pt(0, 0)},#${f.pt(2928, 0)})`);
    f.product("Level 1", "IFCWALL", "Upstand", [0, 0, 0], f.body([line], "Axis", "Curve2D"), ".STANDARD.");
    const plan = importIfc(f.text(), opts);
    expect(plan.records).toEqual([]);
    expect(linkedReasons(plan)).toEqual(["the file gives it no body to build it from, only other representations (such as its axis line)"]);
  });
});
