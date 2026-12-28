/**
 * @jest-environment node
 *
 * Phase 3: scripted details under graphic styles. A drawing item in a detail view that names a style (`styleRef`)
 * draws through the same item painter with the style's fill, pens and pattern under the item's own choices; an item
 * that names none draws exactly as before; a missing style is never replaced by another.
 */
import {
  DEFAULT_SETTINGS,
  GRAPHIC_STYLE_DRAWN_SURFACES,
  GraphicStylePrintError,
  asRevision,
  buildSheetSceneFor,
  buildViewScene,
  canonicalJson,
  commandSchema,
  graphicStylePrintRefusal,
  planCommit,
  printSceneHash,
  sheetGraphicStyleUse,
  withGraphicStyleSurfaces,
  withUpgradePolicy,
  type ModelState,
  type Primitive,
} from "@permitzip/bim-kernel";
import { renderSheetPdf } from "../src";

const actor = { id: "avery", name: "Avery", kind: "human" as const };
let seq = 0;
function run(head: ModelState, command: unknown): ModelState {
  seq += 1;
  const parsed = commandSchema.parse(command);
  const d = withUpgradePolicy(() => true, () => planCommit(head, [], { idempotencyKey: `gsd-${seq}`, baseRevision: head.revision, actor, command: parsed }, () => "2026-12-24T00:00:00Z"));
  if (!d.ok) throw new Error(`${(command as { type: string }).type}: ${d.error.message}`);
  return d.model;
}
const META = { title: "t", modelRevision: 0, snapshotSha256: "x", renderer: "t" };

const POLY = [{ x: 0, y: 0 }, { x: 600, y: 0 }, { x: 600, y: 200 }, { x: 400, y: 200 }, { x: 400, y: 900 }, { x: 200, y: 900 }, { x: 200, y: 200 }, { x: 0, y: 200 }];
const style = (id: string, fields: Record<string, unknown>) => ({ type: "create_graphic_style", styleId: id, name: id, ...fields });

