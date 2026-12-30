/**
 * @jest-environment node
 *
 * The built-in structural graphic styles: nothing stored, a role each, widths only on a profiled view, and everything
 * else as it was.
 */
import { asElementId, asRevision, buildSheetSceneFor, buildViewScene, commandSchema, DEFAULT_SETTINGS, executeCommand, graphicStylePrintRefusal, organizationOf, withUpgradePolicy, type ModelState, type Primitive, type SheetScene } from "@permitzip/bim-kernel";
import { STRUCTURAL_GRAPHIC_STYLES, STRUCTURAL_GRAPHICS_PROFILE, STRUCTURAL_GRAPHICS_PROFILE_ID as ID } from "@permitzip/bim-pack-structural";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";

beforeAll(() => installFirstPartyAddOns());

const attempt = (model: ModelState, command: unknown, upgraded = true) =>
  withUpgradePolicy(() => upgraded, () => executeCommand(model, commandSchema.parse(command)));
function run(model: ModelState, command: unknown): ModelState {
  const r = attempt(model, command);
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}

const EMPTY: ModelState = { modelId: "gs", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const view = (graphicsProfile?: string): ModelState =>
  run(EMPTY, { type: "create_view", viewId: "v", name: "DETAIL", viewType: "detail", props: { scale: 16, discipline: "structure", graphicsProfile: graphicsProfile ?? null } });
const square = [{ x: 0, y: 0 }, { x: 500, y: 0 }, { x: 500, y: 500 }, { x: 0, y: 500 }];
const item = (m: ModelState, itemId: string, shape: string, points: ReadonlyArray<{ x: number; y: number }>, extra: Record<string, unknown> = {}) =>
  run(m, { type: "add_drawing_item", itemId, ownerId: "v", shape, points, ...extra });
const prims = (m: ModelState): readonly Primitive[] => buildViewScene(m, asElementId("v")).scene.primitives;
const widths = (m: ModelState): number[] => [...new Set(prims(m).flatMap((p) => (p.kind === "line" || p.kind === "rect" || p.kind === "circle" ? [p.widthMm as number] : [])))].sort();

describe("built-in structural graphic styles", () => {
  it("cover every role the profile measures, and are stored nowhere", () => {
    expect(STRUCTURAL_GRAPHIC_STYLES.map((s) => s.lineRole).sort()).toEqual(Object.keys(STRUCTURAL_GRAPHICS_PROFILE.roleMm).sort());
    const styles = organizationOf(EMPTY).graphicStyleById;
    for (const s of STRUCTURAL_GRAPHIC_STYLES) expect(styles.get(s.id)).toMatchObject({ builtIn: true, entry: { name: s.name, lineRole: s.lineRole } });
    const m = item(view(ID), "bar", "line", [{ x: 0, y: 0 }, { x: 900, y: 0 }], { styleRef: "struct.reinforcement" });
    expect(Object.values(m.elements).filter((e) => e.kind === "organization")).toEqual([]);
  });

  it.each(STRUCTURAL_GRAPHIC_STYLES.map((s) => [s.id, s.lineRole] as const))("%s prints its role's width", (styleRef, role) => {
    const m = item(view(ID), "ln", "line", [{ x: 0, y: 0 }, { x: 900, y: 0 }], { styleRef });
    expect(widths(m)).toEqual([STRUCTURAL_GRAPHICS_PROFILE.roleMm[role]]);
  });

  it("changes nothing on a view without a profile", () => {
    for (const s of STRUCTURAL_GRAPHIC_STYLES) {
      const styled = item(view(), "ln", "line", [{ x: 0, y: 0 }, { x: 900, y: 0 }], { styleRef: s.id });
      const plain = item(view(), "ln", "line", [{ x: 0, y: 0 }, { x: 900, y: 0 }]);
      expect(prims(styled)).toEqual(prims(plain));
    }
  });

  it("draws a region with no hatch as its outline only, and keeps a hatch the author gives", () => {
    const outline = item(view(ID), "r", "region", square, { styleRef: "struct.cut-outline" });
    expect(prims(outline).filter((p) => p.kind === "fill")).toEqual([]);
    expect(prims(outline).filter((p) => p.kind === "line")).toHaveLength(4);
    expect(widths(outline)).toEqual([0.35]);
    const hatched = item(view(ID), "r", "region", square, { styleRef: "struct.cut-outline", fill: { pattern: "earth" } });
    // An earth fill draws as the profile's band, with an outline only when the region asks for one.
    expect(widths(hatched)).toEqual([0.09]);
    const outlined = item(view(ID), "r", "region", square, { styleRef: "struct.cut-outline", fill: { pattern: "earth", boundary: true } });
    expect(widths(outlined)).toEqual([0.09, 0.35]);
  });

  it("lets a weight set on the item win", () => {
    const m = item(view(ID), "ln", "line", [{ x: 0, y: 0 }, { x: 900, y: 0 }], { styleRef: "struct.reinforcement", lineStyle: { weight: "thin" } });
    expect(widths(m)).toEqual([0.25]);
  });

  it("can't be replaced or deleted, and custom styles work beside them", () => {
    const m = view(ID);
    expect(attempt(m, { type: "create_graphic_style", styleId: "struct.cut-outline", name: "Mine", projectionPen: "thin" })).toMatchObject({ ok: false, error: { code: "already_exists" } });
    expect(attempt(m, { type: "delete_graphic_style", styleId: "struct.cut-outline" })).toMatchObject({ ok: false, error: { message: expect.stringContaining("built in") } });
    const own = item(run(m, { type: "create_graphic_style", styleId: "gs-mine", name: "Mine", projectionPen: "wide" }), "ln", "line", [{ x: 0, y: 0 }, { x: 900, y: 0 }], { styleRef: "gs-mine" });
    expect(widths(own)).toEqual([0.5]);
  });

  it("is refused while a peer can't read it", () => {
    expect(attempt(view(), { type: "add_drawing_item", itemId: "ln", ownerId: "v", shape: "line", points: [{ x: 0, y: 0 }, { x: 1, y: 0 }], styleRef: "struct.secondary" }, false).ok).toBe(false);
  });

  it("prints from a sheet, and survives a save and reload", () => {
    let m = item(view(ID), "ln", "line", [{ x: 0, y: 0 }, { x: 900, y: 0 }], { styleRef: "struct.reinforcement" });
    m = run(m, { type: "create_sheet", sheetId: "s", number: "S-1", name: "S" });
    m = run(m, { type: "place_viewport", viewportId: "vp", sheetId: "s", viewId: "v", center: { x: 300, y: 250 } });
    const reloaded = JSON.parse(JSON.stringify(m)) as ModelState;
    const scene = (model: ModelState): SheetScene => buildSheetSceneFor(model, "s", { projectName: "p" });
    expect(graphicStylePrintRefusal(scene(reloaded).graphicStyleUse)).toBeNull();
    expect(scene(reloaded).primitives).toEqual(scene(m).primitives);
    expect(widths(reloaded)).toEqual([0.5]);
  });
});
