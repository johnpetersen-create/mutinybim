/**
 * @jest-environment node
 *
 * Reference cases (#2308): every case a calc carries runs through the real
 * registry, the path `ctx.calc` takes, and must agree with its expected
 * outputs within each tolerance. A case names its source; one without, or
 * one for another calc, is refused when the calc is defined.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { z } from "zod";
import { builtinCalcRegistry, compareReferenceCase, defineCalc, findStaleReferenceCases, referenceCoverageByDomain, referenceCoverageLine, referenceMismatchWords, referenceSummaryWords, runReferenceCase, staleReferenceCaseWarnings, type CalcReferenceCase } from "../src";

installFirstPartyAddOns();
const registry = builtinCalcRegistry();

const CASES: readonly CalcReferenceCase[] = registry.list().flatMap((info) => registry.get(info.id)?.references ?? []);

describe("every reference case agrees with its calc", () => {
  it("there are cases, including edge-of-range cases, in each of the five trades", () => {
    const domains = new Set(CASES.map((c) => registry.get(c.calc)?.info.domain));
    expect([...domains].sort()).toEqual(expect.arrayContaining(["civil", "electrical", "mechanical", "plumbing", "struct"]));
    const edgeDomains = new Set(CASES.filter((c) => c.edge).map((c) => registry.get(c.calc)?.info.domain));
    expect([...edgeDomains].sort()).toEqual(expect.arrayContaining(["civil", "electrical", "mechanical", "plumbing", "struct"]));
  });

  it.each(CASES.map((c) => [`${c.calc}: ${c.label}`, c] as const))("%s", (_name, reference) => {
    const result = runReferenceCase(registry, reference);
    if (!result.ok) throw new Error(result.reason);
    if (result.mismatches.length > 0) throw new Error(referenceMismatchWords(reference, result.mismatches));
  });

  it("each case names a registered calc and the version it was checked against, and a source", () => {
    for (const c of CASES) {
      expect(registry.get(c.calc)?.info.version).toBe(c.version);
      expect(["published", "hand", "other_tool"]).toContain(c.source.kind);
      if (c.source.kind === "hand") expect(c.source.steps.length).toBeGreaterThan(1);
    }
  });

  it("the calc list carries the count, kinds and edge count; a calc with none says none yet", () => {
    const manning = registry.list().find((c) => c.id === "civil.manning_full_capacity");
    expect(manning?.references).toEqual({ count: 2, kinds: { hand: 2 }, edges: 1 });
    expect(referenceSummaryWords(manning!.references!)).toBe("2 (2 hand; 1 edge)");
    const none = registry.list().find((c) => (c.references?.count ?? 0) === 0);
    expect(none?.references).toEqual({ count: 0, kinds: {} });
    expect(referenceSummaryWords({ count: 0, kinds: {} })).toBe("none yet");
    expect(referenceSummaryWords({ count: 3, kinds: { published: 1, hand: 1, other_tool: 1 } })).toBe("3 (1 published, 1 hand, 1 other tool)");
    expect(referenceSummaryWords({ count: 2, kinds: { hand: 2 }, edges: 1 })).toBe("2 (2 hand; 1 edge)");
  });

  it("aggregates reference coverage by domain deterministically and finds zero stale versions in the registry", () => {
    const coverage = referenceCoverageByDomain(registry.list());
    expect(coverage.map((r) => r.domain)).toEqual(["civil", "electrical", "mechanical", "plumbing", "struct"]);
    for (const row of coverage) {
      expect(row.coveredCalcs).toBeGreaterThan(0);
      expect(row.totalCases).toBeGreaterThanOrEqual(row.coveredCalcs);
      expect(row.edgeCases).toBeGreaterThan(0);
    }
    const line = referenceCoverageLine(coverage);
    expect(line).toMatch(/^Reference case coverage: \*\*\d+\/\d+ calcs\*\*/);
    expect(line).toContain("`civil`:");
    expect(line).toContain("`electrical`:");
    expect(line).toContain("`mechanical`:");
    expect(line).toContain("`plumbing`:");
    expect(line).toContain("`struct`:");

    const allRegistered = registry.list().flatMap((info) => {
      const reg = registry.get(info.id);
      return reg ? [reg] : [];
    });
    expect(findStaleReferenceCases(allRegistered)).toEqual([]);
  });
});