function base(): ModelState {
  let m: ModelState = { modelId: "gsd", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = run(m, { type: "create_view", viewId: "d-1", name: "Wall footing", viewType: "detail", props: { scale: 16 } });
  return m;
}
const withItems = (m: ModelState, ...items: Array<Record<string, unknown>>): ModelState => items.reduce((acc, it, i) => run(acc, { type: "add_drawing_item", itemId: `it-${i}`, ownerId: "d-1", ...it }), m);
const REGION = { shape: "region", points: POLY };
const scene = (m: ModelState, id = "d-1") => buildViewScene(m, id).scene;
const prims = (m: ModelState) => scene(m).primitives;
const lines = (m: ModelState) => prims(m).filter((p): p is Extract<Primitive, { kind: "line" }> => p.kind === "line");
const fills = (m: ModelState) => prims(m).filter((p): p is Extract<Primitive, { kind: "fill" }> => p.kind === "fill");

describe("an item with no style reference", () => {
  it("draws exactly as before, whether or not styles exist", () => {
    const plain = withItems(base(), REGION, { shape: "line", points: [{ x: 0, y: 0 }, { x: 100, y: 100 }] }, { shape: "text", points: [{ x: 50, y: 50 }], text: "NOTE" });
    const withStored = run(plain, style("gs-w", { fill: "opaque", cutPen: "heavy" }));
    expect(printSceneHash(scene(withStored), false)).toBe(printSceneHash(scene(plain), false));
    expect(scene(plain).graphicStyleUse).toBeUndefined();
  });
});

describe("a styled region", () => {
  const styledModel = (fields: Record<string, unknown>, item: Record<string, unknown> = {}) => withItems(run(base(), style("gs-x", fields)), { ...REGION, styleRef: "gs-x", ...item });

  it("opaque: a white fill under a heavy cut outline, and nothing else", () => {
    const m = styledModel({ fill: "opaque", cutPen: "heavy" });
    expect(fills(m)).toHaveLength(1);
    expect(fills(m)[0]).toMatchObject({ grey: 1 });
    const heavy = lines(m).filter((l) => l.pen === "heavy");
    expect(heavy).toHaveLength(POLY.length);
    expect(lines(m).filter((l) => l.pen !== "heavy")).toHaveLength(0);
    const all = prims(m);
    expect(all.findIndex((p) => p.kind === "fill")).toBeLessThan(all.findIndex((p) => p.kind === "line" && p.pen === "heavy"));
  });

  it("transparent: the outline only", () => {
    const m = styledModel({ fill: "transparent", cutPen: "wide" });
    expect(fills(m)).toHaveLength(0);
    expect(lines(m).filter((l) => l.pen === "wide")).toHaveLength(POLY.length);
  });

  it("hatch: white under the pattern's own lines (an existing hatch family), then the outline", () => {
    const m = styledModel({ fill: "hatch", hatch: "dots", cutPen: "heavy" });
    expect(fills(m)[0]).toMatchObject({ grey: 1 });
    const thin = lines(m).filter((l) => l.pen === "thin");
    expect(thin.length + prims(m).filter((p) => p.kind === "circle").length).toBeGreaterThan(0);
    expect(lines(m).filter((l) => l.pen === "heavy")).toHaveLength(POLY.length);
    const all = prims(m);
    const lastHatch = Math.max(...all.map((p, i) => (p.kind === "line" && p.pen === "thin" ? i : -1)));
    expect(lastHatch).toBeGreaterThan(0);
    expect(lastHatch).toBeLessThan(all.findIndex((p) => p.kind === "line" && p.pen === "heavy"));
  });

  it("solid: grey, from the style, default 0.8", () => {
    expect(fills(styledModel({ fill: "solid", grey: 0.55, cutPen: "heavy" }))[0]).toMatchObject({ grey: 0.55 });
    expect(fills(styledModel({ fill: "solid", cutPen: "heavy" }))[0]).toMatchObject({ grey: 0.8 });
  });

  it("explicit item choices win over the style", () => {
    const m = styledModel({ fill: "opaque", cutPen: "heavy", linePattern: "solid", tone: "ink" }, { lineStyle: { weight: "thin", pattern: "dashed", tone: "halftone" }, fill: { pattern: "crosshatch", spacingMm: 3 } });
    expect(lines(m).filter((l) => l.pen === "heavy")).toHaveLength(0);
    const outline = lines(m).filter((l) => l.pen === "thin" && l.tone === "halftone");
    expect(outline.length).toBeGreaterThanOrEqual(POLY.length);
    expect(outline.every((l) => l.dash !== undefined)).toBe(true);
    // The item's own fill (crosshatch) replaces the style's opaque fill: hatch lines are drawn.
    expect(lines(m).filter((l) => l.pen === "thin" && l.tone !== "halftone").length).toBeGreaterThan(5);
  });

  it("a masking region is white by definition and draws as it did, style or not", () => {
    const plain = withItems(base(), { ...REGION, fill: { pattern: "solid", masking: true } });
    const m = withItems(run(base(), style("gs-x", { fill: "hatch", hatch: "dots", cutPen: "heavy" })), { ...REGION, fill: { pattern: "solid", masking: true }, styleRef: "gs-x" });
    expect(prims(m)).toEqual(prims(plain));
  });

  it("a style that sets no fill leaves the item's own fill, with the style's pens", () => {
    const m = styledModel({ cutPen: "heavy" }, { fill: { pattern: "solid", grey: 0.4 } });
    expect(fills(m)[0]).toMatchObject({ grey: 0.4 });
    expect(lines(m).filter((l) => l.pen === "heavy")).toHaveLength(POLY.length);
  });
});

describe("styled linework", () => {
  const SHAPES: Array<[string, Record<string, unknown>]> = [
    ["line", { points: [{ x: 0, y: 0 }, { x: 500, y: 0 }] }],
    ["rect", { points: [{ x: 0, y: 0 }, { x: 400, y: 200 }] }],
    ["polyline", { points: [{ x: 0, y: 0 }, { x: 300, y: 100 }, { x: 500, y: 0 }] }],
    ["spline", { points: [{ x: 0, y: 0 }, { x: 200, y: 150 }, { x: 400, y: 0 }] }],
    ["circle", { points: [{ x: 100, y: 100 }, { x: 200, y: 100 }] }],
    ["arc", { points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 0, y: 100 }] }],
  ];
  it.each(SHAPES)("%s draws with the style's projection pen and pattern; the item's own weight wins", (shape, geom) => {
    const m0 = run(base(), style("gs-p", { projectionPen: "thin", linePattern: "dashed" }));
    const m = withItems(m0, { shape, ...geom, styleRef: "gs-p" });
    const own = withItems(m0, { shape, ...geom, styleRef: "gs-p", lineStyle: { weight: "wide" } });
    const plain = withItems(base(), { shape, ...geom });
    expect(lines(plain).length).toBeGreaterThan(0);
    expect(lines(m).length).toBe(lines(plain).length);
    expect(lines(m).every((l) => l.pen === "thin" && l.dash !== undefined)).toBe(true);
    expect(lines(own).every((l) => l.pen === "wide" && l.dash !== undefined)).toBe(true);
    expect(lines(plain).every((l) => l.dash === undefined)).toBe(true);
  });
});

