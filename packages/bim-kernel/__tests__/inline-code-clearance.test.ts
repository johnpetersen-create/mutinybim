/** @jest-environment node */
import {
  DEFAULT_SETTINGS,
  buildViewScene,
  executeCommand,
  inlineCodeGapsOnSegment,
  modelToPaper,
  paperToModel,
  planAutoPartMarks,
  tagLeaderTarget,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type Primitive,
  type Vec2,
} from "../src";

const SCALE = 48;
const ORIGIN = { x: 0, y: 0 };
type Text = Extract<Primitive, { kind: "text" }>;

function apply(model: ModelState, command: Command) {
  const res = withUpgradePolicy(() => true, () => executeCommand(model, command));
  if (!res.ok) throw new Error(`${command.type}: ${res.error.message}`);
  return { ...res.model, revision: (model.revision + 1) as ModelState["revision"] };
}

function plan(kind: "sanitary" | "domestic_cold_water" | "vent", branch = true, halfLength = 2000, sizes = false) {
  const empty: ModelState = { modelId: "junction", revision: 0 as ModelState["revision"], settings: DEFAULT_SETTINGS, elements: {}, connections: [] };
  let m = apply(empty, { type: "create_level", levelId: "level", name: "Level 1", elevationMm: 0 });
  const base = {
    type: "route_run", domain: "pipe", levelId: "level", elevationMm: -440, system: { id: "sys", kind },
  } as const;
  const size = (inches: number) => ({ shape: "pipe", nominalMm: inches * 25.4, material: kind === "domestic_cold_water" ? "copper" : "pvc" } as const);
  m = apply(m, {
    ...base, idPrefix: "trunk", size: size(3), points: [{ x: 0, y: -halfLength }, { x: 0, y: halfLength }],
  });
  if (branch) m = apply(m, {
    ...base, idPrefix: "branch", size: size(2), points: [ORIGIN, { x: 1500, y: 0 }],
    from: { kind: "run_branch", segmentId: "trunk-s1" },
  });
  return apply(m, {
    type: "create_view", viewId: "v", name: "Plan", viewType: "floor_plan",
    crop: { min: { x: -3000, y: -3000 }, max: { x: 3000, y: 3000 } },
    props: { level: "Level 1", scale: SCALE, cropView: true, viewBottomMm: -762, detailLevel: "medium", hiddenCategories: sizes ? [] : ["run_labels"] },
  });
}

function read(m: ModelState) {
  const seg = m.elements["trunk-s1"], view = m.elements.v;
  if (seg?.kind !== "run_segment" || view?.kind !== "view") throw new Error("Missing run or view");
  // The editor can ask where to land a tag before the sheet has ever been drawn.
  const gaps = inlineCodeGapsOnSegment(m, view, seg, 0);
  const { scene, frame } = buildViewScene(m, view.id, [], { traceSources: true });
  const trunk = scene.primitives.filter((p) => p.source?.elementId === seg.id);
  const codes = trunk.filter((p): p is Text => p.kind === "text" && p.vAlign === "middle");
  const lines = trunk.filter((p) => p.kind === "line");
  const center = modelToPaper(frame, ORIGIN);
  return { view, seg, frame, scene, codes, lines, center, gaps };
}

it.each([
  ["sanitary", "wye", "SAN"],
  ["domestic_cold_water", "tee", "CW"],
] as const)("keeps the vertical %s code and its entire gap clear of a hosted %s", (kind, fitting, code) => {
  const m = plan(kind);
  const { view, seg, frame, codes, lines, center, gaps } = read(m);
  expect(m.elements[seg.branches[0]!]).toMatchObject({ kind: "run_fitting", fittingType: fitting, host: { segmentId: seg.id } });
  expect(codes).toHaveLength(1);
  const label = codes[0]!;
  expect(label.text).toBe(code);
  expect(Math.abs(label.at.y - center.y)).toBeGreaterThan(5);
  expect(lines).toHaveLength(2);
  expect(lines.some(({ a, b }) => Math.min(a.y, b.y) < center.y && Math.max(a.y, b.y) > center.y)).toBe(true);
  // Both ends of the real line break and the editor's inferred gap must follow the moved text.
  expect(gaps).toHaveLength(1);
  const [g0, g1] = gaps[0]!;
  const paperY = (t: number) => modelToPaper(frame, { x: 0, y: seg.start.y + t * (seg.end.y - seg.start.y) }).y;
  expect(paperY(g0)).toBeCloseTo(lines[0]!.b.y);
  expect(paperY(g1)).toBeCloseTo(lines[1]!.a.y);
  expect((paperY(g0) + paperY(g1)) / 2).toBeCloseTo(label.at.y);
  const target = tagLeaderTarget(m, view, { elementId: seg.id, leader: true, template: "pipe_size" }, paperToModel(frame, label.at));
  expect(Math.abs(modelToPaper(frame, target!).y - label.at.y)).toBeGreaterThan(5);
});

