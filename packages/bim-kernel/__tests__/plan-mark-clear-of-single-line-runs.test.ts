/**
 * @jest-environment node
 *
 * A plan draws small pipes as a single line. A part's automatic mark keeps
 * off those lines when it has a clear spot, as it keeps off double-line runs
 * that mask it: a storm line passing a manhole must not strike through the
 * manhole's mark.
 * Fails before: the mark placer only saw double-line runs, so a pipe drawn
 * through the mark's first choice of spot printed over the mark.
 */
import { planTagRunOffset } from "../src/drawing/views";
import {
  DEFAULT_SETTINGS,
  withUpgradePolicy,
  buildViewScene,
  executeCommand,
  modelToPaper,
  paperTextWidth,
  paperToModel,
  planAutoPartMarks,
  type Command,
  type ModelState,
  type PartTypeDefinition,
  type Primitive,
  type RunSize,
  type Vec2,
} from "../src";

import { PartLabelIndex } from "../src/drawing/runs";

const IN = 25.4;
/** 1/8" = 1'-0": model mm per paper mm. */
const SCALE = 96;
const HALF = 600;
const PIPE: RunSize = { shape: "pipe", nominalMm: 2 * IN, material: "pex" };
const CW = { id: "sys-cw", kind: "domestic_cold_water" as const, name: "DCW 1" };

const MANHOLE: PartTypeDefinition = {
  familyName: "Manhole",
  typeName: "test",
  category: "plumbing_fixture",
  typeParams: [],
  typeValues: {},
  instanceParams: [],
  connectors: [],
  geometry: [{ kind: "box", center: [0, 0, 0], size: [2 * HALF, 2 * HALF, 300] }],
  symbol: [{ kind: "rect", center: [0, 0], size: [2 * HALF, 2 * HALF] }],
  tagFields: ["mark"],
  source: { kind: "builtin", libraryVersion: "test" },
};

function apply(model: ModelState, commands: readonly Command[]): ModelState {
  let m = model;
  for (const command of commands) {
    const res = withUpgradePolicy(() => true, () => executeCommand(m, command));
    if (!res.ok) throw new Error(`${command.type}: ${res.error.message}`);
    m = { ...res.model, revision: (m.revision + 1) as ModelState["revision"] };
  }
  return m;
}

type Box = { readonly min: Vec2; readonly max: Vec2 };
type Text = Extract<Primitive, { kind: "text" }>;

/** The paper box a printed text's letters cover (paper y down). */
function textBox(p: Text): Box {
  const w = paperTextWidth(p.text, p.size);
  const left = p.anchor === "start" ? p.at.x : p.anchor === "end" ? p.at.x - w : p.at.x - w / 2;
  return { min: { x: left, y: p.at.y - p.size }, max: { x: left + w, y: p.at.y } };
}

/** Whether segment a-b passes through box (Liang-Barsky clip). */
function segmentMeetsBox(a: Vec2, b: Vec2, box: Box): boolean {
  let t0 = 0;
  let t1 = 1;
  const d = { x: b.x - a.x, y: b.y - a.y };
  for (const [p, q] of [[-d.x, a.x - box.min.x], [d.x, box.max.x - a.x], [-d.y, a.y - box.min.y], [d.y, box.max.y - a.y]] as const) {
    if (p === 0) {
      if (q < 0) return false;
      continue;
    }
    const t = q / p;
    if (p < 0) t0 = Math.max(t0, t);
    else t1 = Math.min(t1, t);
    if (t0 > t1) return false;
  }
  return true;
}

function plan(offsetMm = 0): ModelState {
  const empty: ModelState = { modelId: "mark-clear-of-lines", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  return apply(empty, [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "save_part_types", label: "Manhole", types: [{ typeId: "t-mh", definition: MANHOLE }] },
    { type: "place_part", partId: "mh", typeId: "t-mh", levelId: "L1", position: { x: 0, y: 0 }, offsetMm, mark: "MH-1" },
    { type: "create_view", viewId: "plan", name: "Plan", viewType: "floor_plan", crop: { min: { x: -5000, y: -5000 }, max: { x: 5000, y: 5000 } }, props: { level: "Level 1", scale: SCALE } },
  ]);
}

