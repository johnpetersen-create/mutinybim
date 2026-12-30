/**
 * @jest-environment node
 *
 * Phase 2A print and issue safety: this build stores graphic styles but does not draw them yet, so a sheet that
 * names a style, or names one that doesn't exist, is refused at print and issue rather than printed in its old look.
 * Sheets that name no style are untouched.
 */
import { MeshCache } from "@permitzip/bim-geometry";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  GRAPHIC_STYLE_DRAWN_SURFACES,
  itemSurface,
  viewSetSurface,
  withGraphicStyleSurfaces,
  GraphicStylePrintError,
  ORGANIZATION_PARTITION,
  asElementId,
  buildSheetSceneFor,
  elementValues,
  setPartMeshProvider,
  sheetGraphicStyleUse,
  sheetPrintHash,
  type BimElement,
  type ModelState,
} from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { copyOfShowcase } from "@permitzip/bim-first-party/seed";
import { captureSnapshot, renderSheetPdf } from "../src";
import { renderSheetPdfWith } from "../src/pdf-core";

const org = (id: string, entry: unknown) => ({ id: asElementId(id), version: 1, authoredRev: {}, partition: ORGANIZATION_PARTITION, kind: "organization", entry }) as unknown as BimElement;
const META = { title: "t", modelRevision: 0, snapshotSha256: "x", renderer: "t" };

