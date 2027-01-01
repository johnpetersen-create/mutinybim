// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * A run's own code moved off its pipe, and a moved label that never vanishes
 * inside the crop (#415). Distances are paper mm.
 */
import { DEFAULT_SETTINGS, RUN_LINE_CODE_KEY, asRevision, buildSheetSceneFor, buildViewScene, executeCommand, inlineCodeGapsOnSegment, modelToPaper, movedRunLabels, planAutoPartMarks, setProof, sheetProof, withUpgradePolicy, type Command, type ModelState, type Primitive, type RunLabelMove, type Vec2 } from "../src";
import { K15Model } from "./k15-fixtures";

type Text = Extract<Primitive, { kind: "text" }>;
const SCALE = 50;

function apply(model: ModelState, ...commands: Command[]): ModelState {
  return commands.reduce((m, command) => {
    const res = withUpgradePolicy(() => true, () => executeCommand(m, command));
    if (!res.ok) throw new Error(`${command.type}: ${res.error.message}`);
    return res.model;
  }, model);
}
const pipe = (idPrefix: string, from: Vec2, to: Vec2, kind = "domestic_cold_water", elevationMm = 2700): Command => ({
  type: "route_run", domain: "pipe", levelId: "L1", idPrefix, elevationMm, points: [from, to],
  size: { shape: "pipe", nominalMm: 25.4, material: "copper" }, system: { id: `sys-${kind}`, kind },
} as Command);
const at = (x: number, y: number): Vec2 => ({ x, y });
/** A plan and a second plan of the same floor, each on a sheet. `length` is the cold water pipe's, about its middle at 0,0. */
function plan(length = 4000, angleDeg = 0, more: readonly Command[] = [], crop = 3000): ModelState {
  const empty: ModelState = { modelId: "aside", revision: asRevision(0), settings: DEFAULT_SETTINGS, elements: {}, connections: [] };
  const a = (angleDeg * Math.PI) / 180;
  const half = { x: (Math.cos(a) * length) / 2, y: (Math.sin(a) * length) / 2 };
  const views = ["v", "other"].flatMap((viewId, i): Command[] => [
    { type: "create_view", viewId, name: viewId === "v" ? "Plan" : "Other plan", viewType: "floor_plan", crop: { min: at(-crop, -crop), max: at(crop, crop) }, props: { level: "Level 1", scale: SCALE, cropView: true, detailLevel: "coarse", hiddenCategories: ["run_labels"] } },
    { type: "create_sheet", sheetId: `s-${viewId}`, number: `P-10${i + 1}`, name: "Plan" },
    { type: "place_viewport", viewportId: `vp-${viewId}`, sheetId: `s-${viewId}`, viewId, center: at(300, 200) },
  ]);
  return apply(empty, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 }, pipe("cw", at(-half.x, -half.y), half), ...more, ...views);
}
const move = (m: ModelState, runLabelMoves: Record<string, RunLabelMove>): ModelState => apply(m, { type: "set_view_properties", viewId: "v", props: { runLabelMoves } } as Command);
const viewOf = (m: ModelState, id = "v") => {
  const v = m.elements[id];
  if (v?.kind !== "view") throw new Error("no view");
  return v;
};
function read(m: ModelState, viewId = "v", run = "cw-s1") {
  const { scene, frame } = buildViewScene(m, viewId, [], { traceSources: true });
  const own = scene.primitives.filter((p) => p.source?.elementId === run);
  const seg = m.elements[run];
  if (seg?.kind !== "run_segment") throw new Error("no run");
  return { codes: own.filter((p): p is Text => p.kind === "text" && p.vAlign === "middle"), lines: own.filter((p) => p.kind === "line"), paper: (q: Vec2) => modelToPaper(frame, q), gaps: inlineCodeGapsOnSegment(m, viewOf(m, viewId), seg, 0) };
}
const print = (m: ModelState, sheetId: string) => buildSheetSceneFor(m, sheetId, { projectName: "Test" });
const only = <T>(list: readonly T[]): T => {
  const [first] = list;
  expect(list).toHaveLength(1);
  if (first === undefined) throw new Error("none");
  return first;
};
const states = (m: ModelState) => movedRunLabels(m, viewOf(m)).map((l) => l.result);
const count = (m: ModelState) => read(m).codes.length;

