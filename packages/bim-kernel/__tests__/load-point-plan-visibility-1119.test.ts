/**
 * @jest-environment node
 *
 * #1119: a load point's marker and designator always printed on a plan.
 * Hiding it by id (`hiddenElementIds`) or by its class (`mep.load_point`,
 * Load points) in `categoryOverrides`, on the view or on a template that
 * locks `category_overrides`, changed nothing. The plan now hides it like
 * any other element, and Visibility/Graphics lists Load points.
 */
import { DEFAULT_SETTINGS, VIEW_CATEGORIES, buildSheetSceneFor, buildViewScene, drawnCategories, builtinCategoryRegistry, elementCategoryChain, elementViewCategory, planCommit, sceneToSvg, withUpgradePolicy, type Command, type ModelState } from "../src";
import { elementSolid } from "../src/drawing/solids";
import "@permitzip/bim-pack-plumbing";

const FT = 304.8;
const IN = 25.4;
let n = 0;

function commit(model: ModelState, command: Command): ModelState {
  const d = withUpgradePolicy(() => true, () => planCommit(model, [], { idempotencyKey: `lp-1119-${++n}`, baseRevision: model.revision, actor: { id: "avery", name: "Avery", kind: "human" }, command }, () => "2026-12-17T00:00:00.000Z"));
  if (!d.ok) throw new Error(`${command.type}: ${d.error.message}`);
  return d.model;
}