it("rejoins a hidden top takeoff and centers the printed and interactive code on the clear trunk", () => {
  const base = apply(plan("domestic_cold_water", false), {
    type: "route_run", idPrefix: "rise", domain: "pipe", levelId: "level", elevationMm: 1200, riseStyle: "vertical",
    size: { shape: "pipe", nominalMm: 25.4, material: "copper" }, system: { id: "sys", kind: "domestic_cold_water" },
    from: { kind: "run_branch", segmentId: "trunk-s1", face: "top" }, points: [ORIGIN, { x: 1500, y: 0 }],
  });
  const visible = read(base);
  expect(visible.seg.branches).toHaveLength(1);
  expect(visible.codes.some(label => Math.abs(label.at.y - visible.center.y) < 1)).toBe(false);
  const hiddenElementIds = Object.values(base.elements)
    .filter(el => el.kind === "run_fitting" || (el.kind === "run_segment" && el.id !== "trunk-s1")).map(el => el.id);
  const hidden = read(apply(base, { type: "set_view_properties", viewId: "v", props: { hiddenElementIds } }));
  expect(hidden.codes).toHaveLength(1);
  expect(hidden.codes[0]).toMatchObject({ text: "CW", at: hidden.center });
  expect(hidden.lines).toHaveLength(2);
  expect(hidden.gaps).toHaveLength(1);
  const [start, end] = hidden.gaps[0]!;
  expect((start + end) / 2).toBeCloseTo(0.5);
});

it("fits a full-size code between crossings and uses its printed gap for leader placement", () => {
  let m = plan("sanitary", false, 600);
  // Pass below the trunk so the separate crossover breaks fall on the water lines.
  for (const y of [-4 * SCALE, 4 * SCALE]) {
    m = apply(m, {
      type: "route_run", domain: "pipe", levelId: "level", elevationMm: -650, idPrefix: y < 0 ? "south" : "north",
      size: { shape: "pipe", nominalMm: 25.4, material: "copper" }, system: { id: "water", kind: "domestic_cold_water" },
      points: [{ x: -400, y }, { x: 400, y }],
    });
  }
  const { codes, center, lines, gaps, seg, frame } = read(m);
  expect(codes).toHaveLength(1);
  expect(codes[0]).toMatchObject({ text: "SAN", size: 1.8, at: center });
  expect(gaps).toHaveLength(1);
  const [start, end] = gaps[0]!;
  const paperY = (t: number) => modelToPaper(frame, { x: 0, y: seg.start.y + t * (seg.end.y - seg.start.y) }).y;
  expect(lines).toHaveLength(2);
  expect(paperY(start)).toBeCloseTo(lines[0]!.b.y);
  expect(paperY(end)).toBeCloseTo(lines[1]!.a.y);
  expect(Math.abs(paperY(end) - paperY(start))).toBeLessThanOrEqual(7);
  expect(Math.abs(paperY(end) - paperY(start))).toBeGreaterThan(6);
});

it("leaves a clear run centered and a cramped junction continuous without a phantom leader gap", () => {
  const clear = read(plan("sanitary", false));
  expect(clear.codes[0]!.at).toEqual(clear.center);
  const tight = read(plan("sanitary", true, 550));
  expect(tight.codes).toHaveLength(0);
  expect(tight.gaps).toEqual([]);
  expect(tight.lines).toHaveLength(1);
});