describe("a code off its pipe", () => {
  it.each([0, 22.5, 45, 90, 135, 180, 225, 270, 337.5])("sits square to a pipe drawn at %d degrees, on the reading side, and leaves the line whole", (deg) => {
    const base = plan(1500, deg);
    const was = only(read(base).codes);
    for (const aside of [5, -5]) {
      const m = move(base, { "cw-s1": { aside: { all: aside } } });
      const { codes, lines, gaps } = read(m);
      const code = only(codes);
      expect(code).toMatchObject({ text: "CW", size: was.size, ...(was.rotate === undefined ? {} : { rotate: was.rotate }) });
      const d = { x: code.at.x - was.at.x, y: code.at.y - was.at.y };
      expect(Math.hypot(d.x, d.y)).toBeCloseTo(5, 6);
      // Up as the lettering reads: the page's y runs down, and `rotate` turns clockwise.
      const turn = ((was.rotate ?? 0) * Math.PI) / 180;
      expect(d.x * Math.sin(turn) - d.y * Math.cos(turn)).toBeCloseTo(aside, 6);
      expect(only(lines)).toBeDefined();
      expect(gaps).toEqual([]);
      expect(states(m)).toEqual(["placed"]);
    }
  });

  it("moves the run's own code even when its system has no line code", () => {
    const base = apply(plan(1500),
      { type: "set_system_graphics", systemId: "sys-domestic_cold_water", lineCode: "" },
      { type: "set_element_values", elementIds: ["cw-s1"], values: { [RUN_LINE_CODE_KEY]: "LAB" } },
    );
    const m = move(base, { "cw-s1": { aside: { all: 5 } } });
    const placed = only(read(m).codes);
    expect(placed.text).toBe("LAB");
    expect(only(read(m, "other").codes).at.y - placed.at.y).toBeCloseTo(5, 6);
    expect(read(m).gaps).toEqual([]);
    expect(states(m)).toEqual(["placed"]);
  });

  it("goes past the pipe's end, where a code in the line stops", () => {
    const base = plan(1500);
    const mid = only(read(base).codes).at;
    const limited = move(base, { "cw-s1": { code: { "0": 25 } } });
    expect(only(read(limited).codes).at.x - mid.x).toBeLessThan(15);
    expect(states(limited)).toEqual(["nudged"]);
    const free = only(read(move(base, { "cw-s1": { code: { "0": 25 }, aside: { "0": 4 } } })).codes).at;
    expect(free.x - mid.x).toBeCloseTo(25, 6);
    expect(mid.y - free.y).toBeCloseTo(4, 6);
  });

  it("prints beside a pipe too short for a code in its line, and only when asked", () => {
    const base = plan(400);
    expect(count(base)).toBe(0);
    expect(states(move(base, { "cw-s1": { code: { all: 2 } } }))).toEqual(["not_printed"]);
    const m = move(base, { "cw-s1": { aside: { all: 5 } } });
    const { codes, paper } = read(m);
    expect(only(codes).at.y).toBeCloseTo(paper(at(0, 0)).y - 5, 6);
    expect(states(m)).toEqual(["placed"]);
    expect(count(move(m, {}))).toBe(0);
  });

  it("moves one of several, and `0` puts that one back in its line", () => {
    const base = plan(9000, 0, [], 6000);
    const was = read(base).codes;
    expect(was.length).toBeGreaterThan(1);
    const one = read(move(base, { "cw-s1": { aside: { "1": 6 } } }));
    expect(one.codes).toHaveLength(was.length);
    expect(one.gaps).toHaveLength(was.length - 1);
    expect(one.codes.filter((c) => Math.abs(c.at.y - (was[0]?.at.y ?? NaN)) > 1)).toHaveLength(1);
    const allButOne = read(move(base, { "cw-s1": { aside: { all: 6, "0": 0 } } }));
    expect(allButOne.gaps).toHaveLength(1);
    expect(allButOne.codes.filter((c) => Math.abs(c.at.y - (was[0]?.at.y ?? NaN)) < 1e-6)).toHaveLength(1);
  });

  it("reports an explicit zero offset as printed only when there is room for an inline code", () => {
    const base = plan();
    const inline = move(base, { "cw-s1": { aside: { all: 0 } } });
    expect(only(read(inline).codes).at).toEqual(only(read(base).codes).at);
    expect(only(read(inline).gaps)).toBeDefined();
    expect(movedRunLabels(inline, viewOf(inline))).toEqual([{ runId: "cw-s1", label: "code", which: 1, result: "placed" }]);
    const short = move(plan(400), { "cw-s1": { aside: { all: 0 } } });
    expect(count(short)).toBe(0);
    expect(states(short)).toEqual(["not_printed"]);
  });

  it("keeps the earlier inline edit when an older peer cannot read the offset", () => {
    const base = plan();
    const prior = move(base, { "cw-s1": { code: { all: 2 } } });
    const edit = { type: "set_view_properties", viewId: "v", props: { runLabelMoves: { "cw-s1": { aside: { all: 5 } } } } } as Command;
    const result = withUpgradePolicy((feature) => feature !== "views:run_label_aside", () => executeCommand(prior, edit));
    expect(result.ok ? "" : result.error.message).toMatch(/older version/);
    expect(viewOf(prior).props?.runLabelMoves).toEqual({ "cw-s1": { code: { all: 2 } } });
  });

  it("keeps automatic gaps and ink when a zero offset meets a clear, shifted or blocked run", () => {
    const crossing = (mm: number, i: number) => pipe(`hw${i}`, at(mm * SCALE, -1500), at(mm * SCALE, 1500), "domestic_hot_water", 2000);
    const blocked = plan(1500, 0, [-14, -9, -4, 1, 6, 11].map(crossing));
    const shifted = plan(4000, 0, [crossing(0, 0)]);
    expect(count(blocked)).toBe(0);
    const auto = read(shifted);
    expect(only(auto.codes).at.x).not.toBeCloseTo(auto.paper(at(0, 0)).x, 3);
    for (const base of [plan(), shifted, blocked]) {
      const inline = move(base, { "cw-s1": { aside: { all: 0 } } });
      expect(print(inline, "s-v").primitives).toEqual(print(base, "s-v").primitives);
      expect(read(inline).gaps).toEqual(read(base).gaps);
    }
    expect(states(move(shifted, { "cw-s1": { aside: { all: 0 } } }))).toEqual(["nudged"]);
    expect(states(move(blocked, { "cw-s1": { aside: { all: 0 } } }))).toEqual(["not_printed"]);
  });

  it("changes only its own view, no pipe, and undoes to the same drawing", () => {
    const base = plan();
    const m = move(base, { "cw-s1": { code: { all: 3 }, aside: { all: 6 } } });
    expect(print(m, "s-other").primitives).toEqual(print(base, "s-other").primitives);
    for (const id of Object.keys(base.elements)) if (id !== "v") expect(m.elements[id]).toEqual(base.elements[id]);
    const saved = new K15Model();
    saved.head = { ...base, revision: saved.head.revision };
    const moved = saved.ok({ type: "set_view_properties", viewId: "v", props: { runLabelMoves: { "cw-s1": { aside: { all: 6 } } } } });
    expect(print(saved.head, "s-v").primitives).not.toEqual(print(base, "s-v").primitives);
    saved.ok({ type: "undo", revision: moved.revision });
    expect(print(saved.head, "s-v").primitives).toEqual(print(base, "s-v").primitives);
    expect(viewOf(move(m, {})).props?.runLabelMoves).toBeUndefined();
    expect(print(move(m, {}), "s-v").primitives).toEqual(print(base, "s-v").primitives);
  });

  it("prints on the sheet where the view shows it, and the editor's marks agree", () => {
    const m = move(plan(), { "cw-s1": { aside: { all: 6 } } });
    const onSheet = print(m, "s-v").primitives.filter((p) => p.kind === "text" && p.text === "CW");
    expect(onSheet).toHaveLength(1);
    expect(() => planAutoPartMarks(m, viewOf(m), buildViewScene(m, "v").frame)).not.toThrow();
  });

  it("refuses a distance off the page and an empty move", () => {
    const m = plan();
    for (const bad of [{ aside: { all: 900 } }, { aside: {} }, {}, { aside: { first: 4 } }]) {
      expect(executeCommand(m, { type: "set_view_properties", viewId: "v", props: { runLabelMoves: { "cw-s1": bad } } } as Command).ok).toBe(false);
    }
  });
});

