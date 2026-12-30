/**
 * @jest-environment node
 *
 * Phase 2B: the model-derived section painter reads graphic styles. A style set reaches only the elements whose own
 * identity it binds; everything else in the section keeps exactly the drawing it had; explicit overrides still win; and
 * only what the section painter really draws may print or issue.
 */
import { MeshCache } from "@permitzip/bim-geometry";
import { setPartMeshProvider } from "@permitzip/bim-kernel";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import {
  GraphicStylePrintError,
  ORGANIZATION_PARTITION,
  asElementId,
  buildSheetSceneFor,
  buildViewScene,
  elementValues,
  printSceneHash,
  sectionStyleGaps,
  type BimElement,
  type ModelState,
  type Primitive,
  type ViewElement,
} from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { copyOfShowcase } from "@permitzip/bim-first-party/seed";
import { renderSheetPdf } from "../src";

const org = (id: string, entry: unknown) => ({ id: asElementId(id), version: 1, authoredRev: {}, partition: ORGANIZATION_PARTITION, kind: "organization", entry }) as unknown as BimElement;
const STRUCT = ["struct.wall", "struct.stem_wall", "struct.footing", "struct.footing_pad", "struct.pile_cap", "struct.floor_deck", "struct.roof_deck", "struct.pedestal"];
const META = { title: "t", modelRevision: 0, snapshotSha256: "x", renderer: "t" };

let base: ModelState;
beforeAll(() => {
  installFirstPartyAddOns();
  base = copyOfShowcase("gs-section");
});

function styled(model: ModelState, viewIds: readonly string[], style: Record<string, unknown>, classIds: readonly string[] = STRUCT, extra: Record<string, BimElement> = {}): ModelState {
  const els: Record<string, BimElement> = {
    ...(model.elements as Record<string, BimElement>),
    "gs-x": org("gs-x", { type: "graphic_style", name: "X", ...style }),
    "gss-x": org("gss-x", { type: "graphic_style_set", name: "S", version: 1, bindings: [{ match: { classIds: [...classIds] }, styleId: "gs-x" }] }),
    ...extra,
  };
  for (const id of viewIds) els[id] = { ...els[id], props: { ...(els[id] as ViewElement).props, graphicStyleSetId: "gss-x" } } as unknown as BimElement;
  return { ...model, elements: els as ModelState["elements"] };
}
const scene = (m: ModelState, id: string) => buildViewScene(m, id).scene;
const key = (p: Primitive) => JSON.stringify(p);
const multiset = (ps: readonly Primitive[]) => {
  const m = new Map<string, number>();
  for (const p of ps) m.set(key(p), (m.get(key(p)) ?? 0) + 1);
  return m;
};
/** What an element contributes to a scene: the primitives that exist only because it is there. */
function ownPrims(m: ModelState, viewId: string, id: string, whole: ReadonlyMap<string, number>): Array<[string, number]> {
  const gone = multiset(scene(without(m, viewId, id), viewId).primitives);
  return [...whole].filter(([k, n]) => n > (gone.get(k) ?? 0)).map(([k, n]) => [k, n - (gone.get(k) ?? 0)] as [string, number]);
}
/** A copy of the model with one element left out of one view (the view's own hidden-element list). */
const without = (m: ModelState, viewId: string, id: string): ModelState => ({ ...m, elements: { ...m.elements, [viewId]: { ...m.elements[viewId], props: { ...(m.elements[viewId] as ViewElement).props, hiddenElementIds: [id] } } } as ModelState["elements"] });
const SEC_EW = "view-sec-ew";
const FOOTING_SECTION = "view-s531-section";

jest.setTimeout(900_000);

