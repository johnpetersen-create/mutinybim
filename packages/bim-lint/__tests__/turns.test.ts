/**
 * @jest-environment node
 *
 * Long checks written in steps: the same answer in one piece or in turns,
 * and nothing left open when they are stopped early.
 */
import { DEFAULT_SETTINGS, executeCommand, type Command, type ModelState } from "@permitzip/bim-kernel";
import { LintEngine, finish, inTurns, readLintConfig, stepsWithin, type Steps } from "../src";
import { ALL_RULES } from "../src/rules";
import type { RuleContext, RuleDef } from "../src/rules/registry";

/** One duct crossed by `pipes` pipes at one height. */
function crossed(pipes: number): ModelState {
  const commands: unknown[] = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "route_run", idPrefix: "duct", levelId: "L1", domain: "duct", size: { shape: "rect", width: 300, height: 200 }, elevationMm: 3000, system: { id: "sa", kind: "supply_air", name: "Supply" }, points: [{ x: -1000, y: 0 }, { x: pipes * 1000, y: 0 }] },
    ...Array.from({ length: pipes }, (_, i) => ({
      type: "route_run", idPrefix: `pipe-${i}`, levelId: "L1", domain: "pipe", size: { shape: "pipe", nominalMm: 50, material: "copper" }, elevationMm: 3000,
      system: { id: "dcw", kind: "domestic_cold_water", name: "Cold water" }, points: [{ x: i * 1000, y: -1000 }, { x: i * 1000, y: 1000 }],
    })),
  ];
  return commands.reduce<ModelState>((model, command) => {
    const made = executeCommand(model, command as Command);
    if (!made.ok) throw new Error(made.error.message);
    return made.model;
  }, { modelId: "m", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS });
}

const config = readLintConfig({ ruleset: "coordination" });

it("a whole check gives the same findings, in the same order, in one piece and in turns", async () => {
  const model = crossed(12);
  const once = new LintEngine();
  once.build(model);
  const engine = new LintEngine();
  await inTurns(engine.buildSteps(model));
  const found = once.check({ config });
  expect(found.length).toBeGreaterThanOrEqual(12);
  expect(await inTurns(engine.checkSteps({ config }))).toEqual(found);
});

it("one element's many neighbors are measured a pair at a time", () => {
  const steps = new Map<string, number>();
  const hard = ALL_RULES.find((r) => r.id === "clash-hard") as RuleDef;
  const counted: RuleDef = {
    ...hard,
    *prepare(ctx: RuleContext, el) {
      for (const _ of hard.prepare?.(ctx, el) ?? []) {
        steps.set(el.id, (steps.get(el.id) ?? 0) + 1);
        yield;
      }
    },
  };
  const engine = new LintEngine([counted]);
  engine.build(crossed(12));
  expect(engine.check({ config })).toHaveLength(12);
  expect(Math.max(...steps.values())).toBeGreaterThanOrEqual(12);
});

it("stops at the next step once the caller has left, and closes what was open", async () => {
  const left = new AbortController();
  let taken = 0;
  let open = true;
  function* work(): Steps<string> {
    try {
      for (; taken < 1000; taken++) {
        if (taken === 3) left.abort(new Error("gone"));
        yield;
      }
      return "done";
    } finally {
      open = false;
    }
  }
  await expect(inTurns(work(), left.signal)).rejects.toThrow("gone");
  expect(taken).toBe(3);
  expect(open).toBe(false);
});

it("leaves the scope in every pause", () => {
  let inside = false;
  const scope = <R>(run: () => R): R => {
    inside = true;
    try { return run(); } finally { inside = false; }
  };
  function* work(): Steps<number> {
    for (let i = 0; i < 3; i++) {
      expect(inside).toBe(true);
      for (const until = performance.now() + 5; performance.now() < until;);
      yield;
    }
    return 7;
  }
  const steps = stepsWithin(scope, work());
  let pauses = 0;
  let step = steps.next();
  for (; !step.done; step = steps.next()) {
    expect(inside).toBe(false);
    pauses++;
  }
  expect(pauses).toBe(3);
  expect(step.value).toBe(7);
  expect(finish(stepsWithin(scope, work()))).toBe(7);
});
