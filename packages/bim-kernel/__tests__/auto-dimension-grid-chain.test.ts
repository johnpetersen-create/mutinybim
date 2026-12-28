/**
 * @jest-environment node
 *
 * Grid-line chains on a framing plan (a precast parking garage: twelve grid
 * lines 30'-0" apart, about 330' long, at 3/32" = 1'-0"). A chain of grid lines
 * sits just inside the grid bubbles, outside the structure, on the side asked
 * for (top or left by default), or through a point; `overall` adds the
 * first-to-last dimension further out. Before this, the chain ran through the
 * middle of the building and its offset could not reach the bubbles.
 */
import { autoDimensionCommand, autoDimensionPlan, buildViewScene, dimensionValues, documentIndex, modelToPaper, type DrawingItem, type ModelState, type Primitive, type ViewElement } from "../src";
import { twoLevels } from "./a13a-fixtures";

const FT = 304.8;
const BAY = 30 * FT;
const NUMBERS = Array.from({ length: 12 }, (_, i) => `g-${i + 1}`);
const LETTERS = ["g-a", "g-b", "g-c", "g-d"];
const TOP = 3 * 60 * FT; // grid D

function garage(workingAngleDeg = 0) {
  const m = twoLevels("garage");
  NUMBERS.forEach((id, i) => m.ok({ type: "create_element", elementId: id, kind: "grid", levelId: "L1", label: String(i + 1), placement: { kind: "line", start: { x: i * BAY, y: -20 * FT }, end: { x: i * BAY, y: TOP + 20 * FT } } }));
  LETTERS.forEach((id, i) => m.ok({ type: "create_element", elementId: id, kind: "grid", levelId: "L1", label: "ABCD"[i], placement: { kind: "line", start: { x: -20 * FT, y: i * 60 * FT }, end: { x: 11 * BAY + 20 * FT, y: i * 60 * FT } } }));
  m.ok({ type: "create_view", viewId: "plan", name: "Level 1 Framing Plan", viewType: "floor_plan", props: { level: "Level 1", scale: 128, ...(workingAngleDeg ? { orientation: "working_angle", workingAngleDeg } : {}) } });
  return m;
}

const viewOf = (m: ModelState): ViewElement => {
  const v = m.elements.plan;
  if (v?.kind !== "view") throw new Error("no plan");
  return v;
};
const items = (m: ModelState): readonly DrawingItem[] => documentIndex(m).itemsByOwner.get("plan") ?? [];
const texts = (prims: readonly Primitive[], text: string) => prims.flatMap((p) => (p.kind === "text" && p.text === text ? [p] : []));

function place(m: ReturnType<typeof garage>, ids: readonly string[], opts: Partial<Parameters<typeof autoDimensionCommand>[4]> = {}) {
  const command = autoDimensionCommand(m.head, "plan", viewOf(m.head), ids, { mode: "chain", idPrefix: "adim", ...opts });
  if (typeof command === "string") throw new Error(command);
  m.ok(command);
}

