/**
 * @jest-environment node
 *
 * Shaded views on sheets in the materials' own colors. A red and a blue panel
 * print red and blue, glass lets what is behind it through, and a gray view or
 * a black and white print keeps them as light and dark as they are.
 *
 * Fails on the previous code: every surface of one kind printed one gray.
 */
import { buildViewScene, cameraFrame, modelToPaper, sceneToSvg, VIEW_SURFACE_COLORS_FEATURE, type ModelState, type Primitive, type SheetScene, type ViewProps } from "../src";
import { surfaceGrey } from "../src/drawing/surface-ink";
import { diffSheetScenes } from "../src/drawing/sheet-impact";
import type { Log } from "./a13a-fixtures";
import { rack, rackModel, RACK_COLORS } from "./surface-color-fixture";

type Fill = Extract<Primitive, { kind: "fill" }>;
const rgb = (color: string | undefined) => [1, 3, 5].map((i) => parseInt((color ?? "#000000").slice(i, i + 2), 16)) as [number, number, number];

const set = (m: Log, props: Partial<ViewProps>, viewId = "v") => m.ok({ type: "set_view_properties", viewId, props });

/** Everything filled at a point in the model, bottom first. */
function filledAt(model: ModelState, x: number, z: number): Fill[] {
  const { scene, frame } = buildViewScene(model, "v");
  const view = model.elements["v"];
  if (view?.kind !== "view" || !view.props?.camera3d) throw new Error("no 3D view");
  const q = cameraFrame(view.props.camera3d).project({ x, y: -50, z });
  const at = modelToPaper(frame, { x: q.u, y: q.v });
  return scene.primitives.filter((p): p is Fill => {
    if (p.kind !== "fill") return false;
    let odd = false;
    p.points.forEach((a, i) => {
      const b = p.points[(i + 1) % p.points.length]!;
      if (a.y <= at.y !== b.y <= at.y && at.x < a.x + ((at.y - a.y) / (b.y - a.y)) * (b.x - a.x)) odd = !odd;
    });
    return odd;
  });
}
const top = (model: ModelState, x: number) => filledAt(model, x, 1800).at(-1)!;
const PANEL = { red: -1200, blue: 0, black: 1200 } as const;

