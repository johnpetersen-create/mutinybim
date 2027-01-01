// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { ARCHITECTURE_PACK, STAIR_ARRIVAL_RULE } from "@permitzip/bim-pack-architecture";
import { PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { activeLintRules, LintEngine, readLintConfig, type LintCoverageOptions, type VerificationCoverageReport } from "../src";

installFirstPartyAddOns();

const WALL_RULE = "wall-floor-junction-clearance";
const packs = PackSet.create([ARCHITECTURE_PACK]);
const config = readLintConfig({ ruleset: "coordination" });

/** One wall on a floor: the wall-to-floor rule passes once, and no stair is drawn. */
function wallOnFloor() {
  const m = twoLevels();
  m.ok({
    type: "create_element", kind: "slab", levelId: "L1", elementId: "floor-slab", size: { thicknessMm: 200 },
    placement: { kind: "area", outline: [{ x: -500, y: -500 }, { x: 6500, y: -500 }, { x: 6500, y: 1000 }, { x: -500, y: 1000 }] },
  });
  m.ok({
    type: "create_element", kind: "wall", levelId: "L1", elementId: "wall-1", size: { thicknessMm: 200 },
    placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } },
    baseSurface: { to: "floor", elementId: "floor-slab" },
  });
  return m.head;
}

function cover(opts: Omit<LintCoverageOptions, "config">): VerificationCoverageReport {
  return withPackSet(packs, () => {
    const engine = new LintEngine();
    engine.build(wallOnFloor());
    return engine.coverage({ config, ...opts });
  });
}

const rulesWithout = () => withPackSet(packs, () => activeLintRules().filter((r) => !r.coverage).map((r) => r.id));

describe("coverage of rules the caller named", () => {
  it("control: rules that all report coverage still certify, with nothing added", () => {
    const report = cover({ onlyRules: [WALL_RULE, STAIR_ARRIVAL_RULE] });
    expect(report.summary).toMatchObject({ total: 1, pass: 1, complete: true, certified: true });
    expect(report).not.toHaveProperty("uncovered_rules");
    expect(report).not.toHaveProperty("note");
  });

  it("control: a run with no rules named is unchanged", () => {
    const report = cover({});
    expect(report.summary).toMatchObject({ pass: 1, complete: true, certified: true });
    expect(report).not.toHaveProperty("uncovered_rules");
    expect(report).not.toHaveProperty("note");
  });

  it("a named rule with no coverage stops the report being complete or certified, and is named once", () => {
    const report = cover({ onlyRules: ["clash-hard", WALL_RULE, "clash-hard"] });
    expect(report.summary).toMatchObject({ total: 1, pass: 1, unknown: 0, complete: false, certified: false });
    expect(report.uncovered_rules).toEqual({ count: 1, rules: ["clash-hard"] });
    expect(report.note).toContain("Named rules with no coverage here (clash-hard):");
  });

  it("a named rule with no coverage is not complete on its own either", () => {
    expect(cover({ onlyRules: ["clash-hard"] }).summary).toMatchObject({ total: 0, complete: false, certified: false });
  });

  it("names at most ten rules and counts the rest", () => {
    const without = rulesWithout();
    const report = cover({ onlyRules: [WALL_RULE, ...without] });
    expect(without.length).toBeGreaterThan(20);
    expect(report.summary).toMatchObject({ complete: false, certified: false });
    expect(report.uncovered_rules).toEqual({ count: without.length, rules: [...without].sort().slice(0, 10) });
    expect(report.note).toContain(`and ${without.length - 10} more)`);
  });

  it("rules a filter brought in keep the verdict and are only counted", () => {
    const without = rulesWithout();
    const report = cover({ onlyRules: [WALL_RULE, ...without], namedRules: [] });
    expect(report.summary).toMatchObject({ pass: 1, complete: true, certified: true });
    expect(report).not.toHaveProperty("uncovered_rules");
    expect(report.note).toBe(`${without.length} rules of the chosen types can't report coverage and are not part of this verdict.`);
  });

  it("a name that is no rule is refused, wherever it is given", () => {
    expect(() => cover({ onlyRules: [WALL_RULE], namedRules: ["clash-hrad"] })).toThrow('"clash-hrad"');
  });
});
