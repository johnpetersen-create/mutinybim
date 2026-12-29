// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState, type Revision, type Vec2 } from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { LintEngine, readLintConfig, ruleParamDefaults } from "@permitzip/bim-lint";
import {
  ARCHITECTURE_PACK, BUILDING_CODE_CHECKS, BUILDING_CODE_RULES, BUILDING_CODE_UNVERIFIED_RULE, GARAGE_CLEAR_HEIGHT_RULE, GARAGE_OPENNESS_RULE, GARAGE_VEHICLE_BARRIER_RULE, GUARD_HEIGHT_RULE,
  STAIR_FLIGHT_RISE_RULE, STAIR_HEADROOM_RULE, STAIR_LANDING_RULE, STAIR_RISER_TREAD_RULE, STAIR_WIDTH_RULE, reviewBuildingCode, type CodeCheckItem, type CodeParams,
} from "../src";

import { vehicleDeckGroups } from "../src/building-code";
import { modelScene } from "../src/building-code-geometry";

const IN = 25.4;
const FT = 304.8;
const packs = PackSet.create([ARCHITECTURE_PACK]);
const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [
  { x: x0 * FT, y: y0 * FT }, { x: x1 * FT, y: y0 * FT }, { x: x1 * FT, y: y1 * FT }, { x: x0 * FT, y: y1 * FT },
];

