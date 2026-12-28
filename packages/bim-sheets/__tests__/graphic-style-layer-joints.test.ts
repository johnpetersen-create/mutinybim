/**
 * @jest-environment node
 *
 * Phase 5B-2 Slice 0 characterization: a section that carries BOTH a graphic style set (this branch) and the wall
 * layer joints (upstream). It records what the combination draws today, so later phases cannot disturb either.
 */
import { buildViewScene, paperToModel, ORGANIZATION_PARTITION, asElementId, type BimElement, type ModelState, type Primitive, type Vec2, type ViewElement } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { twoLevels, type Log } from "../../bim-kernel/__tests__/a13a-fixtures";

const org = (id: string, entry: unknown) => ({ id: asElementId(id), version: 1, authoredRev: {}, partition: ORGANIZATION_PARTITION, kind: "organization", entry }) as unknown as BimElement;
const MATERIAL = { type: "material", category: "masonry", color: "#999999" } as const;

function layeredWall(): Log {
  const m = twoLevels("style-joints");
  for (const w of ["brick", "cavity", "block"]) m.ok({ type: "save_catalog_entry", entry: { ...MATERIAL, id: `project.${w}`, name: w } });
  m.ok({ type: "save_catalog_entry", entry: { type: "material_layer_set", id: "project.cavity_wall", name: "cavity", layers: [100, 50, 150].map((thicknessMm, i) => ({ materialId: ["project.brick", "project.cavity", "project.block"][i], thicknessMm })) } });
  m.ok({ type: "create_elements", idPrefix: "w", kind: "wall", levelId: "L1", points: [{ x: 0, y: 0 }, { x: 6000, y: 0 }], closed: false, size: { thicknessMm: 300, heightMm: 3000 } });
  m.ok({ type: "set_element_values", elementIds: ["w-1"], values: { "material.layer_set": "project.cavity_wall", "material.exterior_side": "left" } });
  m.ok({ type: "create_view", viewId: "cut", name: "Cut", viewType: "section", crop: { min: { x: 0, y: -500 }, max: { x: 2000, y: 3500 } }, props: { scale: 20, detailLevel: "fine", section: { start: { x: 3000, y: -1000 }, end: { x: 3000, y: 1000 }, direction: 1, depthMm: 500 } } });
  return m;
}

function styled(model: ModelState, classIds: readonly string[]): ModelState {
  const els: Record<string, BimElement> = {
    ...(model.elements as Record<string, BimElement>),
    "gs-x": org("gs-x", { type: "graphic_style", name: "X", fill: "opaque", cutPen: "heavy" }),
    "gss-x": org("gss-x", { type: "graphic_style_set", name: "S", version: 1, bindings: [{ match: { classIds: [...classIds] }, styleId: "gs-x" }] }),
  };
  els.cut = { ...els.cut, props: { ...(els.cut as ViewElement).props, graphicStyleSetId: "gss-x" } } as unknown as BimElement;
  return { ...model, elements: els as ModelState["elements"] };
}

const scene = (m: ModelState) => withModelStatePacks(m, () => buildViewScene(m, "cut"));
/** Thin undashed vertical joints inside the wall, with their draw order. */
function joints(m: ModelState): Array<{ at: number; order: number }> {
  const { scene: s, frame } = scene(m);
  return s.primitives.flatMap((p: Primitive, order) => {
    if (p.kind !== "line" || p.pen !== "thin" || p.dash) return [];
    const [a, b] = [paperToModel(frame, p.a), paperToModel(frame, p.b)] as [Vec2, Vec2];
    return Math.abs(a.x - b.x) < 0.01 && a.x > 850 && a.x < 1150 ? [{ at: Math.round(a.x), order }] : [];
  });
}

describe("styled section combined with wall layer joints", () => {
  it("unstyled: the layer joints are drawn (the upstream behavior this branch must not disturb)", () => {
    expect(joints(layeredWall().head).map((j) => j.at)).toEqual([1050, 1000]);
  });

  it("a style set that does not bind the wall changes nothing, joints included", () => {
    const m = layeredWall().head;
    expect(scene(styled(m, ["nothing.here"])).scene.primitives).toEqual(scene(m).scene.primitives);
  });

  it("a style set that binds the wall keeps every joint, at the same place, drawn after the styled fill", () => {
    const m = layeredWall().head;
    const classes = Object.values(m.elements).filter((e) => e.kind === "wall").map((e) => (e as { kind: string }).kind);
    expect(classes).toEqual(["wall"]);
    const before = joints(m);
    const bound = styled(m, ["arch.wall", "struct.wall"]);
    const after = joints(bound);
    expect(after.map((j) => j.at)).toEqual(before.map((j) => j.at));
    // The styled wall's fill is moved under the section's linework (index 0); the unstyled one sits among it (index 6).
    const firstFill = (mm: ModelState) => scene(mm).scene.primitives.findIndex((p) => p.kind === "fill");
    expect(firstFill(m)).toBeGreaterThan(0);
    expect(firstFill(bound)).toBe(0);
    for (const j of after) expect(j.order).toBeGreaterThan(firstFill(bound)); // so the opaque fill never hides a joint
    expect(scene(bound).scene.primitives).toHaveLength(scene(m).scene.primitives.length); // nothing added or lost
  });
});
