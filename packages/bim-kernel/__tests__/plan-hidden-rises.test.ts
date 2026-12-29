import {
  DEFAULT_SETTINGS,
  buildSheetSceneFor,
  buildViewScene,
  executeCommand,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type Primitive,
} from "../src";

const planScale = 48;

function commit(model: ModelState, command: Command) {
  const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
  if (!result.ok) throw new Error(result.error.message);
  return { ...result.model, revision: (model.revision + 1) as ModelState["revision"] };
}

// A two metre run turns upward, or a four metre straight run has a top takeoff at its midpoint.
function plan(tee: boolean, domain: "pipe" | "duct") {
  const route = {
    type: "route_run", levelId: "L1", riseStyle: "vertical", ...(
      domain === "pipe"
        ? { domain, size: { shape: "pipe", nominalMm: 25.4, material: "copper" }, system: { id: "sys", kind: "domestic_hot_water", name: "Water" } } as const
        : { domain, size: { shape: "round", diameter: 150 }, system: { id: "sys", kind: "supply_air", name: "Air" } } as const
    ),
  } as const;
  let m: ModelState = { modelId: "rise-end", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = commit(m, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  m = commit(m, { ...route, idPrefix: "main", elevationMm: 900, points: tee
    ? [{ x: 1000, y: 3000 }, { x: 5000, y: 3000 }]
    : [{ x: 1000, y: 3000 }, { x: 3000, y: 3000 }, { x: 3000, y: 3000, elevationMm: 2300 }] });
  if (tee) {
    m = commit(m, { ...route, idPrefix: "branch", elevationMm: 2300,
      from: { kind: "run_branch", segmentId: "main-s1", face: "top" },
      points: [{ x: 3000, y: 3000 }, { x: 3000, y: 5600 }] });
  }
  m = commit(m, { type: "create_view", viewId: "plan", name: "Floor", viewType: "floor_plan",
    crop: { min: { x: 0, y: 0 }, max: { x: 6000, y: 6000 } },
    props: { level: "Level 1", scale: planScale, detailLevel: "coarse", visualStyle: "wireframe", showLineCodes: false, symbolScale: 0.75 } });
  m = commit(m, { type: "create_sheet", sheetId: "sheet", number: "M-101", name: "Floor" });
  m = commit(m, { type: "place_viewport", viewportId: "vp", sheetId: "sheet", viewId: "plan", center: { x: 300, y: 250 } });
  return m;
}

function ink(prims: readonly Primitive[]) {
  return prims.filter((p): p is Extract<Primitive, { kind: "line" }> => p.kind === "line" && Math.abs(p.a.y - p.b.y) < 0.001 && Math.abs(p.a.x - p.b.x) > 20)
    .reduce((length, p) => length + Math.abs(p.a.x - p.b.x), 0);
}

describe("a hidden rise leaves the visible centreline intact", () => {
  it.each([["pipe", false], ["pipe", true], ["duct", false], ["duct", true]] as const)("draws %s, hosted: %s", (domain, tee) => {
    const base = plan(tee, domain);
    const ids = Object.values(base.elements).filter(el => el.kind === "run_fitting" || (el.kind === "run_segment" && el.id !== "main-s1")).map(el => el.id);
    const hidden = commit(base, { type: "set_view_properties", viewId: "plan", props: { hiddenElementIds: ids } });
    const visibleInk = ink(buildViewScene(base, "plan").scene.primitives);
    const full = (tee ? 4000 : 2000) / planScale;
    const gap = (tee ? 2 : 1) * 1.5 * 0.75;
    expect(visibleInk).toBeCloseTo(full - gap, 4);
    expect(ink(buildViewScene(hidden, "plan").scene.primitives)).toBeCloseTo(full, 4);
    const sheetInk = (model: ModelState) => ink(buildSheetSceneFor(model, "sheet", { projectName: "Rises" }).primitives);
    expect(sheetInk(hidden) - sheetInk(base)).toBeCloseTo(gap, 4);
    const restored = commit(hidden, { type: "set_view_properties", viewId: "plan", props: { hiddenElementIds: [] } });
    expect(ink(buildViewScene(restored, "plan").scene.primitives)).toBeCloseTo(visibleInk, 4);
  });
});
