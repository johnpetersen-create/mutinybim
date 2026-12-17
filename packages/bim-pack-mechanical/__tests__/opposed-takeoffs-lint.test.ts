/**
 * @jest-environment node
 *
 * #1247: the kernel accepts takeoffs on opposite faces of a duct at one
 * station. On a level main that is an opposed takeoff, which Mechanical
 * flags as a warning (`duct-opposed-takeoffs`); branches leaving a riser
 * north and south at one height are the usual shaft layout and are not
 * flagged. Fails on the old code: the level-main pair below was refused
 * (`tap_spacing`), and the rule didn't exist.
 */
import { DEFAULT_SETTINGS, planCommit, validateModel, type Command, type ModelState, type RunSize } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { DUCT_OPPOSED_TAKEOFFS_RULE_ID, opposedTakeoffRules } from "../src/lint/opposed-takeoffs";

const FT = 304.8;
const IN = 25.4;
const SA = { id: "sys-sa", kind: "supply_air" as const, name: "Supply Air" };
const MAIN: RunSize = { shape: "rect", width: 24 * IN, height: 12 * IN };
const RISER: RunSize = { shape: "rect", width: 12 * IN, height: 12 * IN };
const BR: RunSize = { shape: "rect", width: 8 * IN, height: 6 * IN };

let k = 0;
function ok(model: ModelState, command: Command): ModelState {
  const d = planCommit(model, [], { idempotencyKey: `ot-${++k}`, baseRevision: model.revision, actor: { id: "avery", name: "Avery", kind: "human" }, command }, () => "2026-12-17T00:00:00.000Z");
  if (!d.ok) throw new Error(`${command.type}: ${d.error.message}`);
  return d.model;
}
function base(): ModelState {
  const m: ModelState = { modelId: "ot", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  return ok(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
}
function lint(m: ModelState) {
  const engine = new LintEngine(opposedTakeoffRules);
  engine.build(m);
  return engine.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => f.rule === DUCT_OPPOSED_TAKEOFFS_RULE_ID);
}
const side = (id: string, trunk: string, x: number, y: number, h = 10 * FT): Command => ({
  type: "route_run", idPrefix: id, levelId: "lvl-1", domain: "duct", size: BR, elevationMm: h, system: SA,
  from: { kind: "run_branch", segmentId: trunk }, points: [{ x, y: 0 }, { x, y }],
});

describe("duct-opposed-takeoffs (#1247)", () => {
  it("warns (does not refuse) two side takeoffs leaving opposite sides of a level main at one station", () => {
    let m = ok(base(), { type: "route_run", idPrefix: "M", levelId: "lvl-1", domain: "duct", size: MAIN, elevationMm: 10 * FT, system: SA, points: [{ x: 0, y: 0 }, { x: 40 * FT, y: 0 }] });
    m = ok(m, side("N", "M-s1", 20 * FT, 8 * FT));
    m = ok(m, side("S", "M-s1", 20 * FT, -8 * FT));
    expect(validateModel(m).filter((i) => i.code === "tap_spacing")).toEqual([]);
    const found = lint(m);
    expect(found).toHaveLength(1);
    expect(found[0]?.severity).toBe("warning");
    expect(found[0]?.message).toMatch(/^Opposed takeoffs 0'-0" apart on .*\. Check airflow balance or stagger them by 1'-11 5\/8"$/);
  });

  it("says nothing once the opposed takeoffs are staggered by the spacing", () => {
    let m = ok(base(), { type: "route_run", idPrefix: "M", levelId: "lvl-1", domain: "duct", size: MAIN, elevationMm: 10 * FT, system: SA, points: [{ x: 0, y: 0 }, { x: 40 * FT, y: 0 }] });
    m = ok(m, side("N", "M-s1", 15 * FT, 8 * FT));
    m = ok(m, side("S", "M-s1", 15 * FT + DEFAULT_SETTINGS.minTapSpacingMm, -8 * FT));
    expect(lint(m)).toEqual([]);
  });

  it("says nothing on a riser: branches north and south at one height are the shaft layout", () => {
    let m = ok(base(), { type: "route_run", idPrefix: "R", levelId: "lvl-1", domain: "duct", size: RISER, elevationMm: 0, system: SA, points: [{ x: 0, y: 0 }, { x: 0, y: 0, elevationMm: 12 * FT }] });
    const off = (id: string, y: number): Command => ({ type: "route_run", idPrefix: id, levelId: "lvl-1", domain: "duct", size: BR, elevationMm: 9 * FT, system: SA, from: { kind: "run_branch", segmentId: "R-s1" }, points: [{ x: 0, y: 0 }, { x: 0, y }] });
    m = ok(m, off("N", 4 * FT));
    m = ok(m, off("S", -4 * FT));
    expect(validateModel(m)).toEqual([]);
    expect(lint(m)).toEqual([]);
  });
});