it.each(["note", "tag", "anchor", "crossing"] as const)("keeps the center clear of a %s when sizes are hidden", (what) => {
  const m = plan("sanitary", false);
  const item = { type: "add_drawing_item", itemId: "item", ownerId: "v" } as const;
  const blocked = apply(m, what === "note" ? {
    ...item, shape: "text", points: [{ x: -100, y: -50 }], text: "CHECK", textSize: 2.5,
  } : what === "crossing" ? {
    type: "route_run", domain: "pipe", levelId: "level", elevationMm: 100, idPrefix: "cross",
    size: { shape: "pipe", nominalMm: 25.4, material: "copper" }, system: { id: "water", kind: "domestic_cold_water" },
    points: [{ x: -1300, y: 0 }, { x: 1300, y: 0 }],
  } : {
    ...item, shape: "tag", points: [what === "anchor" ? { x: 1350, y: 0 } : ORIGIN],
    tag: { elementId: "trunk-s1", template: "pipe_size", leader: what === "anchor", anchorT: 0.5 },
  });
  const { codes, center, scene, seg, view } = read(blocked);
  expect(codes).toHaveLength(1);
  expect(Math.abs(codes[0]!.at.y - center.y)).toBeGreaterThan(5);
  if (what === "crossing") {
    const other = scene.primitives.find((p): p is Text => p.kind === "text" && p.text === "CW");
    expect(Math.abs(other!.at.x - center.x)).toBeGreaterThan(4);
  }
  if (what === "anchor") {
    expect(tagLeaderTarget(blocked, view, { elementId: seg.id, template: "pipe_size", leader: true, anchorT: 0.5 })).toEqual(ORIGIN);
  }
});

it("moves V away from a visible end-load designator but does not reserve a hidden one", () => {
  let m = plan("vent", false);
  m = apply(m, { type: "save_connection_type", entry: { designator: "FD3", trade: "plumbing", description: "Floor drain", quantities: { dfu: 5 } } });
  m = apply(m, {
    type: "route_run", idPrefix: "drain", domain: "pipe", levelId: "level", elevationMm: -240,
    system: { id: "drain-sys", kind: "sanitary" }, size: { shape: "pipe", nominalMm: 3 * 25.4, material: "pvc" },
    points: [{ x: -1400, y: -48 }, { x: -250, y: -48 }],
  });
  m = apply(m, { type: "create_load_point", points: [{ hostId: "drain-s1", port: "end", connectionType: "FD3", mark: "FD3-1" }] });
  const lp = Object.values(m.elements).find((el) => el.kind === "load_point");
  if (!lp) throw new Error("Missing open-end load");
  const printed = read(m);
  const label = printed.scene.primitives.find((p): p is Text => p.kind === "text" && p.text === "FD3-1");
  expect(label!.at.x).toBeCloseTo(printed.center.x, 1);
  expect(printed.codes[0]!.text).toBe("V");
  expect(Math.abs(printed.codes[0]!.at.y - printed.center.y)).toBeGreaterThan(3);
  const hidden = read(apply(m, { type: "set_view_properties", viewId: "v", props: { hiddenElementIds: [lp.id] } }));
  expect(hidden.scene.primitives.some((p) => p.source?.elementId === lp.id)).toBe(false);
  expect(hidden.codes[0]!.at).toEqual(hidden.center);
});

it("agrees on printed and interactive size positions after a code moves", () => {
  const m = plan("sanitary", true, 2000, true);
  const { scene, view, frame } = read(m);
  const hits = planAutoPartMarks(m, view, frame);
  const positions = scene.tags.map((tag): Vec2 => tag.at);
  expect(positions).toHaveLength(2);
  for (const at of positions) expect(hits.some((hit) => hit.at.x === at.x && hit.at.y === at.y)).toBe(true);
});

it("keeps automatic clearance on untouched repeats and breaks the line only for a printed move", () => {
  const base = plan("domestic_cold_water");
  const moved = (code: Record<string, number>) => read(apply(base, {
    type: "set_view_properties", viewId: "v", props: { runLabelMoves: { "trunk-s1": { code } } },
  }));
  // Only the first repeat fits this crop. Moving another must not put the first back onto the tee.
  const untouched = read(base);
  expect(untouched.codes).toHaveLength(1);
  expect(moved({ "1": 12 }).codes).toEqual(untouched.codes);
  // Put where the tee is, it slides along to the nearest clear spot instead of vanishing (#415).
  const blocked = moved({ "0": 1 });
  expect(blocked.codes).toHaveLength(1);
  expect(Math.abs((blocked.codes[0]?.at.y ?? NaN) - blocked.center.y)).toBeGreaterThan(5);
  expect(blocked.gaps).toHaveLength(1);
  expect(blocked.lines).toHaveLength(2);
  const clear = moved({ "0": 16 });
  expect(clear.codes).toHaveLength(1);
  expect(clear.gaps).toHaveLength(1);
  expect(clear.lines).toHaveLength(2);
  const label = clear.codes[0]!;
  expect(Math.abs(label.at.y - clear.center.y)).toBeCloseTo(16);
  const [from, to] = clear.gaps[0]!;
  const y = clear.seg.start.y + ((from + to) / 2) * (clear.seg.end.y - clear.seg.start.y);
  expect(modelToPaper(clear.frame, { x: 0, y }).y).toBeCloseTo(label.at.y);
});
