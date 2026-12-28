/**
 * @jest-environment node
 *
 * To draw or check a modeled part, the kernel works out a box around each of its features, which solves every sketch
 * of its model. Parts of one type share that answer while the values and shape files its model reads are the same.
 *
 * Fails on the previous code: a check of a sheet solved the model again for every part on it, several times each.
 */
import type { TriangleMesh } from "@permitzip/bim-geometry";
import * as kernel from "../src";
import { modelInForce, withModelInForce } from "../src/packs";
import { twoLevels } from "./a13a-fixtures";

type Definition = kernel.PartTypeDefinition;
const unit = (more: Partial<Definition> = {}): Definition => ({ ...kernel.exampleRooftopUnit(), ...more });

/** The same type, counting how often its model is solved: each time reads the list of its sketches. */
function counted(def: Definition): { readonly def: Definition; readonly solved: () => number } {
  const { model } = def;
  if (!model) throw new Error("the type has no model");
  let reads = 0;
  const { sketches } = model;
  const watched = Object.defineProperty({ ...model }, "sketches", { enumerable: true, get: () => (reads++, sketches) });
  return { def: { ...def, model: watched }, solved: () => reads };
}

const across = (def: Definition, values: Readonly<Record<string, kernel.ParamValue>> = {}) => {
  const { min, max } = kernel.localBounds(kernel.resolveGeometry(def, values));
  return max[0] - min[0];
};

it("solves a type's model a few times for a sheet, however many of its parts the sheet draws", () => {
  const parts = 40;
  const m = twoLevels("boxes-once");
  m.ok({ type: "save_part_types", label: "Made-up units", types: [{ typeId: "unit", definition: unit({ symbol: [] }) }] });
  for (let i = 0; i < parts; i++) m.ok({ type: "place_part", partId: `u-${i}`, typeId: "unit", levelId: "L1", position: { x: (i % 8) * 4000, y: Math.floor(i / 8) * 4000 } });
  m.ok({ type: "create_view", viewId: "plan", name: "Plan", viewType: "floor_plan", crop: { min: { x: -3000, y: -3000 }, max: { x: 32_000, y: 20_000 } }, props: { level: "Level 1", scale: 96 } });
  m.ok({ type: "create_sheet", sheetId: "sheet", number: "M-101", name: "Units" });
  m.ok({ type: "place_viewport", viewportId: "vp", sheetId: "sheet", viewId: "plan", center: { x: 400, y: 300 }, scale: 96 });
  const { def, solved } = counted(unit({ symbol: [] }));
  const head: kernel.ModelState = { ...m.head, elements: { ...m.head.elements, unit: { id: kernel.asElementId("unit"), version: 1, authoredRev: {}, kind: "part_type", definition: def } } };
  kernel.sheetProof(head, "sheet");
  // Something was drawn, and not once for each part.
  expect(solved()).toBeGreaterThan(0);
  expect(solved()).toBeLessThan(parts / 2);
});

it("answers by the values the model reads, through formulas too, and not by the ones it doesn't", () => {
  const { def, solved } = counted(unit());
  const standard = across(def);
  const once = solved();
  expect(across(def, { airflow: 9000, voltage: 460 })).toBe(standard);
  expect(solved()).toBe(once);
  // `duct_offset` is a quarter of the length: it moves although nobody gave it.
  for (const length of [4000, 6000, 4000]) {
    expect(across(def, { length })).toBeCloseTo(length, 6);
    expect(kernel.resolveGeometry(def, { length })).toEqual(kernel.resolveGeometry(unit(), { length }));
  }
  expect(across(def)).toBe(standard);
});

it("tells a value that is no number from one that isn't given", () => {
  const boxes = (def: Definition) => kernel.resolveGeometry(def, { length: Number.NaN });
  const def = unit();
  const given = kernel.resolveGeometry(def);
  expect(boxes(def)).toEqual(boxes(unit()));
  expect(boxes(def)).not.toEqual(given);
});

it("answers a changed type anew, and hands every caller a list of its own", () => {
  const def = unit();
  const first = kernel.resolveGeometry(def);
  const count = first.length;
  first.length = 0;
  expect(kernel.resolveGeometry(def)).toHaveLength(count);
  expect(across({ ...def, typeValues: { ...def.typeValues, length: 5000 } })).toBeGreaterThan(across(def));
});

it("answers anew when a shape file the model draws is loaded, and by what each model has loaded", () => {
  const base = kernel.exampleFoldingLeaves();
  const { model } = base;
  if (!model || !kernel.isPartModel3(model)) throw new Error("folding leaves have bodies");
  const ref = { fileId: "file-1", format: "gltf" as const, contentHash: "sha256:fan", mmPerUnit: 1 };
  const def: Definition = { ...base, model: { ...model, features: [...model.features, { kind: "imported", id: "fan", name: "Fan", operation: "join", body: ref, at: { x: 9000, y: 0, z: 0 } }], bodies: model.bodies.map((b) => (b.id === "second" ? { ...b, features: [...b.features, "fan"] } : b)) } };
  const fan: TriangleMesh = { positions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 10]), indices: new Uint32Array([0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3]), triangleCount: 4, bounds: { min: [0, 0, 0], max: [10, 10, 10] } };
  // The file arrives without a word, as a previewed vendor body does, and only one of the two models holds it.
  let loadedFor: string | null = null;
  const release = kernel.addImportedBodyFallback({ body: () => (loadedFor !== null && modelInForce() === loadedFor ? fan : null) });
  try {
    const widthIn = (id: string) => withModelInForce(id, () => across(def));
    const without = widthIn("one");
    expect(widthIn("two")).toBe(without);
    loadedFor = "one";
    expect(widthIn("one")).toBeGreaterThan(without + 5000);
    expect(widthIn("two")).toBe(without);
  } finally {
    release();
  }
});