describe("opt-in and isolation", () => {
  it("a set that binds nothing in the view changes no section, and no other view type changes at all", () => {
    const views = elementValues(base.elements).filter((e) => e.kind === "view" && !e.deleted) as ViewElement[];
    const sample = [...views.filter((v) => v.viewType === "section").slice(0, 10), ...views.filter((v) => v.viewType !== "section").slice(0, 12)];
    const nothing = styled(base, sample.map((v) => v.id), { fill: "opaque", cutPen: "heavy" }, ["nothing.here"]);
    const bound = styled(base, sample.map((v) => v.id), { fill: "opaque", cutPen: "heavy" });
    for (const v of sample) {
      const h0 = printSceneHash(scene(base, v.id), false);
      expect(printSceneHash(scene(nothing, v.id), false)).toBe(h0);
      // Structural bindings restyle sections only: a plan, 3D view or elevation that names the same set is not drawn differently.
      if (v.viewType !== "section") expect(printSceneHash(scene(bound, v.id), false)).toBe(h0);
    }
  });

  it("styles structural walls, footings and slabs and leaves every unstyled element's own drawing in place", () => {
    const after = styled(base, [SEC_EW], { fill: "opaque", cutPen: "heavy" });
    const beforeSet = multiset(scene(base, SEC_EW).primitives);
    const post = multiset(scene(after, SEC_EW).primitives);
    expect(printSceneHash(scene(after, SEC_EW), false)).not.toBe(printSceneHash(scene(base, SEC_EW), false));
    // Whatever an unstyled element contributes (what disappears when it is deleted) must still be drawn, untouched.
    const view = base.elements[SEC_EW] as ViewElement;
    const pool = elementValues(base.elements).filter((e) => {
      const c = (e as { classId?: string }).classId ?? "";
      return !(e as { deleted?: boolean }).deleted && !STRUCT.includes(c) && (e.kind === "wall" || e.kind === "run_segment" || e.kind === "ceiling" || e.kind === "column" || e.kind === "beam" || e.kind === "slab");
    });
    // Walk each kind until a few of its elements are really in this section (most of the model's elements are elsewhere).
    const perKind = new Map<string, number>();
    const scanned = new Map<string, number>();
    let checked = 0;
    const kinds = new Set<string>();
    for (const el of pool) {
      const kk = `${el.kind}:${(el as { classId?: string }).classId ?? ""}`;
      if ((perKind.get(kk) ?? 0) >= 3 || (scanned.get(kk) ?? 0) >= 60) continue;
      scanned.set(kk, (scanned.get(kk) ?? 0) + 1);
      const own = ownPrims(base, SEC_EW, el.id, beforeSet);
      if (own.length === 0) continue;
      perKind.set(kk, (perKind.get(kk) ?? 0) + 1);
      checked++;
      kinds.add(kk);
      for (const [k, n] of own) expect(post.get(k) ?? 0).toBeGreaterThanOrEqual(n);
    }
    expect(checked).toBeGreaterThanOrEqual(4);
    expect([...kinds].some((k) => k.startsWith("wall:arch."))).toBe(true);
    void view;
  });

  it("architectural concrete walls are not restyled by a structural set, and are when their own class is bound", () => {
    const whole = multiset(scene(base, SEC_EW).primitives);
    const archWall = elementValues(base.elements).filter((e) => e.kind === "wall" && !(e as { deleted?: boolean }).deleted && (e as { classId?: string }).classId === "arch.wall").find((e) => ownPrims(base, SEC_EW, e.id, whole).length > 0);
    expect(archWall).toBeDefined();
    const h = (m: ModelState) => printSceneHash(scene(m, SEC_EW), false);
    const structOnly = styled(base, [SEC_EW], { fill: "opaque", cutPen: "heavy" });
    const withArch = styled(base, [SEC_EW], { fill: "opaque", cutPen: "heavy" }, [...STRUCT, "arch.wall"]);
    const baseOwn = ownPrims(base, SEC_EW, archWall!.id, whole);
    expect(baseOwn.length).toBeGreaterThan(0);
    const structAll = multiset(scene(structOnly, SEC_EW).primitives);
    for (const [k, n] of baseOwn) expect(structAll.get(k) ?? 0).toBeGreaterThanOrEqual(n);
    expect(h(withArch)).not.toBe(h(structOnly));
  });
});

