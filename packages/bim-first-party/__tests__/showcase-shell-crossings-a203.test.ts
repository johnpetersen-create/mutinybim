/**
 * @jest-environment node
 *
 * Showcase A-203: ceilings and framing against the shell. The coordination
 * check reports the ceiling out through its shed roof, beam B-1 an inch into
 * the same slope, tray CT-1 through the high end of a brick wall that follows
 * the slope, truss T-1 through the brick and truss T-2 through the flat roof.
 * The soffit that ends at the slope, the beam that touches it, the tray over
 * a sloped wall's low end and the truss under its roof are clear. No other sheet's work gains a ceiling or
 * framing finding, and no building schedule lists the strip.
 */
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { buildSheetSceneFor, sceneToSvg, sheetProof } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { SHELL_CROSSINGS_FINDINGS, SHELL_CROSSINGS_GROUP, SHELL_CROSSINGS_IDS, SHELL_CROSSINGS_SHEET } from "../src/seed/showcase-shell-crossings";
import { isShowcaseStudyGroup } from "../src/seed/showcase-takeoff";

const model = createShowcaseDemoModel("showcase-a203");
/** Both trays: 12'-6" above Level 1. */
const TRAY_BOTTOM_MM = 12.5 * 304.8;
const strip = new Set<string>(Object.values(SHELL_CROSSINGS_IDS).flat());

describe("Showcase A-203: ceilings and framing against the shell", () => {
  const found = withModelStatePacks(model, () => {
    const engine = new LintEngine();
    engine.build(model, []);
    return engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "coordination" } });
  });

  it("reports the ceiling, the beam, the tray and the two trusses, and nothing else on the strip", () => {
    const onStrip = found.filter((f) => f.elementIds.some((id) => strip.has(id)));
    const sorted = (rows: readonly (readonly [string, readonly string[]])[]) => rows.map(([rule, ids]) => `${rule} ${ids.join(" ")}`).sort();
    expect(sorted(onStrip.map((f) => [f.rule, f.elementIds]))).toEqual(sorted(SHELL_CROSSINGS_FINDINGS));
    const messages = onStrip.map((f) => f.message).join("\n");
    expect(messages).toMatch(/Ceiling a203-ceiling-1 comes out through roof R-1/);
    expect(messages).toMatch(/B-1 runs 0'-1" into the underside of roof R-1/);
    expect(messages).toMatch(/CT-1 passes .* into wall/);
    expect(messages).toMatch(/T-1 runs through exterior wall BR-3, 1'-8" past its outside face/);
    expect(messages).toMatch(/T-2 comes out through roof R-4, 0'-4" past its top/);
  });

  it("clears tray CT-2 because its wall is lower there, not because it is higher than CT-1", () => {
    const [high, low] = SHELL_CROSSINGS_IDS.gables.map((id) => model.elements[id]);
    const [through, over] = SHELL_CROSSINGS_IDS.trays.map((id) => model.elements[id]);
    if (high?.kind !== "wall" || low?.kind !== "wall" || through?.kind !== "part" || over?.kind !== "part") throw new Error("Missing A-203 brick or tray");
    expect(low.bodyProfile).toEqual(high.bodyProfile);
    const tops = (low.bodyProfile ?? []).map((p) => p.topMm);
    expect(Math.min(...tops)).toBeLessThan(TRAY_BOTTOM_MM);
    expect(Math.max(...tops)).toBeGreaterThan(TRAY_BOTTOM_MM);
    expect([through.offsetMm, over.offsetMm]).toEqual([TRAY_BOTTOM_MM, TRAY_BOTTOM_MM]);
  });

  it("finds nothing of the kind in the rest of the Showcase", () => {
    const framing = (id: string) => {
      const el = model.elements[id];
      return el?.kind === "beam" || el?.kind === "part" && el.classId === "struct.framing_part";
    };
    const elsewhere = found.filter((f) => !f.elementIds.some((id) => strip.has(id)));
    expect(elsewhere.filter((f) => f.rule === "ceiling-through-roof").map((f) => f.message)).toEqual([]);
    expect(elsewhere.filter((f) => f.rule === "clash-hard" && /comes out through|underside of|into the edge of|runs through/.test(f.message) && f.elementIds.some(framing)).map((f) => f.message)).toEqual([]);
  });

  it("stays out of the building's schedules, so the wall schedule on A-103 still fits", () => {
    expect(isShowcaseStudyGroup(SHELL_CROSSINGS_GROUP)).toBe(true);
    expect(sheetProof(model, "sheet-a103").counts.viewport_overhang).toBe(0);
  });

  it("prints the five bays with no overlaps", () => {
    const svg = sceneToSvg(buildSheetSceneFor(model, SHELL_CROSSINGS_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
    expect(svg).toContain("CEILINGS AND FRAMING AGAINST THE SHELL");
    expect(svg).toContain("BAY 5");
    expect(svg).toContain("BOTH ENDS OF THE SOFFIT MEET THE SLOPE");
    // The plan asks for the framing above its cut: each truss is marked in the plan and in the section.
    for (const mark of ["T-1", "T-2", "T-3"]) expect(svg.split(`>${mark}<`)).toHaveLength(3);
    expect(sheetProof(model, SHELL_CROSSINGS_SHEET, { projectName: "Showcase" }).counts).toMatchObject({ unit_leak: 0, collision: 0, viewport_overlap: 0, viewport_overhang: 0 });
  });
});