describe("print and issue safety for graphic styles", () => {
  let model: ModelState;
  let sheetId: string;
  let viewId: string;
  afterAll(() => setPartMeshProvider(null));
  beforeAll(async () => {
    installFirstPartyAddOns();
    setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));
    model = copyOfShowcase("gs-print");
    const vp = elementValues(model.elements).find((e) => e.kind === "viewport" && !e.deleted && model.elements[e.viewId]?.kind === "view") as unknown as { sheetId: string; viewId: string };
    sheetId = vp.sheetId;
    viewId = vp.viewId;
  });
  const withStyles = (extra: Record<string, BimElement>): ModelState => ({
    ...model,
    elements: {
      ...model.elements,
      "gs-a": org("gs-a", { type: "graphic_style", name: "A", fill: "opaque" }),
      "gss-a": org("gss-a", { type: "graphic_style_set", name: "S", version: 1, bindings: [{ match: { classIds: ["struct.wall"] }, styleId: "gs-a" }] }),
      ...extra,
    } as ModelState["elements"],
  });
  const viewType = () => (model.elements[viewId] as unknown as { viewType: string }).viewType
  const view = () => model.elements[viewId] as unknown as { props?: Record<string, unknown> };
  const namingSet = (setId: string, m: ModelState): ModelState => ({ ...m, elements: { ...m.elements, [viewId]: { ...view(), props: { ...view().props, graphicStyleSetId: setId } } } as ModelState["elements"] });
  const scene = (m: ModelState) => buildSheetSceneFor(m, sheetId, { projectName: "t" });

  it("leaves a sheet that names no style exactly as it was: no marker, same print hash, still prints", async () => {
    const plain = scene(model);
    expect(plain.graphicStyleUse).toBeUndefined();
    expect(sheetGraphicStyleUse(model, sheetId)).toBeNull();
    // Stored styles that nothing names change nothing either.
    const stored = withStyles({});
    expect(scene(stored).graphicStyleUse).toBeUndefined();
    expect(sheetPrintHash(stored, sheetId)).toBe(sheetPrintHash(model, sheetId));
    const pdf = await renderSheetPdf(plain, META);
    expect(pdf.bytes.length).toBeGreaterThan(1000);
  });

  it("refuses to print or issue a sheet whose view names a style set while styles are not drawn", async () => {
    // Phase 3: the section painter and the detail item painter (see graphic-style-detail.test.ts for its shapes) read
    // styles. Every other view type and item surface is still refused.
    expect(GRAPHIC_STYLE_DRAWN_SURFACES.filter((x) => x.startsWith("view_set:"))).toEqual(["view_set:section"]);
    expect(GRAPHIC_STYLE_DRAWN_SURFACES.filter((x) => x.startsWith("item:")).every((x) => x.startsWith("item:detail:"))).toBe(true);
    expect(viewType()).not.toBe("section");
    const m = namingSet("gss-a", withStyles({}));
    expect(scene(m).graphicStyleUse).toEqual({ refs: 1, problems: [], surfaces: [viewSetSurface(viewType())] });
    await expect(renderSheetPdf(scene(m), META)).rejects.toBeInstanceOf(GraphicStylePrintError);
    await expect(renderSheetPdf(scene(m), META)).rejects.toThrow(/stores but does not draw yet \(view_set:/);
    await expect(renderSheetPdfWith(scene(m), META, null)).rejects.toBeInstanceOf(GraphicStylePrintError);
  });

  it("names the missing set or style when a reference points at nothing", async () => {
    const noSet = namingSet("gss-gone", withStyles({}));
    expect(scene(noSet).graphicStyleUse?.problems[0]).toMatch(/gss-gone, which does not exist/);
    await expect(renderSheetPdf(scene(noSet), META)).rejects.toThrow(/can't be found/);
    const dangling = namingSet("gss-d", withStyles({ "gss-d": org("gss-d", { type: "graphic_style_set", name: "D", version: 1, bindings: [{ match: { classIds: ["x"] }, styleId: "gs-gone" }] }) }));
    expect(scene(dangling).graphicStyleUse?.problems[0]).toMatch(/binds style gs-gone/);
    await expect(renderSheetPdf(scene(dangling), META)).rejects.toBeInstanceOf(GraphicStylePrintError);
  });

  it("also catches a style named by a drawing item on the sheet", async () => {
    const item = { id: asElementId("gs-item"), version: 1, authoredRev: {}, kind: "drawing_item", ownerId: asElementId(sheetId), shape: "line", points: [{ x: 10, y: 10 }, { x: 50, y: 10 }], styleRef: "gs-a" } as unknown as BimElement;
    const m = withStyles({ "gs-item": item });
    expect(scene(m).graphicStyleUse).toEqual({ refs: 1, problems: [], surfaces: [itemSurface("sheet", "line")] });
    await expect(renderSheetPdf(scene(m), META)).rejects.toBeInstanceOf(GraphicStylePrintError);
    const gone = withStyles({ "gs-item": { ...item, styleRef: "gs-nope" } as unknown as BimElement });
    expect(scene(gone).graphicStyleUse?.problems[0]).toMatch(/gs-nope, which does not exist/);
  });

  it("judges each painter separately: a drawn view surface does not authorize an undrawn item surface, and the reverse", async () => {
    const item = { id: asElementId("gs-item"), version: 1, authoredRev: {}, kind: "drawing_item", ownerId: asElementId(sheetId), shape: "line", points: [{ x: 10, y: 10 }, { x: 50, y: 10 }], styleRef: "gs-a" } as unknown as BimElement;
    const mixed = namingSet("gss-a", withStyles({ "gs-item": item }));
    const v = viewSetSurface(viewType());
    const i = itemSurface("sheet", "line");
    expect(scene(mixed).graphicStyleUse?.surfaces).toEqual([i, v].sort());
    // Only the model painter declared: the sheet item is still undrawn.
    await withGraphicStyleSurfaces([v], async () => {
      await expect(renderSheetPdf(scene(mixed), META)).rejects.toThrow(new RegExp(`\\(${i}\\)`));
    });
    // Only the item painter declared: the view set is still undrawn.
    await withGraphicStyleSurfaces([i], async () => {
      await expect(renderSheetPdf(scene(mixed), META)).rejects.toThrow(/view_set:/);
    });
    // Both declared: prints.
    await withGraphicStyleSurfaces([i, v], async () => {
      expect((await renderSheetPdf(scene(mixed), META)).bytes.length).toBeGreaterThan(1000);
    });
    // A different view type or shape is a different surface.
    await withGraphicStyleSurfaces([viewSetSurface("some_other_view"), itemSurface("sheet", "rect"), itemSurface("detail", "line")], async () => {
      await expect(renderSheetPdf(scene(mixed), META)).rejects.toBeInstanceOf(GraphicStylePrintError);
    });
    // An unresolved reference is refused even when its surface is drawn.
    const dangling = namingSet("gss-gone", withStyles({}));
    await withGraphicStyleSurfaces([v], async () => {
      await expect(renderSheetPdf(scene(dangling), META)).rejects.toThrow(/can't be found/);
    });
  });

  it("does not reach into a sheet that shows none of the styled views", () => {
    const other = elementValues(model.elements).find((e) => e.kind === "sheet" && !e.deleted && e.id !== sheetId && !elementValues(model.elements).some((v) => v.kind === "viewport" && v.sheetId === e.id && v.viewId === viewId));
    expect(other).toBeDefined();
    const m = namingSet("gss-a", withStyles({}));
    expect(sheetGraphicStyleUse(m, other!.id)).toBeNull();
  });

  it("keeps styles and references in an issue snapshot, the same bytes every time", async () => {
    const m = namingSet("gss-a", withStyles({}));
    const dir = await mkdtemp(path.join(tmpdir(), "gs-snap-"));
    try {
      const a = await captureSnapshot(dir, m);
      const b = await captureSnapshot(dir, m);
      expect(b.sha256).toBe(a.sha256);
      const text = await readFile(a.file, "utf8");
      const back = JSON.parse(text) as ModelState;
      expect((back.elements["gss-a"] as unknown as { entry: { bindings: unknown[] } }).entry.bindings).toHaveLength(1);
      expect((back.elements[viewId] as unknown as { props: { graphicStyleSetId: string } }).props.graphicStyleSetId).toBe("gss-a");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
