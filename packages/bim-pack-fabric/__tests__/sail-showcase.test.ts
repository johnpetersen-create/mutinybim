/**
 * @jest-environment node
 *
 * FAB-002: one sail drawn and tabulated from one case. Edit the case and the
 * lines move with the numbers; break it and neither shows an old answer.
 */
import { exportIfc } from "@permitzip/bim-ifc";
import { createAddOnPreviewModel } from "@permitzip/bim-first-party/add-on-preview";
import { showcaseInUnits } from "@permitzip/bim-first-party/seed";
import { buildSheetSceneFor, evaluateChart, executeCommand, sceneToSvg, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { PackSet } from "@permitzip/bim-kernel/packs";
import { installedFirstPartyPacks, withPackSet } from "@permitzip/bim-pack";
import { FABRIC_SAIL_IDS, FABRIC_SHEET, FABRIC_SHOWCASE_SAIL, addOnPack, fabricShowcaseCommands, sailSheetOptions, sailToGround, solveCableNet, traceNet, type SailToGround, type SailToGroundInput } from "../src";

const packs = PackSet.create([...installedFirstPartyPacks(), addOnPack]);
const seeded = createAddOnPreviewModel("fabric-sail", { optIn: [addOnPack] });

const solve = (input: SailToGroundInput): SailToGround => {
  const r = sailToGround(input);
  if (!r.ok) throw new Error(r.reason);
  return r.ground;
};
const sceneOf = (model: ModelState) => withPackSet(packs, () => buildSheetSceneFor(model, FABRIC_SAIL_IDS.sheetId, { projectName: "Showcase" }));
const printed = (model: ModelState) => sceneToSvg(sceneOf(model)).replace(/\u00a0/g, " ");
const chartOf = (model: ModelState, viewId: string) => {
  const view = model.elements[viewId];
  if (view?.kind !== "view" || !view.props?.chart) throw new Error(`no chart ${viewId}`);
  const def = view.props.chart;
  return withPackSet(packs, () => evaluateChart(model, def));
};
const withSail = (model: ModelState, input: unknown): ModelState => {
  const r = withPackSet(packs, () =>
    withUpgradePolicy(() => true, () =>
      executeCommand(model, { type: "edit_field_block", itemId: FABRIC_SAIL_IDS.blockId, calc: { template: FABRIC_SHEET.sailToGround, options: sailSheetOptions(input as SailToGroundInput) } }),
    ),
  );
  if (!r.ok) throw new Error(JSON.stringify(r));
  return JSON.parse(JSON.stringify(r.model)) as ModelState;
};
const moveStay = (to: readonly [number, number, number]): SailToGroundInput => ({
  ...FABRIC_SHOWCASE_SAIL,
  masts: FABRIC_SHOWCASE_SAIL.masts.map((m, i) => (i === 0 ? { ...m, stays_m: [to, ...m.stays_m.slice(1)] } : m)),
});

describe("FAB-002", () => {
  it("locates each modeled example at its requested world origin on the host level", () => {
    const commands = fabricShowcaseCommands({ levelId: "canopy", idPrefix: "east", origin: { x: 15000, y: -20000 } });
    expect(commands.find((c) => c.elementId === "east-fab002-M1")).toMatchObject({
      levelId: "canopy", placement: { start: { x: 18400, y: -16600 }, end: { x: 18000, y: -17000 } },
    });
  });
  it("reads the six model records for the drawings, refuses a detached stay and recalculates when its foot moves", () => {
    const elementId = "fabric-fab002-M1-stay-1";
    const record = seeded.elements[elementId];
    if (!record || !("levelId" in record) || !record.levelId) throw new Error("no stay on a level");
    const move = (headX: number): ModelState => {
      const placement = { kind: "line", levelId: record.levelId,
        start: { x: -19000, y: -19800 }, end: { x: headX, y: -21000 },
        startOffsetMm: 0, endOffsetMm: 0, lateral: "center", vertical: "bottom" };
      const r = withPackSet(packs, () => withUpgradePolicy(() => true, () => executeCommand(seeded, { type: "set_element_placement", elementId, placement })));
      if (!r.ok) throw new Error(JSON.stringify(r));
      return r.model;
    };
    const moved = move(-21000);
    const mark = solve(moveStay([5, 4.2, 0])).case_mark;
    expect(printed(moved).split(mark)).toHaveLength(4);
    for (const view of [FABRIC_SAIL_IDS.planViewId, FABRIC_SAIL_IDS.elevationViewId]) {
      const plan = chartOf(moved, view);
      expect(plan.reads.ids).toEqual(expect.arrayContaining(["fabric-fab002-M1", "fabric-fab002-M2", elementId, "fabric-fab002-M1-stay-2", "fabric-fab002-M2-stay-1", "fabric-fab002-M2-stay-2"]));
      const broken = chartOf(move(-21001), view);
      expect("refused" in broken && broken.refused).toMatch(/must meet/);
      const elements = { ...moved.elements };
      delete elements[elementId];
      const gone = chartOf({ ...moved, elements }, view);
      expect("refused" in gone && gone.refused).toMatch(/must meet/);
    }
  });

  it("exports each mast and stay as a swept solid", () => {
    const model = { ...seeded, elements: Object.fromEntries(Object.entries(seeded.elements).filter(([id, el]) => el.kind === "level" || id.startsWith("fabric-fab002-M"))) };
    const file = withPackSet(packs, () => exportIfc({ model, project: { id: "fabric", name: "Sail" }, timeStamp: "2026-12-11T10:00:00Z" }));
    expect(file.text.match(/=\s*IFCMEMBER\(/gi)).toHaveLength(6);
    expect(file.text.match(/=\s*IFCSWEPTDISKSOLID\(/gi)).toHaveLength(6);
  });


  it.each(["metric", "imperial"] as const)("prints the sail and its forces in %s units, clear of each other", (units) => {
    const model = showcaseInUnits(seeded, units);
    const scene = sceneOf(model);
    const svg = printed(model);
    const g = solve(FABRIC_SHOWCASE_SAIL);
    const foot = g.masts[0]?.compression_kN ?? Number.NaN;
    expect(svg).toContain(units === "metric" ? foot.toFixed(3) : (foot * 0.2248089431).toFixed(3));
    expect(svg).toMatch(units === "metric" ? /M1 foot: \d+\.\d\d kN/i : /M1 foot: \d+\.\d\d kip/i);
    expect(svg).not.toMatch(/refused:|labels? do(es)?n't fit|off the chart/i);
    // The case and its mark: once in the table, once under each drawing.
    expect(svg.split(g.case_mark)).toHaveLength(4);
    expect(svg.match(/Pre-tension only/gi)?.length).toBeGreaterThanOrEqual(3);
    // The drawing reads in the same units as the table.
    expect(/across \(m\)/i.test(svg)).toBe(units === "metric");
    const block = scene.itemBounds?.[FABRIC_SAIL_IDS.blockId];
    const note = (id: string) => {
      const found = (scene.textBlocks ?? []).find((b) => b.itemId === id);
      if (!found) throw new Error(`no note ${id}`);
      return { top: found.origin.y, bottom: found.origin.y + found.layout.height };
    };
    const tryIt = note("fabric-fab002-try");
    if (!block) throw new Error("no table");
    // The elevation's frame runs from 243 to 371 mm: the table ends above it and the notes start below.
    expect(block.y + block.h).toBeLessThan(242);
    expect(tryIt.top).toBeGreaterThan(385);
    expect(tryIt.bottom).toBeLessThan(note("fabric-fab002-scope").top);
    expect(block.x + block.w).toBeLessThan(scene.paper.x - 110);
  });

  it("draws every cable, mast and stay where the solve puts it", () => {
    const plan = chartOf(seeded, FABRIC_SAIL_IDS.planViewId);
    if ("refused" in plan) throw new Error(plan.refused);
    const g = solve(FABRIC_SHOWCASE_SAIL);
    const drawn = (layer: string) => plan.drawing.series.filter((s) => s.layerId === layer);
    expect(drawn("masts")).toHaveLength(2);
    expect(drawn("stays")).toHaveLength(4);
    expect(drawn("ground")[0]?.points).toHaveLength(g.ground.length);
    const net = drawn("net")[0]?.points ?? [];
    for (const p of Object.values(g.net.nodes_m)) expect(net.some((q) => q && Math.hypot(q.x - p[0], q.y - p[1]) < 1e-9)).toBe(true);
  });

  it("moves the lines with the numbers when the case is edited", () => {
    const before = chartOf(seeded, FABRIC_SAIL_IDS.elevationViewId);
    const edited = withSail(seeded, moveStay([5, 4.2, 0]));
    const after = chartOf(edited, FABRIC_SAIL_IDS.elevationViewId);
    if ("refused" in before || "refused" in after) throw new Error("refused");
    expect(after.drawing.series).not.toEqual(before.drawing.series);
    expect(after.reads.ids).toContain(FABRIC_SAIL_IDS.blockId);
    expect(printed(edited)).not.toBe(printed(seeded));
  });

  it("shows the reason and no old forces when the case is broken", () => {
    const old = (solve(FABRIC_SHOWCASE_SAIL).masts[0]?.compression_kN ?? 0).toFixed(3);
    const metric = showcaseInUnits(seeded, "metric");
    expect(printed(metric)).toContain(old);
    const logged = jest.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const broken = withSail(metric, moveStay([1, 1.4, 0]));
      const plan = chartOf(broken, FABRIC_SAIL_IDS.planViewId);
      expect("refused" in plan && plan.refused).toMatch(/push/i);
      const svg = printed(broken);
      expect(svg).toMatch(/refused:/i);
      expect(svg).not.toContain(old);
    } finally {
      logged.mockRestore();
    }
  });

  it("the three things to try do what the sheet says", () => {
    const start = solve(FABRIC_SHOWCASE_SAIL);
    const closer = solve({ ...FABRIC_SHOWCASE_SAIL, masts: FABRIC_SHOWCASE_SAIL.masts.map((m) => ({ ...m, stays_m: m.stays_m.map((p) => [(p[0] + m.base_m[0]) / 2, (p[1] + m.base_m[1]) / 2, 0] as const) })) });
    expect(closer.masts[0]?.stays[0]?.tension_kN).toBeGreaterThan(start.masts[0]?.stays[0]?.tension_kN ?? Infinity);
    expect(closer.masts[0]?.compression_kN).toBeGreaterThan(start.masts[0]?.compression_kN ?? Infinity);

    const wrongSide = sailToGround(moveStay([1, 1.4, 0]));
    expect(!wrongSide.ok && wrongSide.reason).toMatch(/would have to push/);

    const level = { ...FABRIC_SHOWCASE_SAIL, net: { ...FABRIC_SHOWCASE_SAIL.net, anchors_m: Object.fromEntries(Object.entries(FABRIC_SHOWCASE_SAIL.net.anchors_m).map(([id, p]) => [id, [p[0], p[1], 2.5] as const])) } };
    expect(solve(level).net.planar).toBe(true);
    expect(printed(withSail(seeded, level))).toMatch(/WARNING: FLAT/i);
  });
});

describe("two cases never share a drawing", () => {
  const metric = showcaseInUnits(seeded, "metric");
  const heavier = (load_case: string): SailToGroundInput => ({ ...FABRIC_SHOWCASE_SAIL, load_case, net: { ...FABRIC_SHOWCASE_SAIL.net, loads_kN: { N_3_3: [0, 0, -5] } } });
  const run = (model: ModelState, ...commands: readonly object[]): ModelState =>
    commands.reduce<ModelState>((m, command) => {
      const r = withPackSet(packs, () => withUpgradePolicy(() => true, () => executeCommand(m, command as Parameters<typeof executeCommand>[1])));
      if (!r.ok) throw new Error(JSON.stringify(r));
      return JSON.parse(JSON.stringify(r.model)) as ModelState;
    }, model);
  const secondBlock = (sail: SailToGroundInput) => [
    { type: "create_sheet", sheetId: "other-sheet", number: "FAB-B", name: "Other case", discipline: "structure" },
    { type: "add_field_block", itemId: "other-block", sheetId: "other-sheet", at: { x: 80, y: 80 }, block: { template: "Sail to ground", title: "Other", calc: { template: FABRIC_SHEET.sailToGround, options: sailSheetOptions(sail) } } },
  ];
  /** The sheet's plan drawn again with some of its parts reading the second block, in place of the first. */
  const redrawn = (model: ModelState, parts: readonly string[], block = "other-block") => {
    const view = model.elements[FABRIC_SAIL_IDS.planViewId];
    if (view?.kind !== "view" || !view.props?.chart) throw new Error("no plan");
    const chart = { ...view.props.chart, sources: view.props.chart.sources.map((s) => (parts.includes(s.id) ? { ...s, params: { ...s.params, block } } : s)) };
    return run(
      model,
      { type: "remove_viewport", viewportId: `${FABRIC_SAIL_IDS.planViewId}-vp` },
      { type: "create_view", viewId: "other-plan", name: "Other plan", viewType: "chart", props: { discipline: "structure", chart } },
      { type: "place_viewport", viewportId: "other-plan-vp", sheetId: FABRIC_SAIL_IDS.sheetId, viewId: "other-plan", center: { x: 208, y: 253 } },
    );
  };
  const footLabel = (sail: SailToGroundInput) => `M1 foot: ${Math.hypot(...(solve(sail).ground[0]?.force_kN ?? [0, 0, 0])).toFixed(2)} kN`.toUpperCase();
  const all = ["net", "stays", "masts", "pins", "ground"];

  it.each(["ANOTHER CASE", FABRIC_SHOWCASE_SAIL.load_case])("refuses one drawing that reads two blocks, the second named %s", (name) => {
    const sail = heavier(name);
    const model = redrawn(run(metric, ...secondBlock(sail)), ["ground"]);
    const plan = chartOf(model, "other-plan");
    expect("refused" in plan && plan.refused).toMatch(/mixes more than one load case/);
    expect("refused" in plan && plan.refused).toContain(solve(sail).case_mark);
    expect(plan.reads.ids).toEqual(expect.arrayContaining([FABRIC_SAIL_IDS.blockId, "other-block"]));
    const svg = printed(model).toUpperCase();
    expect(svg).not.toContain(footLabel(sail));
    expect(svg).toContain("MIXES MORE THAN ONE LOAD CASE");
  });

  it("refuses two blocks even while they hold the same sail, since either can be edited", () => {
    const plan = chartOf(redrawn(run(metric, ...secondBlock(FABRIC_SHOWCASE_SAIL)), ["ground"]), "other-plan");
    expect("refused" in plan && plan.refused).toMatch(/mixes more than one load case/);
  });

  it("prints the other mark under a whole drawing of another case, even with the same name", () => {
    const sail = heavier(FABRIC_SHOWCASE_SAIL.load_case);
    const svg = printed(redrawn(run(metric, ...secondBlock(sail)), all)).toUpperCase();
    expect(svg).toContain(footLabel(sail));
    // The table and the elevation still carry the first case's mark.
    expect(svg.split(solve(sail).case_mark)).toHaveLength(2);
    expect(svg.split(solve(FABRIC_SHOWCASE_SAIL).case_mark)).toHaveLength(3);
  });

  it("refuses a drawing whose block isn't there", () => {
    const plan = chartOf(redrawn(metric, ["ground"], "gone"), "other-plan");
    expect("refused" in plan && plan.refused).toMatch(/isn't there/);
  });
});

describe("one pen stroke", () => {
  it("covers every cable of a net and steps only along cables, in separate pieces too", () => {
    const cables = [["A", "x"], ["x", "y"], ["y", "B"], ["x", "C"], ["D", "z"], ["z", "E"]] as const;
    const r = solveCableNet({
      anchors_m: { A: [0, 0, 0], B: [4, 0, 1], C: [1, 3, 0], D: [10, 0, 0], E: [12, 0, 0] },
      branches: cables.map(([from, to]) => ({ from, to, q_kN_per_m: 1 })),
    });
    if (!r.ok) throw new Error(r.reason);
    const key = (a: string, b: string) => [a, b].sort().join();
    const real = new Set(cables.map(([a, b]) => key(a, b)));
    const strokes = traceNet(r.solution);
    expect(strokes).toHaveLength(2);
    const walked = strokes.flatMap((s) => s.slice(1).map((n, i) => key(s[i] ?? "", n)));
    expect(new Set(walked)).toEqual(real);
  });
});