const markOf = (m: ModelState) => {
  const found = buildViewScene(m, "plan").scene.primitives.filter((p): p is Text => p.kind === "text" && p.text === "MH-1");
  expect(found).toHaveLength(1);
  return found[0]!;
};

describe("automatic marks of parts outside the plan height range", () => {
  const inspect = (model: ModelState, id = "plan") => {
    const view = model.elements[id];
    if (view?.kind !== "view") throw new Error("missing view");
    const { frame, scene } = buildViewScene(model, id);
    const printed = scene.primitives.filter((p): p is Text => p.kind === "text" && p.text.startsWith("MH-"));
    return { printed, picks: planAutoPartMarks(model, view, frame) };
  };

  it.each([4000, -1000])("picks the printed part when the first part at the same spot is at %d mm", offset => {
    const model = apply(plan(offset), [
      { type: "set_view_properties", viewId: "plan", props: { viewBottomMm: 0, viewTopMm: 2000 } },
      { type: "place_part", partId: "second", typeId: "t-mh", levelId: "L1", position: { x: 0, y: 0 }, offsetMm: 0, mark: "MH-2" },
    ]);
    const { printed, picks } = inspect(model);
    expect(printed.map(p => p.text)).toEqual(["MH-2"]);
    expect(picks.map(p => p.partId)).toEqual(["second"]);
    expect(picks[0]!.at.x).toBeCloseTo(printed[0]!.at.x);
    expect(picks[0]!.at.y).toBeCloseTo(printed[0]!.at.y - printed[0]!.size * 0.35);
  });

  it("only reserves space for a nearby part when the plan includes it", () => {
    const base = apply(plan(), [{ type: "set_view_properties", viewId: "plan", props: { viewTopMm: 2000 } }]);
    const position = paperToModel(buildViewScene(base, "plan").frame, markOf(base).at);
    const high = apply(base, [{ type: "place_part", partId: "high", typeId: "t-mh", levelId: "L1", position, offsetMm: 4000, mark: "MH-2" }]);
    const shown = apply(high, [{ type: "set_view_properties", viewId: "plan", props: { viewTopMm: 5000 } }]);
    expect(markOf(high).at).toEqual(markOf(base).at);
    expect(markOf(shown).at).not.toEqual(markOf(base).at);
    expect(inspect(shown).picks.map(p => p.partId).sort()).toEqual(["high", "mh"]);
  });

  it.each([false, true])("matches the ceiling plan with floor underlay set to %s", showFloorUnderlay => {
    const model = apply(plan(300), [{ type: "create_view", viewId: "rcp", viewType: "ceiling_plan", name: "Ceiling",
      crop: { min: { x: -5000, y: -5000 }, max: { x: 5000, y: 5000 } },
      props: { level: "Level 1", scale: SCALE, cutHeightMm: 2400, viewBottomMm: 2000, showFloorUnderlay } }]);
    const { printed, picks } = inspect(model, "rcp");
    expect(printed.map(p => p.text)).toEqual(showFloorUnderlay ? ["MH-1"] : []);
    expect(picks.map(p => p.partId)).toEqual(showFloorUnderlay ? ["mh"] : []);
  });
});