describe("a shaded view on a sheet", () => {
  test.each(["shaded", "shaded_edges", "realistic"] as const)("%s prints each surface in its own color", (visualStyle) => {
    const m = rackModel();
    set(m, { visualStyle });
    for (const [word, x] of Object.entries(PANEL) as [keyof typeof PANEL, number][]) {
      const printed = rgb(top(m.head, x).color);
      const own = rgb(`#${RACK_COLORS[word].toString(16).padStart(6, "0")}`);
      // The same color, a little darker for the way it faces.
      const lit = printed.map((c, i) => c / own[i]!);
      expect(Math.max(...lit) - Math.min(...lit)).toBeLessThan(0.05);
      expect(lit[0]).toBeGreaterThan(0.65);
      expect(lit[0]).toBeLessThanOrEqual(1);
    }
  });

  test("glass is see-through: the panel behind it prints under it, and so do that panel's lines", () => {
    const m = rackModel();
    const [behind, glass] = filledAt(m.head, PANEL.red, 1000).slice(-2);
    expect(behind!.opacity).toBeUndefined();
    expect(rgb(behind!.color)[0]).toBeGreaterThan(rgb(behind!.color)[2]);
    expect(glass).toMatchObject({ opacity: 0.4 });
    expect(sceneToSvg(buildViewScene(m.head, "v").scene)).toContain('fill-opacity="0.4"');
    // Opaque instead, the screen hides the panel's lower edge.
    const lines = (model: ModelState) => buildViewScene(model, "v").scene.primitives.filter((p) => p.kind === "line").length;
    const type = m.head.elements["t.rack"];
    if (type?.kind !== "part_type") throw new Error("no rack type");
    const solid = { ...type, definition: { ...type.definition, materials: type.definition.materials!.map(({ opacity: _o, ...own }) => own) } };
    expect(lines(m.head)).toBeGreaterThanOrEqual(lines({ ...m.head, elements: { ...m.head.elements, "t.rack": solid } }));
    expect(filledAt({ ...m.head, elements: { ...m.head.elements, "t.rack": solid } }, PANEL.red, 1000).at(-1)!.opacity).toBeUndefined();
  });

  test("gray, by the view or by a black and white print, keeps dark things dark", () => {
    const m = rackModel();
    const color = { red: top(m.head, PANEL.red), blue: top(m.head, PANEL.blue), black: top(m.head, PANEL.black) };
    set(m, { surfaceColors: "gray" });
    const gray = { red: top(m.head, PANEL.red), blue: top(m.head, PANEL.blue), black: top(m.head, PANEL.black) };
    for (const word of ["red", "blue", "black"] as const) {
      expect(gray[word].color).toBeUndefined();
      expect(gray[word].grey).toBeCloseTo(color[word].grey, 9);
    }
    expect(gray.red.grey - gray.blue.grey).toBeGreaterThan(0.02);
    expect(gray.blue.grey - gray.black.grey).toBeGreaterThan(0.1);
    // Black lines still show on the blackest surface, and the whitest isn't bare paper.
    expect(surfaceGrey(0)).toBeGreaterThanOrEqual(0.3);
    expect(surfaceGrey(0xffffff)).toBeLessThan(0.95);
    set(m, { surfaceColors: "material" });
    expect(sceneToSvg(buildViewScene(m.head, "v").scene, { monochrome: true })).not.toMatch(/fill="#(?!([0-9a-f]{2})\1\1)[0-9a-f]{6}"/);
  });

  test("a halftone background prints paler, in its own color", () => {
    const m = rackModel();
    const full = rgb(top(m.head, PANEL.red).color);
    set(m, { discipline: "mechanical" });
    m.ok({ type: "set_view_properties", viewId: "v", props: { categoryOverrides: { generic: { halftone: true } } } });
    const pale = rgb(top(m.head, PANEL.red).color);
    pale.forEach((c, i) => expect(c).toBeGreaterThan(full[i]!));
    expect(pale[0]).toBeGreaterThan(pale[2]);
  });

  test("hidden line and wireframe views take no color, whatever the setting", () => {
    const m = rackModel();
    set(m, { surfaceColors: "material" });
    for (const visualStyle of ["hidden_line", "wireframe"] as const) {
      set(m, { visualStyle });
      expect(buildViewScene(m.head, "v").scene.primitives.some((p) => p.kind === "fill" && p.color !== undefined)).toBe(false);
    }
  });

  test("a plan fills in color too", () => {
    const m = rackModel();
    m.ok({ type: "create_view", viewId: "plan", viewType: "floor_plan", name: "Plan", props: { level: "L1" } });
    set(m, { visualStyle: "shaded_edges" }, "plan");
    const colors = (scene: SheetScene) => scene.primitives.flatMap((p) => (p.kind === "fill" && p.color ? [rgb(p.color)] : []));
    const plan = colors(buildViewScene(m.head, "plan").scene);
    expect(plan.some(([r, , b]) => r > 1.5 * b)).toBe(true);
    expect(plan.some(([r, , b]) => b > 1.5 * r)).toBe(true);
  });

  test("an older model server refuses the setting, and unknown values are refused", () => {
    const m = rackModel();
    const gray = { type: "set_view_properties", viewId: "v", props: { surfaceColors: "gray" } };
    expect(m.refused(gray, (feature) => feature !== VIEW_SURFACE_COLORS_FEATURE)).toMatch(/older version/);
    m.refused({ ...gray, props: { surfaceColors: "sepia" } });
    m.ok(gray);
  });
});

test("a screen opacity edit alone highlights the changed area of a placed sheet", () => {
  function placed(opacity?: number): ModelState {
    const materials = rack.materials!.map((item) => {
      if (item.id !== "part.screen") return item;
      const screen = { id: item.id, name: item.name, color: item.color };
      return opacity === undefined ? screen : { ...screen, opacity };
    });
    const m = rackModel({ ...rack, materials });
    m.ok({ type: "create_sheet", sheetId: "s", number: "G-1", name: "Rack" });
    m.ok({ type: "place_viewport", viewportId: "vp", sheetId: "s", viewId: "v", center: { x: 200, y: 200 } });
    return m.head;
  }
  const edit = diffSheetScenes(placed(0.4), placed(0.8), "s");
  expect(edit.changed).toBe(true);
  expect(edit.box).not.toBeNull();
  expect(diffSheetScenes(placed(), placed(1), "s").changed).toBe(false);
});