describe("a case that drifts fails in words", () => {
  const manning = CASES.find((c) => c.calc === "civil.manning_full_capacity")!;

  it("a wrong expected value names the calc, the output and both numbers", () => {
    const wrong: CalcReferenceCase = { ...manning, expect: { ...manning.expect, full_capacity: { value: 2.61, unit: "cfs", tol: 0.002 } } };
    const result = runReferenceCase(registry, wrong);
    if (!result.ok) throw new Error(result.reason);
    expect(referenceMismatchWords(wrong, result.mismatches)).toMatch(/^civil\.manning_full_capacity \(12 in pipe at 0\.5 %, n 0\.013\): full_capacity expected 2\.61 cfs, got 2\.519\d* \(differs by more than 0\.002\)$/);
  });

  it("a wrong unit, a missing output and a wrong word each fail", () => {
    const values = [{ key: "q", value: 1, unit: "cfs" }, { key: "result", value: "Within the limit", unit: null }];
    const base = { calc: "x", version: "1", label: "t", inputs: {}, source: { kind: "hand", steps: ["a", "b"] } } as const;
    expect(compareReferenceCase({ ...base, expect: { q: { value: 1, unit: "gpm", tol: 0 } } }, values)[0]?.why).toBe("the run gives it in cfs, the case in gpm");
    expect(compareReferenceCase({ ...base, expect: { gone: { value: 1, unit: "cfs", tol: 0 } } }, values)[0]?.why).toBe("the run has no such value");
    expect(compareReferenceCase({ ...base, expect: { result: { value: "Over the limit" } } }, values)[0]?.why).toBe("differs");
    expect(compareReferenceCase({ ...base, expect: { q: { value: 1.004, unit: "cfs", tol: 0.005 }, result: { value: "Within the limit" } } }, values)).toEqual([]);
  });

  it("cannot pass by matching just the first of two values with the same key", () => {
    const q = { key: "full_capacity", value: 2.519, unit: "cfs" };
    const result = compareReferenceCase(manning, [q, { ...q, value: 3 }, { key: "full_velocity", value: 3.208, unit: "ft/s" }]);
    expect(result).toMatchObject([{ key: "full_capacity", why: "the run has multiple values for this key" }]);
  });

  it("a case checked against an older version of the calc must be looked at again", () => {
    const result = runReferenceCase(registry, { ...manning, version: "0.9.0" });
    expect(!result.ok && result.reason).toBe("civil.manning_full_capacity (12 in pipe at 0.5 %, n 0.013): the case was checked against version 0.9.0, the calc is now 1.0.0; check the case again and update its version");
  });
});

describe("defineCalc refuses a case nobody can trace", () => {
  const plugin = (references: readonly unknown[]) => ({
    id: "test.double",
    version: "1.0.0",
    domain: "test",
    title: "Double",
    summary: "Twice x.",
    codeFamily: null,
    needsModel: false,
    input: z.object({ x: z.number() }),
    example: { x: 1 },
    references: references as readonly CalcReferenceCase[],
    run: (input: { x: number }) => ({ values: [{ key: "y", label: "y", value: input.x * 2, unit: null, cite: [] }], steps: [], issues: [], detail: null }),
  });
  const good = { calc: "test.double", version: "1.0.0", label: "x = 2", inputs: { x: 2 }, expect: { y: { value: 4, unit: null, tol: 0 } }, source: { kind: "hand", steps: ["2 × 2 = 4"] } };

  it("a traced case is kept and counted", () => {
    const calc = defineCalc(plugin([good]));
    expect(calc.info.references).toEqual({ count: 1, kinds: { hand: 1 } });
    expect(calc.references).toHaveLength(1);
  });

  it("no source, an unknown kind, a published case without its locator, or no expected output is refused", () => {
    const { source: _none, ...noSource } = good;
    expect(() => defineCalc(plugin([noSource]))).toThrow("[bim-calc] test.double: reference case 1 is refused: source:");
    expect(() => defineCalc(plugin([{ ...good, source: { kind: "memory" } }]))).toThrow(/reference case 1 is refused: source/);
    expect(() => defineCalc(plugin([{ ...good, source: { kind: "published", document: "A manual", edition: "2009" } }]))).toThrow(/source\.locator/);
    expect(() => defineCalc(plugin([{ ...good, source: { kind: "hand", steps: [] } }]))).toThrow(/source\.steps/);
    expect(() => defineCalc(plugin([{ ...good, expect: {} }]))).toThrow(/expect at least one output/);
    expect(() => defineCalc(plugin([{ ...good, expect: { y: { value: 4, unit: null } } }]))).toThrow(/reference case 1 is refused: expect\.y/);
  });

  it("a case for another calc is refused", () => {
    expect(() => defineCalc(plugin([{ ...good, calc: "test.triple" }]))).toThrow('[bim-calc] test.double: reference case 1 ("x = 2") names test.triple, not this calc');
  });

  it("findStaleReferenceCases and staleReferenceCaseWarnings surface version drift without mutating the calc", () => {
    const calcV2 = defineCalc({
      ...plugin([{ ...good, version: "1.0.0", edge: true }]),
      version: "2.0.0",
    });
    const stale = findStaleReferenceCases([calcV2]);
    expect(stale).toEqual([
      { calc: "test.double", domain: "test", label: "x = 2", caseVersion: "1.0.0", calcVersion: "2.0.0" },
    ]);
    expect(staleReferenceCaseWarnings(stale)).toEqual([
      "test.double (x = 2): reference case was checked against version 1.0.0, calc is now 2.0.0; check the case again and update its version",
    ]);
  });
});
