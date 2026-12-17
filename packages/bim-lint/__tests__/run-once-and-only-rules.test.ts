/**
 * @jest-environment node
 *
 * Two things a check run offers every rule, whatever its add-on (#1128):
 *  - `ctx.once(key, compute)`: a read of the whole model that a per-system (or
 *    per-element) rule needs is made once per run, not once per system;
 *  - `onlyRules`: a run that makes the named rules' checks and no others.
 */
import { DEFAULT_LINT_CONFIG, LintEngine, type RuleDef } from "../src";
import { Model, RETURN, SUPPLY } from "./fixtures";

/** Two duct systems: a system-scope rule runs twice in a full check. */
function twoSystems(): Model {
  const m = new Model();
  m.duct("sa", SUPPLY, [[10, 10], [50, 10]], 9);
  m.duct("ra", RETURN, [[10, 30], [50, 30]], 9);
  return m;
}

const config = { ...DEFAULT_LINT_CONFIG, ruleset: "issue" as const };

describe("ctx.once: one whole-model read per check run", () => {
  it("a per-system rule's read runs once for two systems, and both systems get its value", () => {
    let reads = 0;
    const seen: string[] = [];
    const rule: RuleDef = {
      id: "zz.counts-pipes",
      version: 1,
      pack: "zz",
      severity: "info",
      title: "Counts the model's run segments (test rule)",
      scope: "system",
      run: (ctx, el) => {
        const count = ctx.once("zz.segment-count", () => {
          reads += 1;
          return Object.values(ctx.model.elements).filter((e) => e.kind === "run_segment").length;
        });
        seen.push(`${el.id}:${count}`);
      },
    };
    const engine = new LintEngine([rule]);
    engine.build(twoSystems().head);
    engine.check({ config });
    expect(seen).toHaveLength(2);
    expect(new Set(seen.map((s) => s.split(":")[1]))).toEqual(new Set(["2"]));
    expect(reads).toBe(1);
  });

  it("two rules share a value by its key, and nothing is kept for the next run", () => {
    let reads = 0;
    const read = (key: string): RuleDef => ({
      id: `zz.${key}`,
      version: 1,
      pack: "zz",
      severity: "info",
      title: "Shares a read (test rule)",
      scope: "system",
      run: (ctx) => {
        ctx.once("zz.shared", () => (reads += 1));
      },
    });
    const engine = new LintEngine([read("a"), read("b")]);
    engine.build(twoSystems().head);
    engine.check({ config });
    expect(reads).toBe(1);
    engine.check({ config });
    expect(reads).toBe(2);
  });

  it("a value that is undefined or null is still worked out only once", () => {
    let reads = 0;
    const rule: RuleDef = {
      id: "zz.nothing",
      version: 1,
      pack: "zz",
      severity: "info",
      title: "Reads nothing (test rule)",
      scope: "system",
      run: (ctx) => {
        ctx.once<null>("zz.null", () => {
          reads += 1;
          return null;
        });
      },
    };
    const engine = new LintEngine([rule]);
    engine.build(twoSystems().head);
    engine.check({ config });
    expect(reads).toBe(1);
  });

  it("a severity override still reaches the same shared value (the wrapped rule keeps the run's context)", () => {
    let reads = 0;
    const rule: RuleDef = {
      id: "zz.flagged",
      version: 1,
      pack: "zz",
      severity: "info",
      title: "Flags every system (test rule)",
      scope: "system",
      run: (ctx, el) => {
        ctx.once("zz.flagged", () => (reads += 1));
        ctx.emit({ rule: "zz.flagged", severity: "info", elementIds: [el.id], at: { level: "", x_ft: 0, y_ft: 0, z_ft: 0 }, message: "flagged" });
      },
    };
    const engine = new LintEngine([rule]);
    engine.build(twoSystems().head);
    const found = engine.check({ config: { ...config, rule_overrides: { "zz.flagged": { severity: "error" } } } as typeof config });
    expect(found.map((f) => f.severity)).toEqual(["error", "error"]);
    expect(reads).toBe(1);
  });
});

describe("onlyRules: run the named rules and no others", () => {
  const counting = (id: string, ran: string[]): RuleDef => ({
    id,
    version: 1,
    pack: "zz",
    severity: "info",
    title: `${id} (test rule)`,
    scope: "system",
    run: (ctx, el) => {
      ran.push(id);
      ctx.emit({ rule: id, severity: "info", elementIds: [el.id], at: { level: "", x_ft: 0, y_ft: 0, z_ft: 0 }, message: id });
    },
  });

  it("only the named rule runs; without the option both do", () => {
    const ran: string[] = [];
    const engine = new LintEngine([counting("zz.one", ran), counting("zz.two", ran)]);
    engine.build(twoSystems().head);
    expect(new Set(engine.check({ config }).map((f) => f.rule))).toEqual(new Set(["zz.one", "zz.two"]));
    ran.length = 0;
    const found = engine.check({ config, onlyRules: ["zz.two"] });
    expect(new Set(found.map((f) => f.rule))).toEqual(new Set(["zz.two"]));
    expect(new Set(ran)).toEqual(new Set(["zz.two"]));
  });

  it("a name that matches no rule is refused, never read as no findings", () => {
    const engine = new LintEngine([counting("zz.one", [])]);
    engine.build(twoSystems().head);
    expect(() => engine.check({ config, onlyRules: ["zz.one", "zz.onee"] })).toThrow(/No lint rule is named "zz\.onee"/);
  });

  it("a named rule the settings turn off stays off", () => {
    const ran: string[] = [];
    const engine = new LintEngine([counting("zz.one", ran)]);
    engine.build(twoSystems().head);
    expect(engine.check({ config: { ...config, disabled_rules: ["zz.one"] }, onlyRules: ["zz.one"] })).toEqual([]);
    expect(ran).toEqual([]);
  });

  it("an empty list runs nothing", () => {
    const ran: string[] = [];
    const engine = new LintEngine([counting("zz.one", ran)]);
    engine.build(twoSystems().head);
    expect(engine.check({ config, onlyRules: [] })).toEqual([]);
    expect(ran).toEqual([]);
  });
});
