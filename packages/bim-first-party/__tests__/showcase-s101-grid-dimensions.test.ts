/**
 * @jest-environment node
 *
 * #1239: S-101 (Foundation & Level 1 Column Plan) dimensions its grid lines
 * the way a framing plan is dimensioned: bay strings just inside the grid
 * bubbles, outside the structure, numbers along the top and letters down the
 * left, the numbers with their overall dimension one string further out. The seed
 * sends the same edit as documents.autoDimension.
 */
import { buildSheetSceneFor, buildViewScene, dimensionLabels, dimensionValues, documentIndex, modelToPaper, type DrawingItem, type GridLine, type ModelState } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";

const VIEW = "view-struct-fnd";

const grid = (m: ModelState, id: string): GridLine => {
  const g = m.elements[id];
  if (g?.kind !== "grid") throw new Error(`no ${id}`);
  return g;
};

describe("S-101 grid dimensions (#1239)", () => {
  const showcase = createShowcaseDemoModel("showcase-s101-grid-dims");
  const view = showcase.elements[VIEW];
  if (view?.kind !== "view") throw new Error("no S-101 plan");
  const items = new Map<string, DrawingItem>((documentIndex(showcase).itemsByOwner.get(VIEW) ?? []).map((i) => [i.id, i]));
  const values = (id: string) => {
    const item = items.get(id);
    if (!item) throw new Error(`no ${id}`);
    return dimensionValues(showcase, view, item);
  };

  it("measures the bays between grids 1-4 and A-C, and the 1-4 overall, following the grid lines", () => {
    const xs = ["grid-1", "grid-2", "grid-3", "grid-4"].map((id) => grid(showcase, id).start.x);
    const ys = ["grid-a", "grid-b", "grid-c"].map((id) => grid(showcase, id).start.y);
    expect(values("dim-s101-grid-1-4-chain")).toEqual(xs.slice(1).map((x, i) => expect.closeTo(x - (xs[i] ?? 0), 3)));
    expect(values("dim-s101-grid-1-4-overall")).toEqual([expect.closeTo((xs[3] ?? 0) - (xs[0] ?? 0), 3)]);
    expect(values("dim-s101-grid-a-c-chain")).toEqual(ys.slice(1).map((y, i) => expect.closeTo(y - (ys[i] ?? 0), 3)));
    // The letters' overall would print on the grid B section head, so S-101 leaves it off.
    expect(items.has("dim-s101-grid-a-c-overall")).toBe(false);
    expect(items.get("dim-s101-grid-1-4-chain")?.dim?.refs?.map((r) => r && `${r.elementId}:${r.anchor}`)).toEqual(["grid-1:end", "grid-2:end", "grid-3:end", "grid-4:end"]);
    expect(items.get("dim-s101-grid-a-c-chain")?.dim?.refs?.map((r) => r && `${r.elementId}:${r.anchor}`)).toEqual(["grid-a:start", "grid-b:start", "grid-c:start"]);
  });

  it("prints the strings between the bubbles and the structure, the top overall further out", () => {
    const { scene, frame } = buildViewScene(showcase, VIEW);
    const texts = scene.primitives.flatMap((p) => (p.kind === "text" ? [p] : []));
    const wordsOf = (id: string) => {
      const item = items.get(id);
      if (!item) throw new Error(`no ${id}`);
      const words = dimensionLabels(showcase, view, item);
      return words.map((w) => {
        const t = texts.find((p) => p.text === w);
        if (!t) throw new Error(`${id} did not print ${w}`);
        return t.at;
      });
    };
    const bubbles = scene.primitives.flatMap((p) => (p.kind === "circle" && Math.abs(p.r - 4.2) < 0.01 ? [p.at] : []));
    const north = modelToPaper(frame, grid(showcase, "grid-c").start).y;
    const west = modelToPaper(frame, grid(showcase, "grid-1").start).x;
    const topInner = Math.max(...bubbles.filter((b) => b.y < north - 10).map((b) => b.y)) + 4.2;
    const leftInner = Math.max(...bubbles.filter((b) => b.x < west - 10).map((b) => b.x)) + 4.2;

    const bays = wordsOf("dim-s101-grid-1-4-chain");
    const [overall] = wordsOf("dim-s101-grid-1-4-overall");
    for (const t of [...bays, overall]) {
      expect(t && t.y - 2.4).toBeGreaterThan(topInner);
      expect(t?.y).toBeLessThan(north);
    }
    const pad = showcase.elements["ftg-1c"];
    if (pad?.kind !== "component") throw new Error("no north pad");
    const edge = modelToPaper(frame, { x: pad.position.x, y: pad.position.y + pad.size.y / 2 });
    for (const t of bays) {
      expect(t.y - (overall?.y ?? 0)).toBeCloseTo(6.35, 3);
      // The dimension line is 1.2 mm below its label. Clear the footing by at least 1 mm on paper.
      expect(t.y + 1.2).toBeLessThan(edge.y - 1);
    }

    const rows = wordsOf("dim-s101-grid-a-c-chain");
    for (const t of rows) {
      expect(t.x).toBeGreaterThan(leftInner);
      expect(t.x).toBeLessThan(west);
    }
  });

  it("hides the architectural CAD grid labels on S-101 without changing the underlay", () => {
    const hasCadLabel = (model: ModelState) => buildViewScene(model, VIEW).scene.primitives.some((p) => p.kind === "text" && p.text === "GRID A");
    expect(hasCadLabel(showcase)).toBe(false);
    const plan = showcase.elements[VIEW];
    if (plan?.kind !== "view") throw new Error("no plan");
    expect(hasCadLabel({ ...showcase, elements: { ...showcase.elements, [VIEW]: { ...plan, props: { ...plan.props, hiddenElementIds: [] } } } })).toBe(true);
  });

  it("S-101 prints them", () => {
    const sheet = buildSheetSceneFor(showcase, "sheet-s101", { projectName: "Showcase" });
    const words = sheet.primitives.flatMap((p) => (p.kind === "text" ? [p.text] : []));
    const { scene } = buildViewScene(showcase, VIEW);
    const viewWords = scene.primitives.flatMap((p) => (p.kind === "text" && /^\d+'-[\d ]+(\/\d+)?"$/.test(p.text) ? [p.text] : []));
    expect(viewWords.length).toBeGreaterThanOrEqual(6);
    for (const w of viewWords) expect(words).toContain(w);
  });
});
