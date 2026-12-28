/**
 * @jest-environment node
 *
 * A clash report limited to some types runs only their rules. The "issue" rule
 * set also proofs every sheet by drawing it, which took most of a minute on the
 * Showcase, and a report on hard clashes then threw those findings away.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, asRevision, executeCommand, type Command, type ModelState } from "@permitzip/bim-kernel";
import { ALL_RULES } from "@permitzip/bim-lint";
import { evaluateClashReport, type ClashReport } from "../src";

installFirstPartyAddOns();

/** Two ducts crossed by three pipes at one height (6 hard clashes), and three sheets. */
function draw(): ModelState {
  const run = (id: string, domain: "duct" | "pipe", points: readonly { x: number; y: number }[]) => ({
    type: "route_run", idPrefix: id, levelId: "L1", domain, elevationMm: 3000, points,
    size: domain === "duct" ? { shape: "rect", width: 300, height: 200 } : { shape: "pipe", nominalMm: 50, material: "copper" },
    system: domain === "duct" ? { id: "sa", kind: "supply_air", name: "Supply" } : { id: "dcw", kind: "domestic_cold_water", name: "Cold water" },
  }) as Command;
  const commands: Command[] = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    ...[0, 1].map((i) => run(`duct-${i}`, "duct", [{ x: -1000, y: i * 2000 }, { x: 5000, y: i * 2000 }])),
    ...[0, 1, 2].map((i) => run(`pipe-${i}`, "pipe", [{ x: i * 2000, y: -1000 }, { x: i * 2000, y: 3000 }])),
    ...[1, 2, 3].map((i) => ({ type: "create_sheet", sheetId: `s-${i}`, number: `M-10${i}`, name: "Plan" }) as Command),
  ];
  return commands.reduce<ModelState>((model, command) => {
    const result = executeCommand(model, command);
    if (!result.ok) throw new Error(result.error.message);
    return result.model;
  }, { modelId: "clash-types", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });
}

const model = draw();

/** How often each rule runs while `check` does. */
function rulesRun(check: () => ClashReport): { readonly report: ClashReport; readonly runs: Readonly<Record<string, number>> } {
  const spies = ALL_RULES.map((rule) => [rule.id, jest.spyOn(rule, "run")] as const);
  try {
    const report = check();
    return { report, runs: Object.fromEntries(spies.map(([id, spy]) => [id, spy.mock.calls.length] as const).filter(([, n]) => n > 0)) };
  } finally {
    for (const [, spy] of spies) spy.mockRestore();
  }
}

it("runs no rule of a type the report leaves out, and proofs sheets when it is not limited", () => {
  const all = rulesRun(() => evaluateClashReport(model, { ruleset: "issue" }));
  expect(all.runs["labels-collide-on-sheet"]).toBe(3);
  const hard = rulesRun(() => evaluateClashReport(model, { ruleset: "issue", types: ["hard"] }));
  // A pipe or duct riser through a ceiling is one of the hard checks: a ceiling has no body for `clash-hard` to meet.
  expect(Object.keys(hard.runs)).toEqual(["clash-hard", "clash-outline", "ceiling-riser-opening"]);
  expect(hard.report.total).toBe(6);
  const placement = rulesRun(() => evaluateClashReport(model, { ruleset: "issue", types: ["placement"] }));
  expect(Object.keys(placement.runs).filter((id) => !["outside-building", "floating-equipment", "buried-equipment", "no-host"].includes(id))).toEqual([]);
});

it("reports what the whole rule set reports for those types", () => {
  const whole = evaluateClashReport(model, { ruleset: "issue", maxFindings: 1000 });
  const some = evaluateClashReport(model, { ruleset: "issue", types: ["hard", "self", "clearance"], maxFindings: 1000 });
  expect(some.total).toBeLessThan(whole.total);
  expect(some.findings).toEqual(whole.findings?.filter((f) => ["clash-hard", "clash-self", "clearance-intrusion"].includes(f.rule)));
});

it("still refuses a rule name nobody knows, and answers a type with no rule of its own", () => {
  expect(() => evaluateClashReport(model, { types: ["hard"], onlyRules: ["no-such-rule"] })).toThrow(/No check rule is named/);
  expect(evaluateClashReport(model, { types: ["hard"], onlyRules: ["labels-collide-on-sheet"] }).total).toBe(0);
});