/** A 3" drain on Level 1 with a floor-drain load point FD3-1 on its open start, and a plan of Level 1. */
function withLoadPoint(fitting = false): ModelState {
  let m: ModelState = { modelId: "lp-1119", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = commit(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  m = commit(m, { type: "save_connection_type", entry: { designator: "FD3", trade: "plumbing", description: "Floor drain", quantities: { dfu: 5 } } } as Command);
  m = commit(m, { type: "route_run", idPrefix: "d", levelId: "lvl-1", domain: "pipe", size: { shape: "pipe", nominalMm: 3 * IN, material: "pvc" }, elevationMm: -2 * FT, system: { id: "san", kind: "sanitary" }, points: [{ x: 0, y: 0 }, { x: 10 * FT, y: 0 }, ...(fitting ? [{ x: 14 * FT, y: 4 * FT }] : [])] } as Command);
  if (fitting) m = commit(m, { type: "disconnect_run", elementId: "d-s2", port: "start" });
  const end = fitting ? { hostId: "d-f1", port: "b" } : { hostId: "d-s1", port: "start" };
  m = commit(m, { type: "create_load_point", points: [{ ...end, connectionType: "FD3", mark: "FD3-1" }] } as Command);
  return commit(m, { type: "create_view", viewId: "v-plan", viewType: "floor_plan", name: "Plumbing plan", props: { level: "Level 1", discipline: "plumbing", scale: 48 } } as Command);
}

const svg = (m: ModelState): string => sceneToSvg(buildViewScene(m, "v-plan").scene);
const lpId = (m: ModelState): string => {
  const lp = Object.values(m.elements).find((e) => e.kind === "load_point");
  if (!lp) throw new Error("no load point");
  return lp.id;
};

const traced = (m: ModelState) => buildViewScene(m, "v-plan", [], { traceSources: true }).scene.primitives;
const hostInk = (m: ModelState) => traced(m).some(p => p.kind === "line" && p.source?.elementId === "d-s1" && !p.tone && Math.abs(p.b.x - p.a.x) > 20);

describe("#1119 a plan hides load point markers like any other element", () => {
  const m = withLoadPoint();

  it("prints the designator by default", () => {
    expect(svg(m)).toContain("FD3-1");
  });

  it.each([[48, 0], [96, 0], [48, 90], [48, -90]])("separates names at the same XY at 1:%d and %d degrees without moving a load or its rim", (scale, angle) => {
    let model = commit(m, {
      type: "route_run", idPrefix: "upper", levelId: "lvl-1", domain: "pipe", size: { shape: "pipe", nominalMm: 3 * IN, material: "pvc" },
      elevationMm: 0, system: { id: "san", kind: "sanitary" }, points: [{ x: 0, y: 0 }, { x: 10 * FT, y: 0 }],
    });
    model = commit(model, { type: "create_load_point", points: [{ hostId: "upper-s1", port: "start", connectionType: "FD3", mark: "FD3-2" }] });
    if (angle) model = commit(model, { type: "set_true_north", angleDeg: angle });
    model = commit(model, { type: "set_view_properties", viewId: "v-plan", props: { scale, viewBottomMm: -3 * FT, orientation: "true_north" } });
    const load = Object.values(model.elements).find((e) => e.kind === "load_point" && e.mark === "FD3-2");
    if (!load || load.kind !== "load_point") throw new Error("Missing upper load");
    const ids = [lpId(m), load.id];
    const names = (state: ModelState) => traced(state).flatMap(p => p.kind === "text" && p.source?.elementId && ids.includes(p.source.elementId) ? [p] : []);
    const result = names(model).sort((a, b) => a.text.localeCompare(b.text));
    expect(result.map(p => p.text)).toEqual(["FD3-1", "FD3-2"]);
    const [a, b] = result;
    expect(a!.at.x).toBeCloseTo(b!.at.x);
    expect(Math.abs(a!.at.y - b!.at.y)).toBeGreaterThanOrEqual(3);
    // The upper pipe can mask part of the lower rim. Compare each visible
    // stroke with its own control in the same view and the same geometry.
    const hide = (id: string) => commit(model, { type: "set_view_properties", viewId: "v-plan", props: { hiddenElementIds: [id] } });
    const rim = (state: ModelState, id: string) => traced(state).flatMap(p => p.kind === "line" && p.source?.elementId === id ? [[p.a, p.b]] : []);
    const hidden = hide(lpId(m));
    for (const id of ids) expect(rim(model, id).length).toBeGreaterThan(0);
    expect(rim(model, load.id)).toEqual(rim(hidden, load.id));
    expect(rim(model, lpId(m))).toEqual(rim(hide(load.id), lpId(m)));
    if (angle) {
      const ys = ids.flatMap(id => rim(model, id).flat().map(point => point.y));
      for (const label of result) {
        expect(label.at.y + 0.25 * label.size < Math.min(...ys) || label.at.y - label.size > Math.max(...ys)).toBe(true);
      }
    }
    expect(names(hidden).map(p => p.text)).toEqual(["FD3-2"]);
    expect(names(hidden)[0]!.at).toEqual(a!.at);
    expect(hidden.elements[load.id]).toEqual(load);
    expect(names(model)).toHaveLength(2);
  });

  it("hides it by id", () => {
    const hidden = commit(m, { type: "set_view_properties", viewId: "v-plan", props: { hiddenElementIds: [lpId(m)] } } as Command);
    expect(svg(hidden)).not.toContain("FD3-1");
    expect(hostInk(hidden)).toBe(true);
    expect(traced(hidden).some(p => p.source?.elementId === lpId(hidden))).toBe(false);
  });

  it("hides every load point by its class on the view", () => {
    const hidden = commit(m, { type: "set_view_properties", viewId: "v-plan", props: { categoryOverrides: { "mep.load_point": { visible: false } } } } as Command);
    expect(svg(hidden)).not.toContain("FD3-1");
  });

  it("hides every load point by the load_point view category in hiddenCategories and categoryOverrides", () => {
    expect(VIEW_CATEGORIES).toContain("load_point");
    const lp = m.elements[lpId(m)]!;
    expect(elementViewCategory(m.elements, lp)).toBe("load_point");
    expect(elementCategoryChain(m.elements, lp)).toEqual(["mep.load_point", "load_point"]);
    expect(elementSolid(m, lp, 0)?.category).toBe("load_point");

    const byHidden = commit(m, { type: "set_view_properties", viewId: "v-plan", props: { hiddenCategories: ["load_point"] } } as Command);
    expect(svg(byHidden)).not.toContain("FD3-1");
    expect(traced(byHidden).some((p) => p.source?.elementId === lpId(byHidden))).toBe(false);
    expect(hostInk(byHidden)).toBe(true);

    const byOverride = commit(m, { type: "set_view_properties", viewId: "v-plan", props: { categoryOverrides: { load_point: { visible: false } } } } as Command);
    expect(svg(byOverride)).not.toContain("FD3-1");
    expect(traced(byOverride).some((p) => p.source?.elementId === lpId(byOverride))).toBe(false);
    expect(hostInk(byOverride)).toBe(true);
  });

  it("honors load_point on a view template locking category_overrides via both hiddenCategories and categoryOverrides and on sheets", () => {
    const withSheet = commit(
      commit(m, { type: "create_sheet", sheetId: "sh-1", number: "P-101", name: "Plumbing Plan" } as Command),
      { type: "place_viewport", viewportId: "vp-1", sheetId: "sh-1", viewId: "v-plan", center: { x: 400, y: 300 } } as Command,
    );
    expect(sceneToSvg(buildSheetSceneFor(withSheet, "sh-1", { projectName: "Test" }))).toContain("FD3-1");

    const tplOverride = commit(withSheet, {
      type: "create_view_template",
      viewTemplateId: "tpl-lp-ov",
      name: "Hide load points override",
      viewTypes: ["floor_plan"],
      locks: ["category_overrides"],
      props: { categoryOverrides: { load_point: { visible: false } } },
    });
    const boundOverride = commit(tplOverride, { type: "set_view_properties", viewId: "v-plan", props: { viewTemplateId: "tpl-lp-ov" } });
    expect(svg(boundOverride)).not.toContain("FD3-1");
    expect(sceneToSvg(buildSheetSceneFor(boundOverride, "sh-1", { projectName: "Test" }))).not.toContain("FD3-1");
    expect(hostInk(boundOverride)).toBe(true);

    const tplHidden = commit(withSheet, {
      type: "create_view_template",
      viewTemplateId: "tpl-lp-hide",
      name: "Hide load points category",
      viewTypes: ["floor_plan"],
      locks: ["category_overrides"],
      props: { hiddenCategories: ["load_point"] },
    });
    const boundHidden = commit(tplHidden, { type: "set_view_properties", viewId: "v-plan", props: { viewTemplateId: "tpl-lp-hide" } });
    expect(svg(boundHidden)).not.toContain("FD3-1");
    expect(sceneToSvg(buildSheetSceneFor(boundHidden, "sh-1", { projectName: "Test" }))).not.toContain("FD3-1");
    expect(hostInk(boundHidden)).toBe(true);
  });

  it.each(["segment", "fitting"])("draws a %s load point in its own halftone without screening the pipe", (host) => {
    const initial = withLoadPoint(host === "fitting");
    const half = commit(initial, { type: "set_view_properties", viewId: "v-plan", props: {
      categoryOverrides: { "mep.load_point": { halftone: true, lineWeights: { projection: "heavy" } } },
    } });
    const prims = traced(half);
    expect(prims.find(p => p.kind === "text" && p.text === "FD3-1")).toMatchObject({ tone: "halftone", source: { elementId: lpId(half) } });
    const rim = prims.filter(p => p.kind === "line" && p.source?.elementId === lpId(half));
    expect(rim.length).toBeGreaterThan(0);
    for (const stroke of rim) expect(stroke).toMatchObject({ pen: "heavy", tone: "halftone" });
    expect(hostInk(half)).toBe(true);
  });

  it.each([true, false])("resolves the locked template's visible=%s for a fitting marker and keeps the pipe in ink", (visible) => {
    const initial = withLoadPoint(true);
    const template = commit(initial, { type: "create_view_template", viewTemplateId: "tpl", name: "Load point graphics",
      viewTypes: ["floor_plan"], locks: ["category_overrides"], props: { categoryOverrides: { "mep.load_point": { visible, halftone: true } } } });
    const bound = commit(template, { type: "set_view_properties", viewId: "v-plan", props: { viewTemplateId: "tpl" } });
    const markers = traced(bound).filter(p => p.source?.elementId === lpId(bound));
    if (visible) {
      expect(markers.some(p => p.kind === "text" && p.text === "FD3-1" && p.tone === "halftone")).toBe(true);
      expect(markers.some(p => p.kind === "line" && p.tone === "halftone")).toBe(true);
    } else {
      expect(markers).toHaveLength(0);
      expect(svg(bound)).not.toContain("FD3-1");
    }
    expect(hostInk(bound)).toBe(true);
  });

  it("lists Load points once among the categories a view can show and restyle", () => {
    const drawn = drawnCategories(builtinCategoryRegistry());
    expect(drawn.map((c) => c.id)).toContain("load_point");
    expect(drawn.filter((c) => c.label === "Load points")).toHaveLength(1);
  });
});