describe("an automatic part mark and the single-line runs on its plan", () => {
  it("moves off a pipe line drawn through the spot it would take", () => {
    let model = plan();
    const before = markOf(model);
    const { frame } = buildViewScene(model, "plan");
    const box = textBox(before);
    const mid = paperToModel(frame, { x: (box.min.x + box.max.x) / 2, y: (box.min.y + box.max.y) / 2 });
    // A pipe passing beside the manhole, straight through the middle of the mark's first spot.
    const beside = Math.abs(mid.x) > HALF;
    const points = beside ? [{ x: mid.x, y: -4500 }, { x: mid.x, y: 4500 }] : [{ x: -4500, y: mid.y }, { x: 4500, y: mid.y }];
    model = apply(model, [{ type: "route_run", idPrefix: "p", levelId: "L1", domain: "pipe", size: PIPE, elevationMm: 300, system: CW, points }]);
    const pipe = model.elements["p-s1"];
    if (pipe?.kind !== "run_segment") throw new Error("missing pipe");
    const after = buildViewScene(model, "plan");
    // The pipe draws: some line of the plan runs along it.
    const a = modelToPaper(after.frame, pipe.start);
    const b = modelToPaper(after.frame, pipe.end);
    expect(segmentMeetsBox(a, b, box)).toBe(true);
    const moved = markOf(model);
    expect(segmentMeetsBox(a, b, textBox(moved))).toBe(false);
    // Selection and printing agree on where the mark went.
    const view = model.elements.plan;
    if (view?.kind !== "view") throw new Error("missing view");
    const hit = planAutoPartMarks(model, view, after.frame).find((h) => h.partId === "mh");
    expect(hit?.at.x).toBeCloseTo(moved.at.x);
    expect(hit?.at.y).toBeCloseTo(moved.at.y - moved.size * 0.35);
  });

  it("keeps the printed mark and its pick target in place when the crossing pipe is outside the view range", () => {
    const base = apply(plan(), [{ type: "set_view_properties", viewId: "plan", props: {
      viewBottomMm: 0, viewTopMm: 2000, hiddenCategories: ["run_labels"], showLineCodes: false,
    } }]);
    const inspect = (model: ModelState) => {
      const view = model.elements.plan;
      if (view?.kind !== "view") throw new Error("missing view");
      const { frame, scene } = buildViewScene(model, "plan");
      const hit = planAutoPartMarks(model, view, frame).find(h => h.partId === "mh");
      if (!hit) throw new Error("missing pick target");
      return { lines: scene.primitives.filter(p => p.kind === "line"), mark: markOf(model).at, pick: hit.at };
    };
    const before = inspect(base);
    const box = textBox(markOf(base));
    const { y } = paperToModel(buildViewScene(base, "plan").frame, { x: 0, y: (box.min.y + box.max.y) / 2 });
    const addPipe = (model: ModelState, elevationMm: number) => apply(model, [{ type: "route_run", idPrefix: "p" + elevationMm,
      levelId: "L1", domain: "pipe", size: PIPE, elevationMm, system: CW, points: [{ x: -4500, y }, { x: 4500, y }] }]);
    const inRange = addPipe(base, 300);
    const visible = inspect(inRange);
    expect(visible.lines.length).toBeGreaterThan(before.lines.length);
    expect(visible.mark).not.toEqual(before.mark);
    expect(visible.pick).not.toEqual(before.pick);
    expect(inspect(addPipe(base, 4000))).toEqual(before);
    expect(inspect(addPipe(base, -500))).toEqual(before);
    // The high pipe must not shift the visible pipe into a displayed stack either.
    expect(inspect(addPipe(inRange, 4000))).toEqual(visible);
  });

  it("keeps its first spot when the pipe passes clear of it", () => {
    let model = plan();
    const before = markOf(model);
    model = apply(model, [{ type: "route_run", idPrefix: "p", levelId: "L1", domain: "pipe", size: PIPE, elevationMm: 300, system: CW, points: [{ x: -4500, y: -3000 }, { x: 4500, y: -3000 }] }]);
    const after = markOf(model);
    expect(after.at.x).toBeCloseTo(before.at.x);
    expect(after.at.y).toBeCloseTo(before.at.y);
  });
});

