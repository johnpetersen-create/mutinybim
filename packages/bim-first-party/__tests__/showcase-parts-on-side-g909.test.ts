/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * Showcase G-909: parts laid on their side keep their own shape. The L unit's
 * section shows its L, not its box; the pipe in its open corner, inside the
 * box but clear of the unit, is not reported as a clash.
 */
import { buildSheetSceneFor, buildViewPickIndex, elementsAabb, lyingMesh, pickAt, placedGeometry, sheetProof, validateModel, type ModelState, type PartInstance, type PartTypeElement, type ViewElement } from "@permitzip/bim-kernel";
import { LintEngine, DEFAULT_LINT_CONFIG } from "@permitzip/bim-lint";
import { createShowcaseDemoModel } from "../src/seed";
import { PARTS_ON_SIDE_SECTION_VIEW, PARTS_ON_SIDE_SHEET, PARTS_ON_SIDE_X0, PARTS_ON_SIDE_Y0 } from "../src/seed/showcase-parts-on-side";

const model: ModelState = createShowcaseDemoModel("showcase-g909");

it("draws the L unit on its side as its L: its solid holds the L's area along its length, not its box's", () => {
  const part = model.elements["g909-l-unit"] as PartInstance;
  const [lying, ...more] = placedGeometry(model.elements[part.typeId] as PartTypeElement, part);
  expect(more).toEqual([]);
  if (lying?.kind !== "lying_extrusion") throw new Error(`expected a lying extrusion, got ${lying?.kind}`);
  const mesh = lyingMesh(lying);
  expect(mesh.exact).toBe(true);
  let volume = 0;
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const [a, b, c] = [mesh.indices[t]!, mesh.indices[t + 1]!, mesh.indices[t + 2]!].map((i) => [mesh.positions[3 * i]!, mesh.positions[3 * i + 1]!, mesh.positions[3 * i + 2]!]) as [number[], number[], number[]];
    volume += (a[0]! * (b[1]! * c[2]! - b[2]! * c[1]!) - a[1]! * (b[0]! * c[2]! - b[2]! * c[0]!) + a[2]! * (b[0]! * c[1]! - b[1]! * c[0]!)) / 6;
  }
  // The L: a 600 x 150 foot and a 450 x 150 upstand above it, 2 m long; its box would be 600 x 600 x 2000.
  expect(volume).toBeCloseTo((600 * 150 + 450 * 150) * 2000, -3);
  const box = elementsAabb(model, ["g909-l-unit"])!;
  expect([box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z].map(Math.round)).toEqual([2000, 600, 600]);
});

it("reports no clash for the pipe in the L's open corner", () => {
  const engine = new LintEngine();
  engine.build(model, []);
  const findings = engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "issue" } }).filter((f) => f.rule.startsWith("clash") && f.elementIds.some((id) => id.startsWith("g909-")));
  expect(findings).toEqual([]);
});

it("picks each part where G-909's section cuts it", () => {
  const index = buildViewPickIndex(model, model.elements[PARTS_ON_SIDE_SECTION_VIEW] as ViewElement);
  // Drawing frame: u along the cut from its start (800 mm south of the L's point), v the height above Level 1.
  const at = (y: number, z: number) => pickAt(index, { x: y + 800, y: z }, 1);
  expect(at(0, 75)).toEqual(["g909-l-unit"]); // its foot
  expect(at(225, 500)).toEqual(["g909-l-unit"]); // its upstand
  // A notched section is a mesh, and picking reads a mesh by its box, like any other: its open corner still picks it.
  expect(at(0, 400)).toEqual(expect.arrayContaining(["g909-pipe-s1"])); // the pipe in the corner
  expect(at(1500, 90)).toEqual(["g909-sleeper-1"]);
  // SL-2 turned 30°, its point at y 3500: the cut is 1600 mm back along it, so 800 mm south of its point.
  expect(at(3500 - 800, 90)).toEqual(["g909-sleeper-2"]);
});

it("holds the plan, the section and the note on G-909, its labels clear", () => {
  const scene = JSON.stringify(buildSheetSceneFor(model, PARTS_ON_SIDE_SHEET, { projectName: "Showcase" }));
  for (const text of ["G-909", "PARTS ON THEIR SIDE", "g909-pipe-s1"]) expect(scene).toContain(text);
  expect(sheetProof(model, PARTS_ON_SIDE_SHEET, { labelsOnly: true }).findings.filter((f) => f.kind === "collision")).toEqual([]);
});

it("adds no model problems: no lint finding on any G-909 element or the sheet, and nothing invalid", () => {
  const engine = new LintEngine();
  engine.build(model, []);
  const g909 = (ids: readonly string[]) => ids.some((id) => id.startsWith("g909-") || id === PARTS_ON_SIDE_SHEET);
  const findings = engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "issue" }, projectName: "Showcase" }).filter((f) => g909(f.elementIds));
  expect(findings.map((f) => `${f.rule}: ${f.message}`)).toEqual([]);
  expect(validateModel(model).filter((i) => g909(i.elementIds ?? []))).toEqual([]);
});

it("sits near the rest of the Showcase and keeps clear of it", () => {
  const near = (p: { x: number; y: number } | undefined) => !!p && typeof p.x === "number" && p.x > PARTS_ON_SIDE_X0 - 3000 && p.x < PARTS_ON_SIDE_X0 + 7000 && p.y > PARTS_ON_SIDE_Y0 - 3000 && p.y < PARTS_ON_SIDE_Y0 + 7000;
  const others = Object.values(model.elements).filter((el) => {
    if (el.id.startsWith("g909-")) return false;
    const r = el as { position?: { x: number; y: number }; outline?: readonly { x: number; y: number }[]; start?: { x: number; y: number }; end?: { x: number; y: number } };
    return [r.position, r.start, r.end, ...(r.outline ?? [])].some(near);
  });
  expect(others.map((el) => el.id)).toEqual([]);
  // Beside the S-505 footings and the M-212 rooftop units, not tens of metres out.
  expect(PARTS_ON_SIDE_X0).toBeGreaterThan(330_000);
  expect(PARTS_ON_SIDE_X0).toBeLessThan(440_000);
  expect(PARTS_ON_SIDE_Y0).toBeLessThan(400_000);
});