function build(commands: readonly Command[]): ModelState {
  const initial: ModelState = { modelId: "code", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  return withPackSet(packs, () => withUpgradePolicy(() => true, () => commands.reduce((model, command) => {
    const result = executeCommand(model, command);
    if (!result.ok) throw new Error(`${command.type}: ${result.error.message}`);
    return result.model;
  }, initial)));
}

const level = (levelId: string, elevationFt: number): Command => ({ type: "create_level", levelId, name: levelId, elevationMm: elevationFt * FT });
const slab = (elementId: string, levelId: string, outline: Vec2[], thicknessIn: number, mark?: string, holes?: Vec2[][]): Command => ({
  type: "create_element", kind: "slab", elementId, levelId, size: { thicknessMm: thicknessIn * IN },
  placement: { kind: "area", outline, ...(holes ? { holes } : {}) }, ...(mark ? { values: { mark } } : {}),
});
const wall = (elementId: string, levelId: string, a: [number, number], b: [number, number], heightIn: number): Command => ({
  type: "create_element", kind: "wall", elementId, levelId, size: { heightMm: heightIn * IN, thicknessMm: 8 * IN },
  placement: { kind: "line", start: { x: a[0] * FT, y: a[1] * FT }, end: { x: b[0] * FT, y: b[1] * FT } },
});
const beam = (elementId: string, levelId: string, a: [number, number], b: [number, number], depthIn: number): Command => ({
  type: "create_element", kind: "beam", elementId, levelId, size: { widthMm: 24 * IN, depthMm: depthIn * IN },
  placement: { kind: "line", start: { x: a[0] * FT, y: a[1] * FT }, end: { x: b[0] * FT, y: b[1] * FT } },
});
const stair = (elementId: string, levelId: string, topLevel: string, risers: number, form: "straight" | "u_shape", treads = risers / 2 - 1): Command => ({
  type: "create_element", kind: "architecture.stair", elementId, levelId,
  placement: { kind: "line", start: { x: 0, y: 4 * FT }, end: { x: treads * 11 * IN, y: 4 * FT } }, size: { widthMm: 5 * FT },
  values: { "architecture.top_level": topLevel, "architecture.risers": risers, "architecture.stair_form": form, ...(form === "u_shape" ? { "architecture.flight1_risers": risers / 2, "architecture.stair_turn": "left" } : {}) },
});

const defaults = (overrides: Readonly<Record<string, CodeParams>> = {}) => (id: string): CodeParams => {
  const check = BUILDING_CODE_CHECKS.find((c) => c.id === id)!;
  return { ...ruleParamDefaults(check), ...(overrides[id] ?? {}) };
};
const review = (model: ModelState, rules: readonly string[], overrides?: Readonly<Record<string, CodeParams>>) =>
  withPackSet(packs, () => reviewBuildingCode(model, { params: defaults(overrides), rules }));
const pick = (items: readonly CodeCheckItem[], subject: string) => items.find((i) => i.subject === subject);

describe("IBC 2021 1011 stairs", () => {
  // Storey heights from the Kissimmee garage: 24 risers of 6.875 in, upper storeys 22 of 6.6 in.
  const tower = (risers: number, storeyIn: number, form: "straight" | "u_shape") => build([
    level("L1", 0), level("L2", storeyIn / 12),
    slab("floor-1", "L1", rect(-6, -2, 20, 14), 8),
    slab("floor-2", "L2", rect(-6, -2, 20, 14), 8, undefined, [rect(0, 1.5, 18, 12)]),
    stair("st", "L1", "L2", risers, form),
  ]);

  const check = (model: ModelState, ...onlyRules: string[]) => withPackSet(packs, () => {
    const engine = new LintEngine();
    engine.build(model);
    return engine.check({ config: readLintConfig({ ruleset: "issue" }), onlyRules });
  });

  it("does not pass a saved short landing just because the older layout drew it deeper", () => {
    // A saved record from before measured treads. Its 60 in wide U still draws a 60 in landing.
    const original = tower(22, 22 * 6.6, "u_shape");
    const saved = (depth: number, model = original) => ({
      ...model, elements: { ...model.elements, st: { ...model.elements.st!, landingDepthMm: depth } },
    });
    const rule = STAIR_LANDING_RULE;
    const old = saved(24 * IN);
    const [item] = review(old, [rule]);
    expect(item).toMatchObject({
      status: "unverified", subject: "landing 1", required: 60, unit: "in",
      values: { saved_depth_in: 24, drawn_depth_in: 60 },
      message: expect.stringMatching(/saved.*24 in.*drawn.*60 in.*IBC 2021 1011\.6\)\.$/i),
    });
    expect(check(old, BUILDING_CODE_UNVERIFIED_RULE)).toContainEqual(expect.objectContaining({
      severity: "info", elementIds: ["st"], subject: rule + " landing 1 unverified", message: item!.message,
      fix: expect.objectContaining({ hint: expect.stringMatching(/tread and landing depths/) }),
    }));
    expect(review(saved(60 * IN - 2), [rule])).toMatchObject([{ status: "pass", measured: 60 }]);
    expect(review(original, [rule])).toMatchObject([{ status: "pass", measured: 60 }]);
    // The 48 in cap makes both the saved and drawn depths sufficient on a straight stair.
    const straight = tower(22, 22 * 6.6, "straight");
    expect(review(saved(50 * IN, straight), [rule])).toMatchObject([{ status: "pass", required: 48, measured: 60 }]);
  });

  it("reports steep risers and excessive flight rise on the stair itself", () => {
    const rules = [STAIR_RISER_TREAD_RULE, STAIR_FLIGHT_RISE_RULE];
    const steep = check(tower(22, 22 * 7.5, "straight"), ...rules);
    for (const rule of rules) {
      expect(steep).toContainEqual(expect.objectContaining({ rule, elementIds: ["st"], severity: "error" }));
    }
    expect(check(tower(22, 22 * 6.6, "u_shape"), ...rules)).toEqual([]);
  });

  it("passes 6.6 in risers and 11 in treads, and flags 7.5 in risers", () => {
    const ok = review(tower(22, 22 * 6.6, "u_shape"), [STAIR_RISER_TREAD_RULE]);
    expect(pick(ok, "flight 1")).toMatchObject({ status: "pass", measured: 6.6, unit: "in" });
    expect(pick(ok, "flight 1")!.values!.tread_in).toBeGreaterThanOrEqual(11);
    // The floors at the foot and head are level with the stair's levels: every riser is the same.
    expect(pick(ok, "flight 1 uniformity")).toMatchObject({ status: "pass", measured: 0 });
    expect(pick(ok, "flight 2 uniformity")).toMatchObject({ status: "pass", measured: 0 });

    const steep = review(tower(22, 22 * 7.5, "u_shape"), [STAIR_RISER_TREAD_RULE]);
    expect(pick(steep, "flight 1")).toMatchObject({ status: "fail", measured: 7.5, required: 7 });
    expect(pick(steep, "flight 1")!.message).toMatch(/7\.5 in\. exceed 7 in\./);
  });

  it("reads uneven first and last risers from the floor slabs, and says when a floor is missing", () => {
    // A 1 in topping on the lower floor shortens the first riser to 5.6 in: 1 in out against the 3/8 in limit.
    const model = tower(22, 22 * 6.6, "u_shape");
    const topped = build([
      level("L1", 0), level("L2", (22 * 6.6) / 12),
      { ...(slab("floor-1", "L1", rect(-6, -2, 20, 14), 8) as Extract<Command, { type: "create_element" }>), baseOffsetMm: IN } as Command,
      slab("floor-2", "L2", rect(-6, -2, 20, 14), 8, undefined, [rect(0, 1.5, 18, 12)]),
      stair("st", "L1", "L2", 22, "u_shape"),
    ]);
    expect(pick(review(topped, [STAIR_RISER_TREAD_RULE]), "flight 1 uniformity")).toMatchObject({ status: "fail", measured: 1 });
    const bare = { ...model, elements: Object.fromEntries(Object.entries(model.elements).filter(([id]) => id !== "floor-1")) };
    expect(pick(review(bare, [STAIR_RISER_TREAD_RULE]), "flight 1 uniformity")).toMatchObject({ status: "unverified" });
  });

  it("flags a straight flight rising more than 12 ft, and passes the same storey as a U stair", () => {
    const straight = review(tower(22, 22 * 6.6, "straight"), [STAIR_FLIGHT_RISE_RULE]);
    expect(straight).toHaveLength(1);
    expect(straight[0]).toMatchObject({ status: "fail", measured: 12.1, required: 12, unit: "ft" });
    expect(review(tower(22, 22 * 6.6, "u_shape"), [STAIR_FLIGHT_RISE_RULE]).map((i) => i.status)).toEqual(["pass", "pass"]);
  });

  it("checks width against the occupant load a project sets", () => {
    const model = build([level("L1", 0), level("L2", 11), stair("st", "L1", "L2", 20, "u_shape")]);
    const narrow = { ...model, elements: { ...model.elements, st: { ...model.elements.st!, widthMm: 40 * IN } as never } };
    expect(check(narrow, STAIR_WIDTH_RULE)).toMatchObject([{ rule: STAIR_WIDTH_RULE, elementIds: ["st"] }]);
    expect(review(narrow, [STAIR_WIDTH_RULE])[0]).toMatchObject({ status: "fail", measured: 40, required: 44 });
    expect(review(narrow, [STAIR_WIDTH_RULE], { [STAIR_WIDTH_RULE]: { occupant_load: 30 } })[0]).toMatchObject({ status: "pass", required: 36 });
  });

  it("checks the nosing line up to a floor or beam edge between treads", () => {
    // 6.6 in rise per 11 in tread. At 55 in the clearance is 84.4 in.
    // The underside at 124 in extends to 64 in, where the line reaches 45 in.
    const flight = (overhead: Command) => build([
      level("L1", 0), level("L2", 11), overhead, stair("st", "L1", "L2", 20, "straight", 19),
    ]);
    const floor = (endIn: number) => flight(slab("edge", "L2", rect(-6, -2, 20, 14), 8, undefined, [rect(endIn / 12, 1, 19, 7)]));
    const girder = flight(beam("edge", "L2", [52 / 12, 0], [52 / 12, 8], 8));
    for (const model of [floor(64), girder]) {
      expect(review(model, [STAIR_HEADROOM_RULE])).toMatchObject([{
        status: "fail", measured: 79, required: 80, elementIds: ["st", "edge"], at: { x_ft: 5.33 },
      }]);
      expect(check(model, STAIR_HEADROOM_RULE)).toContainEqual(expect.objectContaining({ elementIds: ["edge", "st"] }));
    }
    expect(review(floor(60), [STAIR_HEADROOM_RULE])).toMatchObject([{ status: "pass", measured: 81.4 }]);
  });

  it("measures headroom under a floor left over the flight", () => {
    const open = review(tower(22, 22 * 6.6, "u_shape"), [STAIR_HEADROOM_RULE]);
    expect(open.every((i) => i.status === "pass")).toBe(true);
    const closed = build([level("L1", 0), level("L2", (22 * 6.6) / 12), slab("floor-2", "L2", rect(-6, -2, 20, 14), 8), stair("st", "L1", "L2", 22, "u_shape")]);
    expect(check(closed, STAIR_HEADROOM_RULE)).toContainEqual(expect.objectContaining({ rule: STAIR_HEADROOM_RULE, elementIds: ["floor-2", "st"] }));
    const low = pick(review(closed, [STAIR_HEADROOM_RULE]), "flight 1")!;
    expect(low.status).toBe("fail");
    expect(low.elementIds).toEqual(["st", "floor-2"]);
    expect(low.measured!).toBeLessThan(80);
  });
});

