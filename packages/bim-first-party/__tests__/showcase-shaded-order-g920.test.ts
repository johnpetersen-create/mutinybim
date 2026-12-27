/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/** Showcase G-920: mats on a floor and crossed braces print shaded with the nearer surface on top. */
import { buildSheetSceneFor, buildViewScene, cameraFrame, elementsAabb, modelToPaper, sheetProof, validateModel, type Vec2, type ViewElement } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { createShowcaseDemoModel } from "../src/seed";
import { SHADED_ORDER_FLOOR, SHADED_ORDER_SHEET, SHADED_ORDER_VIEWS } from "../src/seed/showcase-shaded-order";

const model = createShowcaseDemoModel("showcase-g920");
const MATS = ["g920-mat-1", "g920-mat-2", "g920-mat-3"];

/** Whether a paper point is inside an outline. */
const inside = (outline: readonly Vec2[], at: Vec2) => {
  let odd = false;
  outline.forEach((a, i) => {
    const b = outline[(i + 1) % outline.length]!;
    if (a.y <= at.y !== b.y <= at.y && at.x < a.x + ((at.y - a.y) / (b.y - a.y)) * (b.x - a.x)) odd = !odd;
  });
  return odd;
};

it.each(SHADED_ORDER_VIEWS)("shows every mat whole on the floor in %s", (viewId) => {
  const { scene, frame } = buildViewScene(model, viewId);
  const camera = cameraFrame((model.elements[viewId] as ViewElement).props!.camera3d!);
  const greyAt = (x: number, y: number, z: number) => {
    const q = camera.project({ x, y, z });
    const at = modelToPaper(frame, { x: q.u, y: q.v });
    return scene.primitives.flatMap((p) => (p.kind === "fill" && inside(p.points, at) ? [p.grey] : [])).at(-1);
  };
  const floor = elementsAabb(model, [SHADED_ORDER_FLOOR])!;
  const bare = greyAt(floor.max.x - 300, floor.min.y + 300, floor.max.z);
  expect(bare).toBeDefined();
  const mats = new Set(MATS.flatMap((id) => {
    const { min, max } = elementsAabb(model, [id])!;
    return [0.1, 0.5, 0.9].flatMap((s) => [0.1, 0.5, 0.9].map((t) => greyAt(min.x + s * (max.x - min.x), min.y + t * (max.y - min.y), max.z)));
  }));
  expect(mats.size).toBe(1);
  expect(mats.has(bare)).toBe(false);
});

it("holds both views and the note, with nothing to fix on the sheet or in its parts", () => {
  const scene = JSON.stringify(buildSheetSceneFor(model, SHADED_ORDER_SHEET, { projectName: "Showcase" }));
  for (const text of ["G-920", "1. MT-1 TO MT-3 LIE ON THE FLOOR."]) expect(scene).toContain(text);
  expect(sheetProof(model, SHADED_ORDER_SHEET).findings).toEqual([]);
  const engine = new LintEngine();
  engine.build(model, []);
  const mine = (ids: readonly string[]) => ids.some((id) => id.startsWith("g920-") || id === SHADED_ORDER_SHEET);
  const findings = engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "issue" }, projectName: "Showcase" })
    // One finding lists every Showcase floor outside the lot, demonstration floors included.
    .filter((f) => f.rule !== "civil.setback_encroachment" && mine(f.elementIds));
  expect(findings.map((f) => `${f.rule}: ${f.message}`)).toEqual([]);
  expect(validateModel(model).filter((i) => mine(i.elementIds ?? []))).toEqual([]);
}, 60_000);
