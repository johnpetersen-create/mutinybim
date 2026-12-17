/**
 * @jest-environment node
 *
 * A precast member goes out as its real outline (#1209): a double tee's body
 * in the file is the catalogue outline swept along the beam, written as a
 * triangle mesh, not the 12 ft × 30 in. box around it. Its volume is the
 * section's area times its horizontal run, and its corners span the beam's length
 * and depth in the storey's frame.
 */
import type { ModelState } from "@permitzip/bim-kernel";
import { precastSectionById } from "../../bim-pack-structural/src/sections-precast";
import { to } from "@permitzip/bim-units";
import { exportIfc, readStep, type ReadEntity, type StepFile } from "../src";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { ofType, ref, refs, text } from "./a13a-ifc-support";

const PROJECT = { id: "6c1e9a52-4b7d-4f08-9a3e-d25b8c71f904", name: "Precast export" };
const FT = 304.8;

function bay(rise: number): ModelState {
  const m = twoLevels("precast-export");
  m.ok({ type: "create_element", elementId: "dt1", levelId: "L2", kind: "beam", classId: "struct.beam_precast", label: "12DT30", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 60 * FT, y: 0 } }, baseOffsetMm: 0, endOffsetMm: rise, values: { "struct.section": "12DT30", mark: "DT-1" } });
  return m.head;
}

/** The triangle sets of a product's body: corners (file units, here mm) and one-based triangles. */
function faceSetsOf(file: StepFile, product: ReadEntity): { readonly corners: number[][]; readonly tris: number[][] }[] {
  const shape = file.entities.get(ref(product, 6)) as ReadEntity;
  const [rep] = refs(shape, 2).map((id) => file.entities.get(id) as ReadEntity);
  return refs(rep as ReadEntity, 3).map((id) => {
    const set = file.entities.get(id) as ReadEntity;
    expect(set.type).toBe("IFCTRIANGULATEDFACESET");
    const pts = file.entities.get(ref(set, 0)) as ReadEntity;
    const list = (v: unknown): unknown[] => (v as { items: unknown[] }).items;
    const value = (v: unknown): number => Number((v as { value: unknown }).value);
    const corners = list(pts.args[0]).map((c) => list(c).map(value));
    const tris = list(set.args[3]).map((t) => list(t).map(value));
    return { corners, tris };
  });
}

it.each([0, 900, -900])("preserves a plumb double tee's profile and volume at %i mm rise", (rise) => {
  const model = bay(rise);
  const out = exportIfc({ model, project: PROJECT, timeStamp: "2026-12-16T00:00:00" });
  const file = readStep(out.text);
  const product = ofType(file, "IFCBEAM").find((b) => text(b, 0) === out.report.globalIds["dt1"]);
  if (!product) throw new Error("dt1 was not written");
  const sets = faceSetsOf(file, product);
  expect(sets).toHaveLength(1);
  const { corners, tris } = sets[0]!;
  let volume = 0;
  for (const t of tris) {
    const [a, b, c] = t.map((i) => corners[i - 1]!) as [number[], number[], number[]];
    volume += (a[0]! * (b[1]! * c[2]! - b[2]! * c[1]!) - a[1]! * (b[0]! * c[2]! - b[2]! * c[0]!) + a[2]! * (b[0]! * c[1]! - b[1]! * c[0]!)) / 6;
  }
  const area = to(precastSectionById("12DT30")!.area, "mm2");
  expect(volume / (area * 60 * FT)).toBeCloseTo(1, 4);
  const xs = corners.map((c) => c[0]!);
  expect(Math.min(...xs)).toBeCloseTo(0, 1);
  expect(Math.max(...xs)).toBeCloseTo(60 * FT, 1);
  for (const [x, top] of [[0, 0], [60 * FT, rise]] as const) {
    const zs = corners.filter((p) => Math.abs(p[0]! - x) < 0.01).map((p) => p[2]!);
    expect(Math.max(...zs)).toBeCloseTo(top, 1);
    expect(Math.min(...zs)).toBeCloseTo(top - 30 * 25.4, 1);
  }
  // Not the box: no warning that it has no body, and no extruded rectangle.
  expect(out.text).not.toMatch(/IFCRECTANGLEPROFILEDEF/);
});