describe("IBC 2021 406 parking garages and 1015 guards", () => {
  // A 60 x 40 ft deck tier, 10 ft floor to floor, a 10 in deck above.
  const garage = (beamDepthIn: number, sideWallIn: number, edge: number | null) => build([
    level("P1", 0), level("P2", 10), level("P3", 20),
    slab("d1", "P1", rect(0, 0, 60, 40), 10, "PARKING DECK P1"),
    slab("d2", "P2", rect(0, 0, 60, 40), 10, "PARKING DECK P2"),
    beam("it", "P2", [30, 0], [30, 40], beamDepthIn),
    // Tier P1: closed east and west, walls of `sideWallIn` north and south.
    wall("we", "P1", [60, 0], [60, 40], 110), wall("ww", "P1", [0, 0], [0, 40], 110),
    wall("ws", "P1", [0, 0], [60, 0], sideWallIn), wall("wn", "P1", [0, 40], [60, 40], sideWallIn),
    // Tier P2 edge: `edge` in high spandrels on three sides, the south side as given.
    wall("s2e", "P2", [60, 0], [60, 40], 42), wall("s2w", "P2", [0, 0], [0, 40], 42), wall("s2n", "P2", [0, 40], [60, 40], 42),
    ...(edge === null ? [] : [wall("s2s", "P2", [0, 0], [60, 0], edge)]),
  ]);

  it("flags 6'-8\" clear height under a beam and passes 7'-2\"", () => {
    const low = review(garage(40, 76, 42), [GARAGE_CLEAR_HEIGHT_RULE]);
    expect(low).toEqual([
      expect.objectContaining({ status: "fail", measured: 80, required: 84, elementIds: ["d1", "it"] }),
      // Nothing above the top deck: a pass with no measurement.
      expect.objectContaining({ status: "pass", elementIds: ["d2"] }),
    ]);
    expect(low[0]!.message).toContain(`6'-8"`);
    const ok = review(garage(26, 76, 42), [GARAGE_CLEAR_HEIGHT_RULE]);
    expect(ok.find((i) => i.elementIds[0] === "d1")).toMatchObject({ status: "pass", measured: 94 });
    // A project's van route at 98 in (ADA 2010 502.5) fails the same beam.
    expect(review(garage(26, 76, 42), [GARAGE_CLEAR_HEIGHT_RULE], { [GARAGE_CLEAR_HEIGHT_RULE]: { min_clear_height_in: 98 } })[0]).toMatchObject({ status: "fail", required: 98 });
  });

  it("reports tier openness and flags 18%", () => {
    // North and south: 120 in tier - 76 in wall - 10 in deck above = 34 in open; 2 x 60 ft x 34 in over 200 ft x 120 in = 17%.
    const closed = review(garage(26, 76, 42), [GARAGE_OPENNESS_RULE]).find((i) => i.subject === "tier P1")!;
    expect(closed.status).toBe("fail");
    expect(closed.values!.open_area_pct).toBeGreaterThan(16);
    expect(closed.values!.open_area_pct).toBeLessThan(18.5);
    expect(closed.values).toMatchObject({ open_length_pct: 60, open_sides: 2, perimeter_ft: 200, tier_height_ft: 10 });
    const open = review(garage(26, 42, 42), [GARAGE_OPENNESS_RULE]).find((i) => i.subject === "tier P1")!;
    expect(open).toMatchObject({ status: "pass" });
    expect(open.values!.open_area_pct).toBeGreaterThan(20);
  });

  it("joins parking slabs transitively at exactly one metre and preserves id order", () => {
    const deck = (id: string, x: number) => slab(id, "P1", rect(0, 0, 10, 10).map((p) => ({ ...p, x: p.x + x })), 6, "PARKING");
    const model = build([level("P1", 0), deck("c", 0), deck("a", 8096), deck("b", 4048), deck("d", 12145)]);
    withPackSet(packs, () => {
      expect(vehicleDeckGroups(modelScene(model).scene, "P1", ["parking"])).toEqual([["a", "b", "c"], ["d"]]);
    });
  });

  it("measures a second garage on the same level apart, and leaves a sloped ramp unverified", () => {
    const base = garage(26, 76, 42);
    const more: Command[] = [
      // An open surface lot 200 ft away on the same level: its own tier, which must not dilute the garage's.
      slab("lot", "P1", rect(260, 0, 300, 40), 6, "SURFACE PARKING"),
      {
        type: "create_element", kind: "slab", elementId: "ramp", levelId: "P1", size: { thicknessMm: 6 * IN },
        placement: { kind: "area", outline: rect(400, 0, 460, 20), slope: { directionDeg: 0, rise: 0.05 } }, values: { mark: "PARKING RAMP" },
      },
    ];
    const model = more.reduce((m, c) => {
      const r = withPackSet(packs, () => withUpgradePolicy(() => true, () => executeCommand(m, c)));
      if (!r.ok) throw new Error(r.error.message);
      return r.model;
    }, base);
    const tiers = review(model, [GARAGE_OPENNESS_RULE]);
    expect(tiers.map((i) => i.elementIds.join(",")).sort()).toEqual(["d1", "d2", "lot", "ramp"]);
    expect(tiers.find((i) => i.elementIds[0] === "d1")).toMatchObject({ status: "fail", subject: "tier P1" });
    expect(tiers.find((i) => i.elementIds[0] === "lot")).toMatchObject({ status: "pass", subject: "tier P1" });
    expect(tiers.find((i) => i.elementIds[0] === "ramp")).toMatchObject({ status: "unverified", subject: "slab not measured" });
    const ramp = review(model, [GARAGE_CLEAR_HEIGHT_RULE, GARAGE_VEHICLE_BARRIER_RULE, GUARD_HEIGHT_RULE]).filter((i) => i.elementIds[0] === "ramp");
    expect(ramp.map((i) => [i.rule, i.status])).toEqual([
      [GUARD_HEIGHT_RULE, "unverified"], [GARAGE_CLEAR_HEIGHT_RULE, "unverified"], [GARAGE_VEHICLE_BARRIER_RULE, "unverified"],
    ]);
    expect(ramp[0]!.message).toContain("it slopes");
    // Four checks share the ramp, three even share a subject. Accepting one must leave three visible.
    const missing = withPackSet(packs, () => {
      const engine = new LintEngine();
      engine.build(model);
      return engine.check({ config: readLintConfig({ ruleset: "issue" }), onlyRules: [BUILDING_CODE_UNVERIFIED_RULE] });
    }).filter((f) => f.elementIds[0] === "ramp");
    expect(new Set(missing.map((f) => f.id)).size).toBe(4);
    expect(missing.map((f) => f.subject).sort()).toEqual([
      `${GARAGE_CLEAR_HEIGHT_RULE} deck not measured unverified`,
      `${GARAGE_OPENNESS_RULE} slab not measured unverified`,
      `${GARAGE_VEHICLE_BARRIER_RULE} slab not measured unverified`,
      `${GUARD_HEIGHT_RULE} slab not measured unverified`,
    ]);
  });

  it("tells a low barrier (fail) from no barrier modelled (unverified), and passes a 42 in spandrel", () => {
    const south = (edge: number | null) => review(garage(26, 76, edge), [GARAGE_VEHICLE_BARRIER_RULE, GUARD_HEIGHT_RULE])
      .filter((i) => i.elementIds[0] === "d2" && i.subject.endsWith("edge 1"));
    expect(south(24).map((i) => [i.rule, i.status, i.measured])).toEqual([[GUARD_HEIGHT_RULE, "fail", 24], [GARAGE_VEHICLE_BARRIER_RULE, "fail", 24]]);
    expect(south(36).map((i) => [i.rule, i.status])).toEqual([[GUARD_HEIGHT_RULE, "fail"], [GARAGE_VEHICLE_BARRIER_RULE, "pass"]]);
    expect(south(null).map((i) => i.status)).toEqual(["unverified", "unverified"]);
    expect(south(42).map((i) => i.status)).toEqual(["pass", "pass"]);
  });

  it("reports fails and unverified items as lint findings, and passes as nothing", () => {
    const model = garage(40, 76, null);
    const findings = withPackSet(packs, () => {
      const engine = new LintEngine();
      engine.build(model);
      return engine.check({ config: readLintConfig({ ruleset: "issue" }), onlyRules: BUILDING_CODE_RULES.map((c) => c.id) });
    });
    const items = review(model, BUILDING_CODE_CHECKS.map((c) => c.id)).filter((i) => i.status !== "pass");
    expect(findings).toHaveLength(items.length);
    expect(findings.find((f) => f.rule === GARAGE_CLEAR_HEIGHT_RULE)).toMatchObject({ severity: "error", elementIds: ["d1", "it"], subject: "deck" });
    expect(findings.find((f) => f.rule === GARAGE_OPENNESS_RULE)).toMatchObject({ severity: "warning", subject: "tier P1" });
    expect(findings.filter((f) => f.rule === GARAGE_VEHICLE_BARRIER_RULE)).toEqual([]);
    expect(findings.filter((f) => f.rule === BUILDING_CODE_UNVERIFIED_RULE).map((f) => [f.severity, f.subject]).sort()).toEqual([
      ["info", `${GARAGE_VEHICLE_BARRIER_RULE} deck edge 1 unverified`],
      ["info", `${GUARD_HEIGHT_RULE} slab edge 1 unverified`],
    ]);
  });

  it("keeps missing evidence separate from measured failures and respects each check's settings when run alone", () => {
    const lint = (edge: number | null, onlyRules: string[], override = {}) => withPackSet(packs, () => {
      const engine = new LintEngine();
      engine.build(garage(40, 76, edge));
      return engine.check({
        config: readLintConfig({ ruleset: "issue", rule_overrides: { [GARAGE_VEHICLE_BARRIER_RULE]: override } }),
        onlyRules,
      });
    });
    const info = [BUILDING_CODE_UNVERIFIED_RULE];
    const missing = lint(null, info);
    const low = lint(24, [GARAGE_VEHICLE_BARRIER_RULE]);
    expect(low).toEqual([expect.objectContaining({ severity: "error", subject: "deck edge 1" })]);
    expect(missing.map((f) => f.id)).not.toContain(low[0]!.id);
    expect(lint(42, [...info, GARAGE_VEHICLE_BARRIER_RULE])).toEqual([]);
    for (const override of [{ enabled: false }, { params: { vehicle_area_words: ["airfield"] } }]) {
      expect(lint(null, info, override)).toEqual([expect.objectContaining({ subject: `${GUARD_HEIGHT_RULE} slab edge 1 unverified` })]);
    }
  });
});

