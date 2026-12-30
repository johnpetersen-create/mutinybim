/**
 * @jest-environment node
 *
 * The drainage lint pack (ROADMAP P4 / P5). Each rule fires on its fixture and
 * clears on the fix an engineer would make; a model with no sewer connection,
 * pump or valve gets nothing from the pack. The pack did not exist before this
 * change, so every "fires" case fails on the old code (nothing to import, and
 * no rule in the engine says any of this).
 */
import type { Command, ModelState } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine, lintEdit, type Finding } from "@permitzip/bim-lint";
import { drainageRules } from "../src/lint/drainage";
import { DrainageBuilding } from "../../bim-kernel/__tests__/drainage-fixtures";

function findings(model: ModelState): Finding[] {
  const e = new LintEngine(drainageRules);
  e.build(model, []);
  return e.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "issue" } });
}

function byRule(model: ModelState): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const f of findings(model)) out.set(f.rule, [...(out.get(f.rule) ?? []), f.message]);
  return out;
}

describe("drainage lint pack", () => {
  it("a building with drains but no sewer connection, pump or valve gets no drainage findings", () => {
    const b = new DrainageBuilding();
    b.drains("bsmt", "lvl-b", 3, 8);
    b.rows("row", 10, 40);
    expect(findings(b.head)).toEqual([]);
  });

  it("6144: raising the manhole above the basement floor flips the basement to needs a sewage pump and a backwater valve; Level 1 stays clear", () => {
    const b = new DrainageBuilding();
    b.manhole({ invertFt: -12, rimFt: -12, confidence: "verified" });
    b.drains("bsmt", "lvl-b", 3, 8);
    b.drains("l1", "lvl-1", 4, 6);
    expect(findings(b.head)).toEqual([]);

    b.setValues("mh-1", { sewer_invert: -8.5 * 304.8, sewer_rim: -2 * 304.8 });
    const fired = byRule(b.head);
    expect(fired.get("sewer-floor-needs-pump")).toEqual(['Basement (floor -10\'-0") is below the sewer at MH-1 (invert -8\'-6"): 3 drainage loads can\'t drain by gravity and need a sewage pump (IPC 712.1)']);
    expect(fired.get("sewer-floor-needs-backwater")).toEqual(['Basement (floor -10\'-0") is below the manhole cover at MH-1 (-2\'-0"): 3 drainage loads need a backwater valve (IPC 715.1)']);
    const pumpFinding = findings(b.head).find((f) => f.rule === "sewer-floor-needs-pump");
    expect(pumpFinding?.elementIds).toEqual(["lvl-b", "mh-1"]);
    expect(pumpFinding?.at.level).toBe("Basement");
    expect(pumpFinding?.fix?.tool).toBe("bim_edit_load_point");
  });

  it("checks the basement against its own sewer and flags both risks when reassigned uphill", () => {
    const b = new DrainageBuilding();
    b.manhole({ invertFt: -12, rimFt: -11, confidence: "verified" }, "mh-1", "MH-1");
    b.manhole({ invertFt: -8.5, rimFt: -2, confidence: "verified" }, "mh-2", "MH-2");
    b.drains("upper", "lvl-1", 1, 2, "mh-2");
    b.ok({ type: "create_load", loads: [{ id: "deep", service: "sanitary", anchor: { kind: "point", levelId: "lvl-b", position: { x: 0, y: 0 } }, values: { dfu: 4 }, servedBy: "mh-1" }] });
    expect(findings(b.head)).toEqual([]);
    const engine = new LintEngine(drainageRules);
    const previous = b.head;
    engine.build(previous, []);
    b.ok({ type: "edit_load_point", loadId: "deep", servedBy: "mh-2" });
    expect(findings(b.head).map((f) => [f.rule, f.elementIds])).toEqual([
      ["sewer-floor-needs-pump", ["lvl-b", "mh-2"]],
      ["sewer-floor-needs-backwater", ["lvl-b", "mh-2"]],
    ]);
    // A source edit touches the load alone. The remote manhole must still be checked.
    engine.advance(b.head, ["deep"]);
    const scoped = engine.run({ box: null, documents: [], changed: ["deep"] }, { config: { ...DEFAULT_LINT_CONFIG, ruleset: "issue" }, previous });
    expect(scoped).toEqual(findings(b.head));
    expect(scoped.map(f => [f.ruleVersion, f.dependencyIds])).toEqual([["2", ["deep"]], ["2", ["deep"]]]);
    const uphill = b.head;
    b.ok({ type: "edit_load_point", loadId: "deep", servedBy: "mh-1" });
    engine.advance(b.head, ["deep"]);
    expect(engine.run({ box: null, documents: [], changed: ["deep"] }, { config: { ...DEFAULT_LINT_CONFIG, ruleset: "issue" }, previous: uphill })).toEqual([]);
  });

  it("naming SGP-1 (with a backwater valve) as the basement drains' source clears both", () => {
    const b = new DrainageBuilding();
    b.manhole({ invertFt: -8.5, rimFt: -2, confidence: "verified" });
    b.pump("sgp-1", "SGP-1", { backwater_valve: true, pump_inflow_gpm: 40, pump_head_ft: 22, pump_rated_gpm: 50, pump_rated_head_ft: 25 });
    const ids = b.drains("bsmt", "lvl-b", 3, 8);
    expect(byRule(b.head).has("sewer-floor-needs-pump")).toBe(true);
    b.nameSource(ids, "sgp-1");
    expect(findings(b.head)).toEqual([]);
  });

  it("opens and clears a remote sewer warning when only the serving pump's valve changes", () => {
    const b = new DrainageBuilding();
    b.manhole({ invertFt: -8.5, rimFt: -2, confidence: "verified" });
    const rated = { backwater_valve: true, pump_inflow_gpm: 40, pump_head_ft: 22, pump_rated_gpm: 50, pump_rated_head_ft: 25 };
    b.pump("sgp", "SGP", rated);
    b.pump("spare", "Spare", rated);
    b.ok({ type: "create_load", loads: [{ id: "basement", service: "sanitary", servedBy: "sgp",
      anchor: { kind: "point", levelId: "lvl-b", position: { x: 0, y: 0 } }, values: { dfu: 4 } }] });
    const engine = new LintEngine(drainageRules);
    engine.build(b.head, []);
    const toggle = (id: string, enabled: boolean) => {
      const before = b.head;
      b.setValues(id, { backwater_valve: enabled });
      return lintEdit(engine, {
        before, after: b.head, changedIds: [id], budgetMs: Infinity,
        options: { config: { ...DEFAULT_LINT_CONFIG, ruleset: "issue" } },
      });
    };
    expect(toggle("spare", false).new).toEqual([]);
    expect(findings(b.head)).toEqual([]);
    // The pump is 20 feet from the manhole, beyond the edit's neighborhood.
    const opened = toggle("sgp", false);
    const rule = "sewer-floor-needs-backwater";
    const full = findings(b.head);
    expect(full).toMatchObject([{ rule, elementIds: ["lvl-b", "mh-1"] }]);
    expect(opened.new).toMatchObject([{ rule, ids: ["lvl-b", "mh-1"] }]);
    expect(full[0]!.dependencyIds).toEqual(["basement", "sgp"]);
    expect(toggle("sgp", true).resolved).toEqual([full[0]!.id]);
    expect(findings(b.head)).toEqual([]);
  });

  it("a floor above the cover that drains through a backwater valve is told it should not", () => {
    const b = new DrainageBuilding();
    b.manhole({ invertFt: -12, rimFt: -2, confidence: "verified" });
    b.valve("bwv-1", "BWV-1");
    b.drains("l1", "lvl-1", 2, 6, "bwv-1");
    expect(byRule(b.head).get("sewer-floor-through-backwater")).toEqual(["Level 1 is above the manhole cover at MH-1, so its 2 drainage loads should not drain through a backwater valve (IPC 715.1)"]);
  });

  it("394 DFU on a 4\" building drain at 1/8\"/ft is over capacity (180); a 6\" drain clears it", () => {
    const b = new DrainageBuilding();
    b.manhole({ invertFt: -12, confidence: "verified", sizeIn: 4, slope: 0.125 });
    b.rows("wc", 98, 4);
    b.rows("lav", 2, 1);
    const fired = byRule(b.head);
    expect(fired.get("building-drain-over-capacity")).toEqual(['394 DFU (whole building) on a 4" drain at 1/8"/ft; that size carries 180 at that slope (IPC Table 710.1(1))']);
    expect(findings(b.head).find((f) => f.rule === "building-drain-over-capacity")?.fix?.hint).toContain('6" carries 700');
    b.setValues("mh-1", { building_drain_size_in: 6 });
    expect(byRule(b.head).has("building-drain-over-capacity")).toBe(false);
  });

  it("opens and resolves the remote building drain error as an unplaced load crosses 180 DFU", () => {
    const b = new DrainageBuilding();
    b.manhole({ sizeIn: 4, slope: 0.125 });
    b.drains("lav", "lvl-1", 1, 1);
    const engine = new LintEngine(drainageRules);
    engine.build(b.head, []);
    const edit = (before: ModelState) => lintEdit(engine, {
      before, after: b.head, changedIds: ["row-1"], budgetMs: Infinity,
      options: { config: { ...DEFAULT_LINT_CONFIG, ruleset: "issue" } },
    });
    const initial = b.head;
    b.rows("row", 1, 180);
    const over = b.head;
    expect(edit(initial).new).toMatchObject([{ rule: "building-drain-over-capacity", ids: ["mh-1"] }]);
    const finding = findings(over)[0]!;
    expect(finding.dependencyIds).toEqual(["lav-1", "row-1"]);
    const atLimit = b.ok({ type: "edit_load_point", loadId: "row-1", values: { dfu: 179 } });
    expect(edit(over).resolved).toEqual([finding.id]);
    expect(findings(atLimit)).toEqual([]);
    const overAgain = b.ok({ type: "edit_load_point", loadId: "row-1", values: { dfu: 181 } });
    expect(edit(atLimit).new).toMatchObject([{ rule: finding.rule, ids: finding.elementIds, msg: expect.stringContaining("182 DFU") }]);
    b.ok({ type: "delete_load_points", loadPointIds: ["row-1"] });
    expect(edit(overAgain).resolved).toEqual([finding.id]);
    expect(findings(b.head)).toEqual([]);
  });

  it("switches a distant drain between whole-building and named loads when a second sewer is added or removed", () => {
    const b = new DrainageBuilding();
    b.manhole({ sizeIn: 4, slope: 0.125 });
    b.rows("row", 1, 181);
    const engine = new LintEngine(drainageRules);
    engine.build(b.head, []);
    const edit = (before: ModelState, id: string) => lintEdit(engine, {
      before, after: b.head, changedIds: [id], budgetMs: Infinity,
      options: { config: { ...DEFAULT_LINT_CONFIG, ruleset: "issue" } },
    });
    const single = b.head;
    const finding = findings(single)[0]!;
    expect(finding).toMatchObject({ rule: "building-drain-over-capacity", elementIds: ["mh-1"] });
    // The first manhole is 40 ft away, outside the edit radius.
    const pair = b.ok({ type: "place_part", partId: "mh-2", typeId: "type-manhole", levelId: "lvl-b", position: { x: 0, y: 0 }, mark: "MH-2" });
    expect(findings(pair)).toEqual([]);
    expect(edit(single, "mh-2").resolved).toEqual([finding.id]);
    b.ok({ type: "delete_elements", ids: ["mh-2"], policy: "disconnect" });
    expect(findings(b.head)).toEqual([finding]);
    expect(edit(pair, "mh-2").new).toMatchObject([{ rule: finding.rule, ids: finding.elementIds }]);
    const restored = b.head;
    b.valve("spare", "Spare");
    const unrelated = edit(restored, "spare");
    expect(unrelated.new).toEqual([]);
    expect(unrelated.resolved).toEqual([]);
    expect(unrelated.open_errors).toBe(0);
  });

  it("refreshes only the assigned sewer's load dependencies and the pump's reported DFU", () => {
    const b = new DrainageBuilding();
    b.manhole({ sizeIn: 4, slope: 0.125 });
    b.manhole({ sizeIn: 4, slope: 0.125 }, "mh-2", "MH-2");
    b.pump("sgp", "SGP", { pump_rated_gpm: 50, pump_rated_head_ft: 25 });
    b.drains("other", "lvl-1", 1, 8, "mh-2");
    b.ok({ type: "create_load", loads: [{ id: "row", service: "sanitary", values: { dfu: 181 }, servedBy: "mh-1" }] });
    const engine = new LintEngine(drainageRules);
    engine.build(b.head, []);
    const scoped = (previous: ModelState) => {
      engine.advance(b.head, ["row"]);
      const current = engine.run({ box: null, documents: [], changed: ["row"] }, { config: { ...DEFAULT_LINT_CONFIG, ruleset: "issue" }, previous });
      expect(current).toEqual(findings(b.head));
      return current;
    };
    const before = b.head;
    const pumped = b.ok({ type: "edit_load_point", loadId: "row", servedBy: "sgp" });
    expect(scoped(before)).toMatchObject([{
      rule: "sewage-pump-inflow-unknown", elementIds: ["sgp"], dependencyIds: ["row"], message: expect.stringContaining("181 DFU"),
    }]);
    b.ok({ type: "edit_load_point", loadId: "row", servedBy: "mh-1" });
    expect(scoped(pumped)).toMatchObject([
      { rule: "building-drain-over-capacity", elementIds: ["mh-1"], dependencyIds: ["row"] },
      { rule: "sewage-pump-inflow-unknown", elementIds: ["sgp"], message: expect.not.stringContaining("DFU") },
    ]);
  });

  it("keeps the specified grade in the lint message when it misses the quarter-inch column", () => {
    const b = new DrainageBuilding();
    b.manhole({ invertFt: -12, confidence: "verified", sizeIn: 4, slope: 0.249998 });
    b.rows("wc", 50, 4);
    expect(byRule(b.head).get("building-drain-over-capacity")).toEqual(['200 DFU (whole building) on a 4" drain at 0.249998"/ft; that size carries 180 at that slope (IPC Table 710.1(1))']);
  });

  it("7329: 79 DFU of unpiped rows on a 4\" drain at 1/4\"/ft passes", () => {
    const b = new DrainageBuilding();
    b.manhole({ invertFt: -12, confidence: "verified", sizeIn: 4, slope: 0.25 });
    b.rows("two", 26, 2);
    b.rows("three", 9, 3);
    expect(findings(b.head)).toEqual([]);
  });

  it("an assumed invert with no question is noted; once verified it is not", () => {
    const b = new DrainageBuilding();
    b.manhole({ invertFt: -12 });
    expect(byRule(b.head).get("sewer-elevation-unverified")).toEqual(["MH-1's invert is assumed, and no question asks the contractor to verify it"]);
    b.setValues("mh-1", { elevation_confidence: "verified" });
    expect(findings(b.head)).toEqual([]);
  });

  it("updates only the affected sewer notices when a question is added, moved or deleted", () => {
    const b = new DrainageBuilding();
    b.manhole({ invertFt: -12 });
    b.manhole({ rimFt: -2, confidence: "field_verify" }, "mh-2", "MH-2");
    const rule = "sewer-elevation-unverified";
    const initial = findings(b.head);
    const idOf = (id: string) => initial.find(f => f.rule === rule && f.elementIds.includes(id))!.id;
    const engine = new LintEngine(drainageRules);
    engine.build(b.head, []);
    const questionId = "verify";
    const edit = (command: Command) => {
      const before = b.head;
      const after = b.ok(command);
      return lintEdit(engine, {
        before, after, changedIds: [questionId], budgetMs: Infinity,
        options: { config: { ...DEFAULT_LINT_CONFIG, ruleset: "issue" } },
      });
    };
    const added = edit({ type: "add_question", questions: [{
      questionId, text: "Confirm elevation", askOf: "Contractor", anchor: { elementIds: ["mh-1"] },
    }] });
    expect(findings(b.head).map(f => f.id)).toEqual([idOf("mh-2")]);
    expect(added).toMatchObject({ new: [], resolved: [idOf("mh-1")] });
    const moved = edit({ type: "edit_question", questionId, anchor: { elementIds: ["mh-2"] } });
    expect(moved).toMatchObject({ new: [{ rule, ids: ["mh-1"] }], resolved: [idOf("mh-2")] });
    const deleted = edit({ type: "delete_questions", questionIds: [questionId] });
    expect(deleted).toMatchObject({ new: [{ rule, ids: ["mh-2"] }], resolved: [] });
  });

  it("reports a withdrawn elevation question as a dependency while keeping the sewer as the subject", () => {
    const b = new DrainageBuilding();
    b.manhole({ invertFt: -12 });
    const [notice] = findings(b.head);
    b.ok({ type: "add_question", questions: [{
      questionId: "verify", text: "Confirm invert", askOf: "Contractor", anchor: { elementIds: ["mh-1"] },
    }] });
    const before = b.head;
    expect(findings(before)).toEqual([]);
    const after = b.ok({ type: "set_question_status", questionIds: ["verify"], status: "withdrawn" });
    const full = findings(after);
    expect(full).toMatchObject([{ id: notice!.id, elementIds: ["mh-1"], dependencyIds: ["verify"] }]);
    const engine = new LintEngine(drainageRules);
    engine.build(after, []);
    const scoped = engine.run({ box: null, documents: [], changed: ["verify"] }, {
      config: { ...DEFAULT_LINT_CONFIG, ruleset: "issue" }, previous: before,
    });
    expect(scoped).toEqual(full);
  });

  it("a pump with 24 DFU and no inflow can't be checked from fixture units; a typed flow it covers clears it; one it doesn't is undersized", () => {
    const b = new DrainageBuilding();
    b.pump("sgp-1", "SGP-1", { pump_rated_gpm: 50, pump_rated_head_ft: 25 });
    b.drains("bsmt", "lvl-b", 3, 8, "sgp-1");
    expect(byRule(b.head).get("sewage-pump-inflow-unknown")).toEqual(["SGP-1: 24 DFU drain to it. Can't check this pump yet: add a flow table (the firm's, with its source) or type the inflow in gpm"]);
    b.setValues("sgp-1", { pump_inflow_gpm: 40, pump_head_ft: 22 });
    expect(findings(b.head)).toEqual([]);
    b.setValues("sgp-1", { pump_inflow_gpm: 60 });
    expect(byRule(b.head).get("sewage-pump-undersized")).toEqual(["SGP-1 is rated 10 gpm short of the inflow (IPC 712.4.2)"]);
  });
});