describe("grid-line chains sit inside the bubbles", () => {
  it("twelve grid lines chain along the top by default, eleven 30'-0\" bays, between the bubbles and the structure", () => {
    const m = garage();
    place(m, NUMBERS);
    const [chain] = items(m.head);
    if (!chain?.dim) throw new Error("no chain");
    expect(chain.dim.chain).toBe("continuous");
    expect(chain.dim.direction).toBe("horizontal");
    // Measured at each line's top end, so the string follows those ends.
    expect(chain.dim.refs?.map((r) => r?.anchor)).toEqual(NUMBERS.map(() => "end"));
    const values = dimensionValues(m.head, viewOf(m.head), chain);
    expect(values).toHaveLength(11);
    for (const v of values) expect(v).toBeCloseTo(BAY, 3);

    const { scene, frame } = buildViewScene(m.head, "plan");
    const labels = texts(scene.primitives, `30'-0"`);
    expect(labels).toHaveLength(11);
    const topBubbles = scene.primitives.flatMap((p) => (p.kind === "circle" && Math.abs(p.r - 4.2) < 0.01 ? [p.at] : [])).filter((c) => c.y < modelToPaper(frame, { x: 0, y: TOP }).y);
    expect(topBubbles.length).toBeGreaterThanOrEqual(12);
    const bubbleBottom = Math.max(...topBubbles.map((c) => c.y)) + 4.2;
    const structureTop = modelToPaper(frame, { x: 0, y: TOP }).y;
    for (const t of labels) {
      // Below (inside) every bubble, above (outside) grid D.
      expect(t.at.y - 2.4).toBeGreaterThan(bubbleBottom);
      expect(t.at.y).toBeLessThan(structureTop);
    }
  });

  it("overall adds 330'-0\" first to last as a second string, further out than the bays", () => {
    const m = garage();
    place(m, NUMBERS, { overall: true });
    const dims = items(m.head);
    expect(dims.map((d) => d.id).sort()).toEqual(["adim-chain", "adim-overall"]);
    const overall = dims.find((d) => d.id === "adim-overall");
    if (!overall?.dim) throw new Error("no overall");
    expect(overall.dim.chain).toBeUndefined();
    expect(overall.dim.refs?.map((r) => r?.elementId)).toEqual(["g-1", "g-12"]);
    expect(dimensionValues(m.head, viewOf(m.head), overall)[0]).toBeCloseTo(11 * BAY, 3);
    const { scene } = buildViewScene(m.head, "plan");
    const [total] = texts(scene.primitives, `330'-0"`);
    const bays = texts(scene.primitives, `30'-0"`);
    expect(total).toBeDefined();
    expect(bays).toHaveLength(11);
    for (const b of bays) expect(b.at.y - (total?.at.y ?? 0)).toBeCloseTo(9.525, 3);
  });

  it("spaces the new overall from the retained chain on a rerun", () => {
    const m = garage();
    place(m, NUMBERS);
    const plan = autoDimensionPlan(m.head, "plan", viewOf(m.head), [...NUMBERS].reverse(), {
      mode: "chain", idPrefix: "more", skipExisting: true, overall: true, overallSpacingMm: 5,
    });
    if (typeof plan === "string" || plan.command?.type !== "add_drawing_item") throw new Error("Expected just the overall");
    m.ok(plan.command);
    expect(items(m.head).map((d) => d.id).sort()).toEqual(["adim-chain", "more-overall"]);
    const { scene } = buildViewScene(m.head, "plan");
    const [total] = texts(scene.primitives, `330'-0"`);
    if (!total) throw new Error("Missing the overall");
    const bays = texts(scene.primitives, `30'-0"`);
    expect(bays).toHaveLength(11);
    for (const bay of bays) expect(bay.at.y - total.at.y).toBeCloseTo(5, 3);
  });

  it("keeps a rerun overall inside visible bubbles without moving the saved bays", () => {
    const m = garage();
    place(m, NUMBERS);
    const [saved] = items(m.head);
    const plan = autoDimensionPlan(m.head, "plan", viewOf(m.head), [...NUMBERS].reverse(), {
      mode: "chain", idPrefix: "more", skipExisting: true, overall: true,
    });
    if (typeof plan === "string" || plan.command?.type !== "add_drawing_item") throw new Error("Expected just the overall");
    m.ok(plan.command);
    expect(items(m.head).find((d) => d.id === "adim-chain")).toEqual(saved);
    const { scene, frame } = buildViewScene(m.head, "plan");
    const endY = modelToPaper(frame, { x: 0, y: TOP + 20 * FT }).y;
    const bubbles = scene.primitives.flatMap((p) => p.kind === "circle" && Math.abs(p.r - 4.2) < 0.01 && p.at.y < endY ? [p.at.y + p.r] : []);
    expect(bubbles).toHaveLength(12);
    const overall = scene.primitives.find((p) => p.kind === "line" && p.noteId === "more-overall" && Math.abs(p.a.x - p.b.x) > 100);
    if (overall?.kind !== "line") throw new Error("Missing the overall line");
    expect(overall.a.y).toBeCloseTo(endY + 8.875, 3);
    expect(overall.a.y - Math.max(...bubbles)).toBeCloseTo(6.35 + 9.525, 3);
    const [total] = texts(scene.primitives, `330'-0"`);
    if (!total) throw new Error("Missing the overall text");
    expect(total.at.y - total.size).toBeGreaterThan(Math.max(...bubbles));
    expect(autoDimensionPlan(m.head, "plan", viewOf(m.head), NUMBERS, {
      mode: "chain", idPrefix: "again", skipExisting: true, overall: true,
    })).toMatchObject({ command: null });
  });

  it("does not skip a chain when a saved dimension has a trailing free witness", () => {
    const m = garage();
    m.ok({
      type: "add_drawing_item", itemId: "free", ownerId: "plan", shape: "dimension",
      points: [0, 2 * BAY, BAY].map(x => ({ x, y: TOP + 20 * FT })),
      dim: { kind: "linear", direction: "horizontal", chain: "continuous", offsetMm: 5,
        refs: [{ elementId: "g-1", anchor: "end" }, { elementId: "g-3", anchor: "end" }] },
    });
    const [saved] = items(m.head);
    if (!saved) throw new Error("Missing the free witness chain");
    expect(dimensionValues(m.head, viewOf(m.head), saved)).toEqual([BAY, BAY]);
    const plan = autoDimensionPlan(m.head, "plan", viewOf(m.head), ["g-1", "g-3"], {
      mode: "chain", idPrefix: "full", skipExisting: true,
    });
    expect(plan).toMatchObject({ skipped: [], command: { type: "add_drawing_item" } });
  });

  it("the letters chain down the left side; bottom and right put the string on the other side", () => {
    const m = garage();
    place(m, LETTERS, { direction: "vertical", idPrefix: "left" });
    place(m, NUMBERS, { side: "bottom", idPrefix: "bottom" });
    const left = items(m.head).find((d) => d.id === "left-chain");
    const bottom = items(m.head).find((d) => d.id === "bottom-chain");
    expect(left?.dim?.refs?.map((r) => r?.anchor)).toEqual(LETTERS.map(() => "start"));
    expect(bottom?.dim?.refs?.map((r) => r?.anchor)).toEqual(NUMBERS.map(() => "start"));
    const { scene, frame } = buildViewScene(m.head, "plan");
    const west = modelToPaper(frame, { x: 0, y: 0 }).x;
    const south = modelToPaper(frame, { x: 0, y: 0 }).y;
    const sixty = texts(scene.primitives, `60'-0"`);
    expect(sixty).toHaveLength(3);
    for (const t of sixty) expect(t.at.x).toBeLessThan(west);
    for (const t of texts(scene.primitives, `30'-0"`)) expect(t.at.y).toBeGreaterThan(south);
  });

  it("at puts the string through a chosen point; the dimensions follow the grid lines", () => {
    const m = garage();
    const at = { x: 0, y: TOP + 8 * FT };
    place(m, NUMBERS, { at });
    let { scene, frame } = buildViewScene(m.head, "plan");
    const expectedY = modelToPaper(frame, at).y;
    for (const t of texts(scene.primitives, `30'-0"`)) expect(t.at.y).toBeCloseTo(expectedY - 1.2, 3);

    // The dimensions resolve their grid lines when drawn: a grid line 2' further east lengthens the last bay.
    const g12 = m.head.elements["g-12"];
    if (g12?.kind !== "grid") throw new Error("no grid 12");
    const moved: ModelState = { ...m.head, elements: { ...m.head.elements, "g-12": { ...g12, start: { x: g12.start.x + 2 * FT, y: g12.start.y }, end: { x: g12.end.x + 2 * FT, y: g12.end.y } } } };
    ({ scene, frame } = buildViewScene(moved, "plan"));
    expect(texts(scene.primitives, `32'-0"`)).toHaveLength(1);
    expect(texts(scene.primitives, `30'-0"`)).toHaveLength(10);
  });

  it.each(["top", "left"] as const)("turns the %s side, through-point and overall strings with the plan", (side) => {
    const m = garage(30);
    const horizontal = side === "top";
    const ids = [...(horizontal ? NUMBERS : LETTERS)].reverse();
    const at = horizontal ? { x: 0, y: TOP + 8 * FT } : { x: -8 * FT, y: 0 };
    place(m, ids, { at, direction: horizontal ? "horizontal" : "vertical", overall: true, idPrefix: "point" });
    const { frame, scene } = buildViewScene(m.head, "plan", [], { traceSources: true });
    expect(Math.abs(frame.rotationDeg ?? 0)).toBe(30);
    const guide = modelToPaper(frame, at);
    const spans = new Set(scene.primitives.map(p => p.source?.dimension));
    const distances: number[] = [];
    for (const span of spans) {
      if (!span || !("axis" in span)) continue;
      // Signed perpendicular distance to the guide point. Only the overall string sits further out.
      distances.push((guide.x - span.lineAt.x) * span.axis.y - (guide.y - span.lineAt.y) * span.axis.x);
    }
    expect(distances).toHaveLength(ids.length);
    expect(distances.filter(d => Math.abs(d) < 0.001)).toHaveLength(ids.length - 1);
    expect(distances).toContainEqual(expect.closeTo(horizontal ? -9.525 : 9.525, 3));

    place(m, ids, { side, overall: true, idPrefix: "side" });
    const dims = items(m.head);
    const chain = dims.find(d => d.id === "side-chain");
    const overall = dims.find(d => d.id === "side-overall");
    if (!chain?.dim || !overall?.dim) throw new Error("Missing dimension string");
    expect(chain.dim.refs?.map(r => r?.anchor)).toEqual(ids.map(() => horizontal ? "end" : "start"));
    expect(overall.dim.refs?.map(r => r?.elementId)).toEqual(horizontal ? ["g-1", "g-12"] : ["g-d", "g-a"]);
    const outward = horizontal ? -1 : 1;
    // Grid lines extend 7 mm to the bubble. The outside string sits 6.35 mm back.
    expect(overall.dim.offsetMm).toBeCloseTo(outward * (7 - 6.35), 3);
    expect(overall.dim.offsetMm - chain.dim.offsetMm).toBeCloseTo(outward * 9.525, 3);
  });

  it.each([undefined, 5])("a rerun on a turned plan adds the overall where a straight plan has it (spacing %s)", (overallSpacingMm) => {
    const rerun = (angle: number) => {
      const m = garage(angle);
      place(m, NUMBERS);
      const again = () => autoDimensionPlan(m.head, "plan", viewOf(m.head), [...NUMBERS].reverse(), {
        mode: "chain", idPrefix: "more", skipExisting: true, overall: true, ...(overallSpacingMm ? { overallSpacingMm } : {}),
      });
      const plan = again();
      if (typeof plan === "string" || plan.command?.type !== "add_drawing_item") throw new Error("Expected just the overall");
      m.ok(plan.command);
      expect(again()).toMatchObject({ command: null });
      return plan.command.dim;
    };
    expect(rerun(30)).toEqual(rerun(0));
  });

  it("keeps a top string with the same grid ends when true north turns the plan 180°", () => {
    const m = garage();
    m.ok({ type: "set_true_north", angleDeg: 180 });
    m.ok({ type: "set_view_properties", viewId: "plan", props: { orientation: "true_north" } });
    place(m, NUMBERS, { side: "top" });
    const { frame, scene } = buildViewScene(m.head, "plan", [], { traceSources: true });
    expect(Math.abs(frame.rotationDeg ?? 0)).toBe(180);
    const span = scene.primitives.find(p => p.source?.dimension)?.source?.dimension;
    if (!span || !("axis" in span)) throw new Error("Missing top string");
    // The view's top is now at the bottom of the page.
    expect(span.lineAt.y - modelToPaper(frame, { x: 0, y: TOP + 20 * FT }).y).toBeCloseTo(0.65, 3);
  });

  it("refuses in words: both side and at, a side across the direction, a point too far for a dimension to reach", () => {
    const m = garage();
    const view = viewOf(m.head);
    expect(autoDimensionCommand(m.head, "plan", view, NUMBERS, { mode: "chain", idPrefix: "x", side: "top", at: { x: 0, y: 0 } })).toMatch(/side or a point/);
    expect(autoDimensionCommand(m.head, "plan", view, NUMBERS, { mode: "chain", idPrefix: "x", side: "left", direction: "horizontal" })).toMatch(/can't sit on the left/);
    expect(autoDimensionCommand(m.head, "plan", view, NUMBERS, { mode: "chain", idPrefix: "x", at: { x: 0, y: TOP / 2 } })).toMatch(/reaches at most 7 7\/8"/);
  });

  it("requires an overall dimension and positive paper spacing for a second string", () => {
    const m = garage();
    const command = (overall: boolean, overallSpacingMm: number) => autoDimensionCommand(m.head, "plan", viewOf(m.head), NUMBERS, { mode: "chain", idPrefix: "x", overall, overallSpacingMm });
    expect(command(false, 5)).toMatch(/include the overall/);
    expect(command(true, 0)).toMatch(/positive spacing/);
    expect(command(true, -5)).toMatch(/positive spacing/);
    expect(autoDimensionCommand(m.head, "plan", viewOf(m.head), Array(51).fill("g-1"), { mode: "chain", idPrefix: "x" })).toMatch(/at most 50 points/);
  });

  it("rejects chain placement on individual dimensions at the shared command boundary", () => {
    const m = garage();
    for (const option of [{ side: "top" as const }, { at: { x: 0, y: TOP } }, { overall: true }]) {
      expect(autoDimensionCommand(m.head, "plan", viewOf(m.head), NUMBERS, { mode: "each", idPrefix: "x", ...option })).toMatch(/use mode: "chain"/);
    }
  });

  it("moving the guide point along the same horizontal string keeps the nearer end of a sloped grid", () => {
    const m = garage();
    const g = m.head.elements["g-1"];
    if (g?.kind !== "grid") throw new Error("no grid");
    const tilted = { ...m.head, elements: { ...m.head.elements, "g-1": { ...g, end: { ...g.end, x: 10 * FT } } } };
    for (const x of [0, -5000 * FT]) {
      const cmd = autoDimensionCommand(tilted, "plan", viewOf(tilted), NUMBERS, { mode: "chain", idPrefix: "x", at: { x, y: TOP } });
      if (typeof cmd === "string" || cmd.type !== "add_drawing_item") throw new Error("no chain");
      expect(cmd.dim?.refs?.[0]).toEqual({ elementId: "g-1", anchor: "end" });
    }
  });

  it("a chain that is not all grid lines, with no side or point, still runs through the centrelines", () => {
    const m = garage();
    m.ok({ type: "add_drawing_item", itemId: "line-1", ownerId: "plan", shape: "line", points: [{ x: 5 * FT, y: 0 }, { x: 5 * FT, y: 10 * FT }] });
    place(m, ["g-1", "line-1", "g-2"]);
    const chain = items(m.head).find((d) => d.id === "adim-chain");
    expect(chain?.dim?.refs?.map((r) => r?.anchor)).toEqual(["mid", "mid", "mid"]);
    expect(chain?.dim?.offsetMm).toBeCloseTo(9.525, 3);
  });
});

it("jogs both heads on one plan without changing a 20 mm bay, the model axes, or sibling plans", () => {
  const m = twoLevels("pair");
  for (const [id, x] of [["left", 0], ["right", 20]] as const) {
    m.ok({ type: "create_element", elementId: id, kind: "grid", levelId: "L1", label: id === "left" ? "1" : "2", placement: { kind: "line", start: { x, y: 0 }, end: { x, y: 12000 } } });
  }
  for (const id of ["plan", "other"]) m.ok({ type: "create_view", viewId: id, name: id, viewType: "floor_plan", props: { level: "Level 1", scale: 96, gridHeads: { auto: false } } });
  const heads = (id: string) => buildViewScene(m.head, id).scene.primitives.flatMap(p => p.kind === "circle" && p.r === 4.2 ? [p.at] : []);
  const distance = (id: string) => {
    const h = heads(id);
    expect(h).toHaveLength(4);
    return Math.max(...h.map(p => p.x)) - Math.min(...h.map(p => p.x));
  };
  const before = m.head.elements.left;
  m.refused({ type: "set_view_properties", viewId: "plan", props: { gridHeadOffsetsMm: { left: -51 } } });
  expect(distance("plan")).toBeCloseTo(20 / 96);
  m.ok({ type: "set_view_properties", viewId: "plan", props: { gridHeadOffsetsMm: { left: -6, right: 6 } } });
  expect(distance("plan")).toBeCloseTo(12 + 20 / 96);
  expect(distance("other")).toBeCloseTo(20 / 96);
  expect(m.head.elements.left).toEqual(before);
  place(m, ["left", "right"]);
  const [chain] = items(m.head);
  expect(dimensionValues(m.head, viewOf(m.head), chain!)[0]).toBeCloseTo(20);
  m.ok({ type: "set_view_properties", viewId: "plan", props: { gridHeadOffsetsMm: {} } });
  expect(distance("plan")).toBeCloseTo(20 / 96);
});

it("keeps both ends pinned until one gets its own placement, and restores the paired jog on reset", () => {
  const m = twoLevels("combined");
  m.ok({ type: "create_element", elementId: "axis", kind: "grid", levelId: "L1", label: "A", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 12000, y: 0 } } });
  m.ok({ type: "create_view", viewId: "plan", name: "Plan", viewType: "floor_plan", props: { level: "Level 1", scale: 96, gridHeadOffsetsMm: { axis: 10 } } });
  const snapshot = () => {
    const ps = buildViewScene(m.head, "plan").scene.primitives;
    const shaft = ps.find((p) => p.kind === "line" && p.dash?.length === 4);
    if (shaft?.kind !== "line") throw Error("No grid shaft");
    const circles = ps.flatMap((p) => p.kind === "circle" && p.r === 4.2 ? [p.at] : []).sort((a, b) => a.x - b.x);
    const leaders = ps.filter((p) => p.kind === "line" && !p.dash && p.tone === shaft.tone);
    return { shaft, circles, leaders };
  };
  const paired = snapshot();
  expect(paired.circles.map((p) => p.y - paired.shaft.a.y)).toEqual([10, 10]);
  expect(paired.leaders).toHaveLength(2);
  m.ok({ type: "set_view_properties", viewId: "plan", props: { gridHeads: { manual: { axis: { a: 15 } } } } });
  const single = snapshot();
  expect(single.circles[0]?.y).toBeCloseTo(paired.shaft.a.y - 15);
  expect(single.shaft.a.x).toBeCloseTo(paired.shaft.a.x - 5);
  expect(single.circles[1]).toEqual(paired.circles[1]);
  expect(single.shaft.b).toEqual(paired.shaft.b);
  expect(single.leaders).toHaveLength(3);
  m.ok({ type: "set_view_properties", viewId: "plan", props: { gridHeads: null } });
  expect(snapshot()).toEqual(paired);
});