describe("layering in a styled detail", () => {
  it("fills under linework, outlines over it, annotation on top, and an unstyled detail keeps its order", () => {
    let m = run(base(), style("gs-x", { fill: "opaque", cutPen: "heavy" }));
    m = withItems(m, { shape: "cloud", points: [{ x: 100, y: 300 }, { x: 500, y: 700 }] }, { shape: "line", points: [{ x: -100, y: 100 }, { x: 700, y: 100 }], lineStyle: { weight: "thin" } }, { ...REGION, styleRef: "gs-x" });
    const all = prims(m);
    const fillAt = all.findIndex((p) => p.kind === "fill" && p.grey === 1);
    const thinLine = all.findIndex((p) => p.kind === "line" && p.pen === "thin");
    const heavyAt = all.findIndex((p) => p.kind === "line" && p.pen === "heavy");
    const textAt = all.findIndex((p) => p.kind === "line" && p.pen === "medium");
    expect(fillAt).toBeLessThan(thinLine);
    expect(thinLine).toBeLessThan(heavyAt);
    expect(heavyAt).toBeLessThan(textAt);
    // Two regions of one style keep their own outlines: a shared edge is drawn, not inferred away.
    const two = withItems(run(base(), style("gs-x", { fill: "opaque", cutPen: "heavy" })), { shape: "region", points: [{ x: 0, y: 0 }, { x: 600, y: 0 }, { x: 600, y: 200 }, { x: 0, y: 200 }], styleRef: "gs-x" }, { shape: "region", points: [{ x: 200, y: 200 }, { x: 400, y: 200 }, { x: 400, y: 900 }, { x: 200, y: 900 }], styleRef: "gs-x" });
    expect(lines(two).filter((l) => l.pen === "heavy")).toHaveLength(8);
    const unstyled = withItems(base(), { shape: "cloud", points: [{ x: 1, y: 1 }, { x: 300, y: 300 }] }, REGION, { shape: "line", points: [{ x: 0, y: 0 }, { x: 10, y: 10 }] });
    const kinds = prims(unstyled).map((p) => p.kind);
    expect(kinds.indexOf("line")).toBeLessThan(kinds.indexOf("fill"));
  });
});

describe("a missing style reference", () => {
  it("draws as an unstyled item, is reported, and is never replaced by another style", () => {
    const plain = withItems(base(), REGION);
    let m = run(base(), style("gs-other", { fill: "opaque", cutPen: "heavy" }));
    // An item can't be written with a dangling reference through commands, so a deleted style is the realistic way to get one.
    m = withItems(m, { ...REGION, styleRef: "gs-other" });
    const dangling = { ...m, elements: Object.fromEntries(Object.entries(m.elements).filter(([id]) => id !== "gs-other")) } as ModelState;
    expect(prims(dangling)).toEqual(prims(plain));
  });
});