it("places the printed mark and its pick target clear of the displayed stack, even with run labels hidden", () => {
  let model = apply(plan(), [{ type: "set_view_properties", viewId: "plan", props: {
    stackedRunSpacingMm: 3, offsetStackedRuns: true, showLineCodes: false, hiddenCategories: ["run_labels"],
  } }]);
  for (const elevationMm of [300, 500, 700]) {
    model = apply(model, [{ type: "route_run", idPrefix: "p" + elevationMm, levelId: "L1", domain: "pipe", size: PIPE,
      elevationMm, system: CW, points: [{ x: -4500, y: 1070 }, { x: 4500, y: 1070 }] }]);
  }
  const { frame, scene } = buildViewScene(model, "plan");
  const mark = markOf(model);
  const lines = scene.primitives.filter((p): p is Extract<Primitive, { kind: "line" }> =>
    p.kind === "line" && Math.abs(p.b.x - p.a.x) > 12 && Math.abs(p.b.y - p.a.y) < 0.001);
  expect(new Set(lines.map(l => l.a.y)).size).toBeGreaterThanOrEqual(3);
  expect(lines.some(l => segmentMeetsBox(l.a, l.b, textBox(mark)))).toBe(false);
  const view = model.elements.plan;
  if (view?.kind !== "view") throw new Error("missing view");
  const hit = planAutoPartMarks(model, view, frame).find(h => h.partId === "mh");
  expect(hit?.at.x).toBeCloseTo(mark.at.x);
  expect(hit?.at.y).toBeCloseTo(mark.at.y - mark.size * 0.35);
});

it("does not build line obstacles for an empty crop or divide an off-sheet pipe into boxes", () => {
  const add = jest.spyOn(PartLabelIndex.prototype, "addSegment");
  try {
    const base = apply(plan(), [{ type: "route_run", idPrefix: "remote", levelId: "L1", domain: "pipe", size: PIPE,
      elevationMm: 300, system: CW, points: [{ x: -4500, y: 90000 }, { x: 4500, y: 90000 }] }]);
    markOf(base);
    expect(add).not.toHaveBeenCalled();
    const empty = apply(base, [{ type: "create_view", viewId: "pipes", name: "Pipes", viewType: "floor_plan",
      crop: { min: { x: -5000, y: 85000 }, max: { x: 5000, y: 95000 } }, props: { level: "Level 1", scale: SCALE } }]);
    buildViewScene(empty, "pipes");
    expect(add).not.toHaveBeenCalled();
    const local = apply(base, [{ type: "route_run", idPrefix: "local", levelId: "L1", domain: "pipe", size: PIPE,
      elevationMm: 300, system: CW, points: [{ x: -4500, y: 1070 }, { x: 4500, y: 1070 }] }]);
    markOf(local);
    expect(add).toHaveBeenCalledTimes(1);
  } finally {
    add.mockRestore();
  }
});

it("keeps a selected pipe tag grip on the printed side of the wall when a fixture is above the view", () => {
  let m = apply(plan(4000), [
    { type: "set_view_properties", viewId: "plan", props: { viewTopMm: 2000, offsetStackedRuns: true, stackedRunSpacingMm: 2 } },
    { type: "create_element", elementId: "chase", kind: "wall", levelId: "L1",
      placement: { kind: "line", start: { x: -4000, y: 0 }, end: { x: 4000, y: 0 } },
      size: { thicknessMm: 150, heightMm: 3000 } },
  ]);
  for (const elevationMm of [300, 500]) m = apply(m, [{
    type: "route_run", idPrefix: "stack" + elevationMm, levelId: "L1", domain: "pipe", size: PIPE,
    elevationMm, system: CW, points: [{ x: -3500, y: 0 }, { x: 3500, y: 0 }],
  }]);
  const run = Object.values(m.elements).find(e => e.kind === "run_segment");
  const view = m.elements.plan;
  if (!run || view?.kind !== "view") throw new Error("missing stacked run");
  const offset = planTagRunOffset(m, view, run.id);
  expect(offset?.y).toBeTruthy();
  for (const sign of [-1, 1]) {
    const high = apply(m, [{ type: "place_part", partId: "upper", typeId: "t-mh", levelId: "L1",
      position: { x: 0, y: sign * 200 }, offsetMm: 4000, mark: "MH-2" }]);
    expect(planTagRunOffset(high, view, run.id)).toEqual(offset);
  }
});
