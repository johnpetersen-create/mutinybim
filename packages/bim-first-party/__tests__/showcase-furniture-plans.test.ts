/**
 * @jest-environment node
 *
 * A-1104: one synthetic room on a new architectural plan, a plumbing plan asking for casework, and a plan with both off.
 */
import { buildViewScene, sheetProof, type ModelState, type Primitive, type ViewElement } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { FURNITURE_PLANS_SHEET, FURNITURE_PLANS_VIEWS } from "../src/seed/showcase-furniture-plans";

type Line = Extract<Primitive, { kind: "line" }>;
let model: ModelState;
beforeAll(() => {
  model = createShowcaseDemoModel("furniture-plans-showcase");
});
const lines = (viewId: string) => buildViewScene(model, viewId).scene.primitives.filter((p): p is Line => p.kind === "line");
const key = (l: Line) => JSON.stringify([l.a, l.b]);
/** The lines a plan draws beyond the same plan with both switches off. */
const added = (viewId: string) => {
  const walls = new Set(lines(FURNITURE_PLANS_VIEWS.off).map(key));
  return lines(viewId).filter((l) => !walls.has(key(l)));
};

describe("A-1104 furniture and casework in plans", () => {
  it("draws every piece on the architectural plan, only the upper cabinets dashed", () => {
    const drawn = added(FURNITURE_PLANS_VIEWS.architecture);
    expect(drawn).toHaveLength(5 * 4);
    expect(drawn.filter((l) => l.dash?.length)).toHaveLength(4);
  });
  it("draws only casework, halftone, on the plumbing plan", () => {
    const drawn = added(FURNITURE_PLANS_VIEWS.plumbing);
    expect(drawn).toHaveLength(2 * 4);
    expect(drawn.every((l) => l.tone === "halftone")).toBe(true);
    expect((model.elements[FURNITURE_PLANS_VIEWS.plumbing] as ViewElement).props?.componentFootprints).toStrictEqual({ casework: true });
  });
  it("passes the sheet proof", () => {
    expect(sheetProof(model, FURNITURE_PLANS_SHEET, { projectName: "Showcase" }).findings).toEqual([]);
  });
});