describe("print and issue", () => {
  function sheetWith(m: ModelState): ModelState {
    m = run(m, { type: "create_sheet", sheetId: "sh-1", number: "S-1", name: "Details" });
    return run(m, { type: "place_viewport", viewportId: "vp-1", sheetId: "sh-1", viewId: "d-1", center: { x: 200, y: 150 }, scale: 16 });
  }
  const sc = (m: ModelState) => buildSheetSceneFor(m, "sh-1", { projectName: "t" });

  it("authorizes exactly the shapes this phase draws", () => {
    expect([...GRAPHIC_STYLE_DRAWN_SURFACES].sort()).toEqual(["item:detail:arc", "item:detail:circle", "item:detail:line", "item:detail:polyline", "item:detail:rect", "item:detail:region", "item:detail:spline", "view_set:section"]);
  });

  it("prints and issues a styled region and styled linework", async () => {
    const m = sheetWith(withItems(run(run(base(), style("gs-r", { fill: "opaque", cutPen: "heavy" })), style("gs-l", { projectionPen: "thin" })), { ...REGION, styleRef: "gs-r" }, { shape: "line", points: [{ x: 0, y: 0 }, { x: 10, y: 10 }], styleRef: "gs-l" }));
    expect(sc(m).graphicStyleUse).toEqual({ refs: 2, problems: [], surfaces: ["item:detail:line", "item:detail:region"] });
    expect((await renderSheetPdf(sc(m), META)).bytes.length).toBeGreaterThan(1000);
  });

  it("refuses a style that sets a field the item can't draw, in words", async () => {
    // fill on a polyline; projectionPen on a region.
    const a = sheetWith(withItems(run(base(), style("gs-bad", { fill: "opaque", projectionPen: "thin" })), { shape: "polyline", points: [{ x: 0, y: 0 }, { x: 5, y: 5 }], styleRef: "gs-bad" }, { ...REGION, styleRef: "gs-bad" }));
    const use = sc(a).graphicStyleUse;
    expect(use?.problems.join(" ")).toMatch(/sets fill, which a polyline in a detail drawing can't draw/);
    expect(use?.problems.join(" ")).toMatch(/sets projectionPen, which a region in a detail drawing can't draw/);
    await expect(renderSheetPdf(sc(a), META)).rejects.toBeInstanceOf(GraphicStylePrintError);
  });

  it("refuses an unresolved reference", async () => {
    const m = sheetWith(withItems(run(base(), style("gs-r", { fill: "opaque" })), { ...REGION, styleRef: "gs-r" }));
    const dangling = { ...m, elements: Object.fromEntries(Object.entries(m.elements).filter(([id]) => id !== "gs-r")) } as ModelState;
    expect(sc(dangling).graphicStyleUse?.problems.join(" ")).toMatch(/names style gs-r, which does not exist/);
    await expect(renderSheetPdf(sc(dangling), META)).rejects.toBeInstanceOf(GraphicStylePrintError);
  });

  it("refuses an item surface this phase doesn't draw, even beside a drawn one", () => {
    const m = sheetWith(withItems(run(base(), style("gs-r", { fill: "opaque" })), { ...REGION, styleRef: "gs-r" }));
    // A styled line on the sheet itself (paper space) and a detail component are not drawn by any painter yet.
    const onSheet = { ...m, elements: { ...m.elements, "it-sheet": { ...(m.elements["it-0"] as object), id: "it-sheet", ownerId: "sh-1", shape: "line", points: [{ x: 1, y: 1 }, { x: 9, y: 9 }], styleRef: "gs-r" } } } as unknown as ModelState;
    expect(sheetGraphicStyleUse(onSheet, "sh-1")?.surfaces).toEqual(["item:detail:region", "item:sheet:line"]);
    expect(graphicStylePrintRefusal(sc(onSheet).graphicStyleUse)).toMatch(/item:sheet:line/);
    const comp = { ...m, elements: { ...m.elements, "it-c": { ...(m.elements["it-0"] as object), id: "it-c", shape: "component", points: [{ x: 1, y: 1 }], styleRef: "gs-r" } } } as unknown as ModelState;
    expect(graphicStylePrintRefusal(sc(comp).graphicStyleUse)).toMatch(/item:detail:component/);
    // Drawing every surface at once is a test-only override; it does not exist as a build setting.
    expect(withGraphicStyleSurfaces(["item:sheet:line", "item:detail:region", "item:detail:component"], () => graphicStylePrintRefusal(sc(onSheet).graphicStyleUse))).toBeNull();
  });
});

describe("native, editable geometry", () => {
  it("keeps the reference through save and reopen, modification and copy, and draws the same", () => {
    let m = withItems(run(base(), style("gs-r", { fill: "opaque", cutPen: "heavy" })), { ...REGION, styleRef: "gs-r" });
    const reopened = JSON.parse(canonicalJson(m)) as ModelState;
    expect(printSceneHash(scene(reopened), false)).toBe(printSceneHash(scene(m), false));
    m = run(m, { type: "update_drawing_item", itemId: "it-0", points: POLY.map((p) => ({ x: p.x + 50, y: p.y })) });
    expect((m.elements["it-0"] as { styleRef?: string; shape: string }).styleRef).toBe("gs-r");
    expect((m.elements["it-0"] as { shape: string }).shape).toBe("region");
    m = run(m, { type: "create_view", viewId: "d-2", name: "Copy", viewType: "detail", props: { scale: 16 } });
    const copied = run(m, { type: "copy_drawing_items", itemIds: ["it-0"], toOwnerId: "d-2", idPrefix: "cp" });
    expect((copied.elements["cp-it-0"] as { styleRef?: string }).styleRef).toBe("gs-r");
    expect(buildViewScene(copied, "d-2").scene.primitives.filter((p) => p.kind === "line" && p.pen === "heavy")).toHaveLength(POLY.length);
    const dup = run(copied, { type: "duplicate_view", viewId: "d-1", newViewId: "d-3", name: "Dup" });
    const dupItems = Object.values(dup.elements).filter((e) => e.kind === "drawing_item" && (e as { ownerId: string }).ownerId === "d-3");
    expect(dupItems.every((e) => (e as { styleRef?: string }).styleRef === "gs-r")).toBe(true);
  });
});