describe("fill modes, outline and overrides", () => {
  const fillsOf = (m: ModelState, id = FOOTING_SECTION) => scene(m, id).primitives.filter((p) => p.kind === "fill");
  const baseFills = () => fillsOf(base);
  const lines = (m: ModelState, id = FOOTING_SECTION) => scene(m, id).primitives.filter((p) => p.kind === "line") as Array<Extract<Primitive, { kind: "line" }>>;

  it("traces each deferred section fill and its outline to the cut element", () => {
    const model = styled(base, [FOOTING_SECTION], { fill: "solid", grey: 0.326, cutPen: "heavy" });
    const { primitives } = buildViewScene(model, FOOTING_SECTION, [], { traceSources: true }).scene;
    const fills = primitives.filter((p) => p.kind === "fill" && p.grey === 0.326);
    const edges = primitives.filter((p) => p.kind === "line" && p.pen === "heavy");
    expect(fills).toHaveLength(4);
    const owners = new Set(fills.map((p) => p.source?.elementId));
    expect(owners.has(undefined)).toBe(false);
    expect(owners.size).toBeGreaterThan(1);
    expect(new Set(edges.map((p) => p.source?.elementId))).toEqual(owners);
  });

  it("opaque is white with a heavy outline, drawn after every styled fill so the outline is whole", () => {
    const m = styled(base, [FOOTING_SECTION], { fill: "opaque", cutPen: "heavy" });
    const prims = scene(m, FOOTING_SECTION).primitives;
    const baseKeys = multiset(scene(base, FOOTING_SECTION).primitives);
    const styledWhites = prims.map((p, i) => ({ p, i })).filter((x) => x.p.kind === "fill" && (x.p as { grey: number }).grey === 1 && !baseKeys.has(key(x.p)));
    expect(styledWhites.length).toBe(4);
    const heavy = prims.map((p, i) => ({ p, i })).filter((x) => x.p.kind === "line" && (x.p as { pen: string }).pen === "heavy");
    expect(heavy.length).toBe(16);
    expect(Math.min(...heavy.map((x) => x.i))).toBeGreaterThan(Math.max(...styledWhites.map((x) => x.i)));
    // Every white interior is bounded by heavy lines on all its sides: the outline is complete.
    for (const { p } of styledWhites) {
      const pts = (p as unknown as { points: Array<{ x: number; y: number }> }).points;
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i] as { x: number; y: number };
        const b = pts[(i + 1) % pts.length] as { x: number; y: number };
        const covered = heavy.some(({ p: l }) => {
          const ln = l as Extract<Primitive, { kind: "line" }>;
          const on = (q: { x: number; y: number }) => Math.abs((ln.b.x - ln.a.x) * (q.y - ln.a.y) - (ln.b.y - ln.a.y) * (q.x - ln.a.x)) < 0.05 * Math.hypot(ln.b.x - ln.a.x, ln.b.y - ln.a.y);
          return on(a) && on(b);
        });
        expect(covered).toBe(true);
      }
    }
  });

  it("keeps the interface between a wall and its footing: the same style never merges outlines", () => {
    const heavy = (m: ModelState) => lines(m).filter((l) => l.pen === "heavy");
    const len = (m: ModelState) => heavy(m).reduce((t, l) => t + Math.hypot(l.b.x - l.a.x, l.b.y - l.a.y), 0);
    const one = styled(base, [FOOTING_SECTION], { fill: "opaque", cutPen: "heavy" });
    const two = styled(base, [FOOTING_SECTION], { fill: "opaque", cutPen: "heavy" }, ["struct.stem_wall"], {
      "gs-y": org("gs-y", { type: "graphic_style", name: "Y", fill: "opaque", cutPen: "heavy" }),
    });
    const split = { ...two, elements: { ...two.elements, "gss-x": org("gss-x", { type: "graphic_style_set", name: "S", version: 1, bindings: [{ match: { classIds: ["struct.stem_wall"] }, styleId: "gs-x" }, { match: { classIds: ["struct.footing", "struct.footing_pad"] }, styleId: "gs-y" }] }) } };
    // Two identical styles and one shared style draw the same outlines: style equality says nothing about construction.
    expect(len(one)).toBeCloseTo(len(split), 3);
    expect(heavy(one).length).toBe(heavy(split).length);
    // Each element is a closed outline of its own: every edge of every white piece, including a wall's base where it
    // rests on its footing, is covered end to end by one heavy line (a merged joint would have removed that stretch).
    const baseKeys = multiset(scene(base, FOOTING_SECTION).primitives);
    const pieces = scene(one, FOOTING_SECTION).primitives.filter((p) => p.kind === "fill" && (p as { grey: number }).grey === 1 && !baseKeys.has(key(p)));
    expect(pieces.length).toBe(4);
    for (const piece of pieces) {
      const pts = (piece as unknown as { points: Array<{ x: number; y: number }> }).points;
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i] as { x: number; y: number };
        const b = pts[(i + 1) % pts.length] as { x: number; y: number };
        const spans = heavy(one).some((l) => {
          const d = { x: l.b.x - l.a.x, y: l.b.y - l.a.y };
          const n = Math.hypot(d.x, d.y);
          const along = (q: { x: number; y: number }) => ((q.x - l.a.x) * d.x + (q.y - l.a.y) * d.y) / n;
          const off = (q: { x: number; y: number }) => Math.abs((q.x - l.a.x) * d.y - (q.y - l.a.y) * d.x) / n;
          return off(a) < 0.05 && off(b) < 0.05 && Math.min(along(a), along(b)) > -0.05 && Math.max(along(a), along(b)) < n + 0.05;
        });
        expect(spans).toBe(true);
      }
    }
  });

  it("a background underlay is drawn under a styled section's opaque fill, and stays where it was in an unstyled one", () => {
    const view = FOOTING_SECTION;
    const level = elementValues(base.elements).find((e) => e.kind === "level") as { id: string };
    const segments: Array<[number, number, number, number, number]> = [];
    for (let x = -20000; x <= 20000; x += 250) segments.push([x, -3000, x, 6000, 0]);
    for (let y = -3000; y <= 6000; y += 250) segments.push([-20000, y, 20000, y, 0]);
    const underlay = { id: "ul-grid", kind: "drawing_underlay", version: 1, authoredRev: {}, partition: (base.elements[view] as { partition: unknown }).partition, levelId: level.id, source: { kind: "dxf", name: "grid.dxf" }, calibration: { sourceOrigin: { x: 0, y: 0 }, modelOrigin: { x: 0, y: 0 }, mmPerUnit: 1, rotationDeg: 0, method: "stated_scale" }, placement: { kind: "view_plane", viewId: view }, displayMode: "background", viewOnlyId: view, vectors: { layers: [{ name: "GRID", color: "#888888" }], segments, bounds: { minX: -20000, minY: -3000, maxX: 20000, maxY: 6000 } } };
    const withUnderlay = (m: ModelState) => ({ ...m, elements: { ...m.elements, "ul-grid": underlay } }) as unknown as ModelState;
    const plain = withUnderlay(base);
    const dressed = withUnderlay(styled(base, [view], { fill: "opaque", cutPen: "heavy" }));
    const inside = (pt: { x: number; y: number }, poly: Array<{ x: number; y: number }>) => { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const a = poly[i] as { x: number; y: number }; const b = poly[j] as { x: number; y: number }; if ((a.y > pt.y) !== (b.y > pt.y) && pt.x < ((b.x - a.x) * (pt.y - a.y)) / (b.y - a.y) + a.x) c = !c; } return c; };
    const baseKeys = multiset(scene(plain, view).primitives);
    const prims = scene(dressed, view).primitives;
    const whites = prims.map((p, i) => ({ p, i })).filter((x) => x.p.kind === "fill" && (x.p as { grey: number }).grey === 1 && !baseKeys.has(key(x.p)));
    expect(whites.length).toBeGreaterThan(0);
    const grid = prims.map((p, i) => ({ p, i })).filter((x) => x.p.kind === "line" && (x.p as { pen: string }).pen === "thin" && (x.p as { tone?: string }).tone !== undefined && baseKeys.has(key(x.p)));
    let crossings = 0;
    for (const { p: l, i } of grid) {
      const ln = l as Extract<Primitive, { kind: "line" }>;
      const mid = { x: (ln.a.x + ln.b.x) / 2, y: (ln.a.y + ln.b.y) / 2 };
      for (const w of whites) if (inside(mid, (w.p as unknown as { points: Array<{ x: number; y: number }> }).points)) { crossings++; expect(i).toBeLessThan(w.i); }
    }
    expect(crossings).toBeGreaterThan(0);
    // Not moving anything in an unstyled view, or one whose set binds nothing, is held by the no-binding hash test above and the baseline.
  });

  it("transparent draws the outline and no fill; solid draws grey; hatch draws white and the pattern's lines", () => {
    const tr = styled(base, [FOOTING_SECTION], { fill: "transparent", cutPen: "heavy" });
    const so = styled(base, [FOOTING_SECTION], { fill: "solid", grey: 0.5, cutPen: "heavy" });
    const ha = styled(base, [FOOTING_SECTION], { fill: "hatch", hatch: "dots", cutPen: "heavy" });
    const op = styled(base, [FOOTING_SECTION], { fill: "opaque", cutPen: "heavy" });
    const whites = (m: ModelState) => fillsOf(m).filter((p) => (p as { grey: number }).grey === 1).length;
    const b = whites(base);
    expect(whites(tr)).toBe(b);
    expect(whites(op)).toBe(b + 4);
    expect(whites(ha)).toBe(b + 4);
    expect(fillsOf(tr).length).toBeLessThan(baseFills().length);
    expect(fillsOf(so).filter((p) => (p as { grey: number }).grey === 0.5).length).toBe(4);
    const dotted = lines(ha).filter((l) => l.pen === "thin" && l.dash);
    expect(dotted.length).toBeGreaterThan(lines(base).filter((l) => l.pen === "thin" && l.dash).length + 20);
    expect(lines(op).filter((l) => l.pen === "thin" && l.dash).length).toBe(lines(base).filter((l) => l.pen === "thin" && l.dash).length);
    for (const m of [tr, so, ha, op]) expect(lines(m).filter((l) => l.pen === "heavy").length).toBe(16);
  });

  it("a style that sets only pens keeps the element's own fill and takes the style's outline", () => {
    const m = styled(base, [FOOTING_SECTION], { cutPen: "medium" });
    expect(fillsOf(m).length).toBe(baseFills().length);
    expect(lines(m).filter((l) => l.pen === "heavy").length).toBe(0);
    expect(lines(m).filter((l) => l.pen === "medium").length).toBeGreaterThanOrEqual(lines(base).filter((l) => l.pen === "medium").length + 8);
  });

  it("an explicit per-class line weight beats the style's pen, and an explicit halftone beats the style's tone-free look", () => {
    const m = styled(base, [FOOTING_SECTION], { fill: "opaque", cutPen: "heavy" });
    const over = { ...m, elements: { ...m.elements, [FOOTING_SECTION]: { ...m.elements[FOOTING_SECTION], props: { ...(m.elements[FOOTING_SECTION] as ViewElement).props, categoryOverrides: { "struct.stem_wall": { lineWeights: { cut: "thin" } }, "struct.footing": { lineWeights: { cut: "thin" } }, "struct.footing_pad": { lineWeights: { cut: "thin" } } } } } } as ModelState["elements"] };
    const heavyBefore = lines(m).filter((l) => l.pen === "heavy").length;
    const heavyOver = lines(over as ModelState).filter((l) => l.pen === "heavy").length;
    expect(heavyBefore).toBe(16);
    expect(heavyOver).toBe(0);
    expect(lines(over as ModelState).filter((l) => l.pen === "thin").length).toBeGreaterThanOrEqual(16);
    // The fill is still the style's.
    expect(fillsOf(over as ModelState).some((p) => (p as { grey: number }).grey === 1)).toBe(true);
  });

  it("a style set named by a view template reaches a bound section, and the view's own set beats the template's", () => {
    const tpl = { id: asElementId("tpl-x"), version: 1, authoredRev: {}, kind: "view_template", name: "T", viewTypes: ["section"], locks: ["detail_level"], props: { graphicStyleSetId: "gss-x" } } as unknown as BimElement;
    const withTpl = styled(base, [], { fill: "opaque", cutPen: "heavy" }, STRUCT, { "tpl-x": tpl });
    const bound = { ...withTpl, elements: { ...withTpl.elements, [FOOTING_SECTION]: { ...withTpl.elements[FOOTING_SECTION], props: { ...(withTpl.elements[FOOTING_SECTION] as ViewElement).props, viewTemplateId: "tpl-x" } } } } as unknown as ModelState;
    expect(printSceneHash(scene(bound, FOOTING_SECTION), false)).toBe(printSceneHash(scene(styled(base, [FOOTING_SECTION], { fill: "opaque", cutPen: "heavy" }), FOOTING_SECTION), false));
  });
});