describe("a moved code in its line never vanishes inside the crop", () => {
  // Hot water crosses under the cold just right of its middle.
  const crossed = () => plan(4000, 0, [pipe("hw", at(500, -1500), at(500, 1500), "domestic_hot_water", 2000)]);

  it("slides to the nearest clear spot when a pipe is in the way", () => {
    const base = crossed();
    const mid = read(base).paper(at(0, 0));
    const m = move(base, { "cw-s1": { code: { "0": 10 } } });
    const { codes, gaps } = read(m);
    const code = only(codes);
    expect(code.at.y).toBeCloseTo(mid.y, 6);
    expect(Math.abs(code.at.x - mid.x - 10)).toBeGreaterThan(1);
    expect(Math.abs(code.at.x - mid.x - 10)).toBeLessThan(12);
    expect(gaps).toHaveLength(1);
    expect(states(m)).toEqual(["nudged"]);
  });

  it("prints everywhere along the pipe a person can put it", () => {
    const base = crossed();
    for (let mm = -45; mm <= 45; mm += 3) expect([mm, count(move(base, { "cw-s1": { code: { "0": mm } } }))]).toEqual([mm, 1]);
  });

  it("prints where it was put when no spot is clear", () => {
    // Six crossings, closer together than a code is long.
    const base = plan(1500, 0, [-14, -9, -4, 1, 6, 11].map((mm, i) => pipe(`hw${i}`, at(mm * SCALE, -1500), at(mm * SCALE, 1500), "domestic_hot_water", 2000)));
    expect(count(base)).toBe(0);
    const m = move(base, { "cw-s1": { code: { "0": 3 } } });
    const { codes, paper } = read(m);
    expect(only(codes).at.x).toBeCloseTo(paper(at(0, 0)).x + 3, 6);
    expect(states(m)).toEqual(["placed"]);
  });

  it("shows several codes moved onto each other", () => {
    const m = move(plan(9000, 0, [], 6000), { "cw-s1": { aside: { "0": 5, "1": 5 }, code: { "1": -40 } } });
    expect(states(m)).toEqual(["placed", "placed"]);
  });
});

