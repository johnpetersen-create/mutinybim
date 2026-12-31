/**
 * @jest-environment node
 *
 * Issue #2308 Later Steps 1 & 2:
 * - `docs/reference/calcs.md` emits a deterministic per-domain coverage summary
 *   (compact coverage line + domain table with total calcs, covered calcs,
 *   reference cases, and edge-of-range cases).
 * - `npm run docs` emits a clear, non-silent warning whenever a calc's
 *   registered version differs from a reference case's checked version.
 */
import { defineCalc, type CalcInfo, type CalcReferenceCase } from "@permitzip/bim-calc";
import { z } from "zod";
import { renderCalcsPage, staleCalcReferenceWarnings } from "../generate";
import { warnStaleCalcReferences } from "../write-docs";

const stubCalcInfo = (overrides: Partial<CalcInfo> & Pick<CalcInfo, "id" | "domain">): CalcInfo => ({
  version: "1.0.0",
  title: overrides.id,
  summary: "Synthetic calc.",
  codeFamily: null,
  needsModel: false,
  example: {},
  inputSchema: null,
  references: { count: 0, kinds: {} },
  ...overrides,
});

describe("calc reference docs coverage and stale-version warnings (#2308)", () => {
  it("renderCalcsPage emits deterministic domain coverage line and table before the calc table", () => {
    const md = renderCalcsPage([
      stubCalcInfo({ id: "struct.beam", domain: "struct", references: { count: 2, kinds: { hand: 2 }, edges: 1 } }),
      stubCalcInfo({ id: "civil.manning", domain: "civil", references: { count: 1, kinds: { published: 1 } } }),
      stubCalcInfo({ id: "civil.untested", domain: "civil", references: { count: 0, kinds: {} } }),
    ]);

    expect(md).toContain("## Coverage by domain");
    expect(md).toContain(
      "Reference case coverage: **2/3 calcs** (3 cases, 1 edge-of-range) — `civil`: 1/2 (1 case), `struct`: 1/1 (2 cases, 1 edge).",
    );
    expect(md).toContain("| `civil` | 1 / 2 | 1 | 0 |");
    expect(md).toContain("| `struct` | 1 / 1 | 2 | 1 |");
    expect(md).toContain("| **Total** | **2 / 3** | **3** | **1** |");
    expect(md).toContain("| `struct.beam` | struct.beam | struct | Synthetic calc. | 2 (2 hand; 1 edge) |");
    expect(md).toContain("| `civil.untested` | civil.untested | civil | Synthetic calc. | none yet |");
  });

  it("staleCalcReferenceWarnings and warnStaleCalcReferences emit a non-silent warning on version drift", () => {
    const staleCase: CalcReferenceCase = {
      calc: "demo.sample",
      version: "1.0.0",
      label: "unit check",
      inputs: { x: 2 },
      expect: { y: { value: 4, unit: null, tol: 0 } },
      source: { kind: "hand", steps: ["2 × 2 = 4", "verified"] },
    };
    const bumpedCalc = defineCalc({
      id: "demo.sample",
      version: "1.1.0",
      domain: "civil",
      title: "Sample",
      summary: "Doubles x.",
      codeFamily: null,
      needsModel: false,
      input: z.object({ x: z.number() }),
      example: { x: 2 },
      references: [staleCase],
      run: (input) => ({ values: [{ key: "y", label: "y", value: input.x * 2, unit: null, cite: [] }], steps: [], issues: [], detail: null }),
    });

    const warnings = staleCalcReferenceWarnings([bumpedCalc]);
    expect(warnings).toEqual([
      "demo.sample (unit check): reference case was checked against version 1.0.0, calc is now 1.1.0; check the case again and update its version",
    ]);

    const chunks: string[] = [];
    const count = warnStaleCalcReferences(warnings, (text) => chunks.push(text));
    expect(count).toBe(1);
    const out = chunks.join("");
    expect(out).toContain("WARNING: 1 stale calc reference case");
    expect(out).toContain("demo.sample (unit check)");
    expect(out).toContain("version 1.0.0");
    expect(out).toContain("now 1.1.0");
  });

  it("warnStaleCalcReferences writes nothing when all reference cases match their calc version", () => {
    const chunks: string[] = [];
    expect(warnStaleCalcReferences([], (text) => chunks.push(text))).toBe(0);
    expect(chunks).toEqual([]);
  });
});