describe("print and issue", () => {
  const sheetOf = (m: ModelState, viewId: string) => {
    const vp = elementValues(m.elements).find((e) => e.kind === "viewport" && !e.deleted && e.viewId === viewId) as unknown as { sheetId: string } | undefined;
    return vp?.sheetId;
  };
  const sheetId = () => {
    const s = sheetOf(base, SEC_EW) ?? sheetOf(base, FOOTING_SECTION);
    return s as string;
  };
  const sheetScene = (m: ModelState) => buildSheetSceneFor(m, sheetId(), { projectName: "t" });
  const secView = () => (sheetOf(base, SEC_EW) ? SEC_EW : FOOTING_SECTION);

  it("a styled section prints; a style that sets a field the section can't draw does not", async () => {
    const ok = styled(base, [secView()], { fill: "opaque", cutPen: "heavy", projectionPen: "thin" });
    expect(sheetScene(ok).graphicStyleUse).toEqual({ refs: 1, problems: [], surfaces: ["view_set:section"] });
    expect((await renderSheetPdf(sheetScene(ok), META)).bytes.length).toBeGreaterThan(1000);
    for (const field of [{ tone: "halftone" }, { linePattern: "dashed" }]) {
      const bad = styled(base, [secView()], { fill: "opaque", cutPen: "heavy", ...field });
      expect(sheetScene(bad).graphicStyleUse?.problems.join(" ")).toMatch(/can't draw yet/);
      await expect(renderSheetPdf(sheetScene(bad), META)).rejects.toBeInstanceOf(GraphicStylePrintError);
    }
  });

  it("an unresolved reference still blocks a section sheet", async () => {
    const m = styled(base, [secView()], { fill: "opaque" });
    const dangling = { ...m, elements: { ...m.elements, [secView()]: { ...m.elements[secView()], props: { ...(m.elements[secView()] as ViewElement).props, graphicStyleSetId: "gss-gone" } } } } as ModelState;
    await expect(renderSheetPdf(sheetScene(dangling), META)).rejects.toThrow(/can't be found/);
  });

  it("the section surface does not authorize another view type or a scripted-detail item on the same sheet", async () => {
    const m = styled(base, [secView()], { fill: "opaque", cutPen: "heavy" });
    const item = { id: asElementId("gs-item"), version: 1, authoredRev: {}, kind: "drawing_item", ownerId: asElementId(sheetId()), shape: "line", points: [{ x: 10, y: 10 }, { x: 50, y: 10 }], styleRef: "gs-x" } as unknown as BimElement;
    const mixed = { ...m, elements: { ...m.elements, "gs-item": item } } as ModelState;
    expect(sheetScene(mixed).graphicStyleUse?.surfaces).toEqual(["item:sheet:line", "view_set:section"]);
    await expect(renderSheetPdf(sheetScene(mixed), META)).rejects.toThrow(/item:sheet:line/);
    const plan = elementValues(base.elements).find((e) => e.kind === "view" && !e.deleted && e.viewType === "floor_plan" && sheetOf(base, e.id)) as ViewElement | undefined;
    if (plan) {
      const p = styled(base, [plan.id], { fill: "opaque", cutPen: "heavy" });
      setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));
      try {
        await expect(renderSheetPdf(buildSheetSceneFor(p, sheetOf(base, plan.id) as string, { projectName: "t" }), META)).rejects.toThrow(/view_set:floor_plan/);
      } finally {
        setPartMeshProvider(null);
      }
    }
  });

  it("an element bound to a style that the section draws another way blocks printing instead of printing unstyled", () => {
    // Bind every class present: whatever the section draws with its own graphics shows up as a gap.
    const classes = [...new Set(elementValues(base.elements).map((e) => (e as { classId?: string }).classId).filter((c): c is string => typeof c === "string"))];
    let gapSeen = false;
    for (const v of elementValues(base.elements).filter((e) => e.kind === "view" && !e.deleted && e.viewType === "section") as ViewElement[]) {
      const m = styled(base, [v.id], { fill: "opaque", cutPen: "heavy" }, classes);
      if (sectionStyleGaps(m, m.elements[v.id] as ViewElement).length > 0) gapSeen = true;
    }
    expect(gapSeen).toBe(true);
    // The structural set alone leaves no gap in the structural sections.
    for (const id of [FOOTING_SECTION, "view-s505-section", "view-struct-sec-ew"]) {
      const m = styled(base, [id], { fill: "opaque", cutPen: "heavy" });
      expect(sectionStyleGaps(m, m.elements[id] as ViewElement)).toEqual([]);
    }
  });
});