describe("a body that can't be read", () => {
  const model = build([level("L1", 0), level("L2", 11), slab("floor-1", "L1", rect(-6, -2, 20, 14), 8), stair("st", "L1", "L2", 20, "u_shape")]);
  const fault = () => { throw new Error("injected fault"); };
  let logged: jest.SpyInstance;
  beforeEach(() => { logged = jest.spyOn(console, "error").mockImplementation(() => undefined); });
  afterEach(() => logged.mockRestore());

  const checkWith = (rule: (typeof BUILDING_CODE_RULES)[number]) => {
    const engine = new LintEngine([{ ...rule, run: (ctx, el) => rule.run({ ...ctx, obstaclesNear: (box) => ctx.obstaclesNear(box).map((b) => ({ ...b, pieces: fault })) }, el) }]);
    engine.build(model);
    return engine.check({ config: readLintConfig({ ruleset: "issue" }) });
  };

  it("stops the check that needed it, and lint says so instead of measuring without it", () => withPackSet(packs, () => {
    const rule = BUILDING_CODE_RULES.find((r) => r.id === STAIR_RISER_TREAD_RULE)!;
    const found = checkWith(rule);
    expect(found).toMatchObject([{ rule: STAIR_RISER_TREAD_RULE, elementIds: ["st"], subject: "not-checked" }]);
    expect(found[0]!.message).toMatch(/not checked for .*The check failed: injected fault$/);
  }));

  it("is reported by the missing-evidence rule when it runs without the others", () => withPackSet(packs, () => {
    const rule = BUILDING_CODE_RULES.find((r) => r.id === BUILDING_CODE_UNVERIFIED_RULE)!;
    expect(checkWith(rule)).toContainEqual(expect.objectContaining({ rule: BUILDING_CODE_UNVERIFIED_RULE, elementIds: ["st"], subject: "not-checked", message: "st's missing evidence not listed. The check failed: injected fault" }));
  }));

  it("isn't dropped when it is a part whose size formula reads a missing parameter", () => {
    const type = { id: "beam-type", version: 1, authoredRev: {}, kind: "part_type", definition: {
      familyName: "Overhead", typeName: "Box", category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
      geometry: [{ kind: "box", center: [0, 0, 0], size: [{ formula: "missing + 1" }, 300, 300] }], symbol: [], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "test" },
    } };
    const part = { id: "overhead", version: 1, authoredRev: {}, kind: "part", typeId: "beam-type", levelId: "L1", position: { x: 600, y: 4 * FT }, offsetMm: 1500, rotation: 0, values: {}, mark: "OH-1" };
    const items = review({ ...model, elements: { ...model.elements, "beam-type": type, overhead: part } as unknown as ModelState["elements"] }, [STAIR_HEADROOM_RULE]);
    expect(items).toContainEqual(expect.objectContaining({ status: "unverified", elementIds: ["overhead"], message: expect.stringMatching(/^overhead's body couldn't be read.*missing/) }));
  });

  it("is listed as unverified by a script's review, beside what could be measured", () => {
    const damaged = { ...model, elements: { ...model.elements, "floor-1": new Proxy(model.elements["floor-1"]!, { get: (t, k) => (k === "outline" ? fault() : Reflect.get(t, k)) }) } };
    const items = review(damaged, [STAIR_WIDTH_RULE]);
    expect(items).toContainEqual(expect.objectContaining({ rule: BUILDING_CODE_UNVERIFIED_RULE, status: "unverified", elementIds: ["floor-1"], message: "floor-1's body couldn't be read, so nothing near it was checked against it: injected fault" }));
    expect(items.some((i) => i.rule === STAIR_WIDTH_RULE && i.status === "pass")).toBe(true);
  });
});