describe("the crop's edge", () => {
  it.each([750, 200])("prints no code for a run wholly outside the crop, even one offset back inside it (half length %d mm)", (half) => {
    // Just past the top edge. 8 mm down from the pipe is inside the crop.
    const base = plan(1500, 0, [pipe("out", at(-half, 3050), at(half, 3050), "domestic_hot_water")]);
    const m = move(base, { "out-s1": { aside: { "0": -8 } } });
    expect(read(m, "v", "out-s1").codes).toEqual([]);
    expect(print(m, "s-v").primitives.filter((p) => p.kind === "text" && p.text === "HW")).toEqual([]);
    expect(movedRunLabels(m, viewOf(m))).toEqual([{ runId: "out-s1", label: "code", which: 1, result: "outside_crop" }]);
  });

  it("brings a label that crosses the edge inside it, whole", () => {
    // The crop's top edge prints 60 mm above the pipe.
    const m = move(plan(), { "cw-s1": { aside: { all: 59.5 } } });
    const { codes, paper } = read(m);
    const code = only(codes);
    expect(code.at.y - code.size / 2).toBeGreaterThanOrEqual(paper(at(0, 3000)).y);
    expect(paper(at(0, 0)).y - code.at.y).toBeGreaterThan(55);
    expect(states(m)).toEqual(["nudged"]);
  });

  it("says a label put outside it doesn't print, on the view, the sheet and the set", () => {
    const base = plan();
    const m = move(base, { "cw-s1": { aside: { all: 90 } } });
    expect(count(m)).toBe(0);
    // Its pipe stays whole: nothing prints in the line in its place.
    expect(read(m).lines).toHaveLength(1);
    expect(movedRunLabels(m, viewOf(m))).toEqual([{ runId: "cw-s1", label: "code", which: 1, result: "outside_crop" }]);
    const found = only(sheetProof(m, "s-v").findings.filter((f) => f.kind === "moved_label_off_view"));
    expect(found).toMatchObject({ ids: ["cw-s1"], viewId: "v" });
    expect(found.message).toMatch(/outside the crop of view Plan/);
    expect(sheetProof(m, "s-v").counts.moved_label_off_view).toBe(1);
    expect(setProof(m).counts.moved_label_off_view).toBe(1);
    expect(sheetProof(m, "s-other").counts.moved_label_off_view).toBe(0);
    expect(sheetProof(base, "s-v").counts.moved_label_off_view).toBe(0);
  });

  it("says so for a code along a pipe that runs out of the crop", () => {
    const base = plan(9000);
    const m = move(base, { "cw-s1": { code: { all: 70 } } });
    expect(states(m)).toContain("outside_crop");
  });

  it("reports nothing for a plan with no moves", () => {
    expect(movedRunLabels(plan(), viewOf(plan()))).toEqual([]);
  });
});
