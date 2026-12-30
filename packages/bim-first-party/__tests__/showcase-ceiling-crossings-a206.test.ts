// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Showcase A-206: what passes through a ceiling. The coordination check
 * reports the ladder with no opening and the one whose opening is too narrow,
 * and the box that hangs below the ceiling it goes above, and leaves the rest alone.
 */
import { buildSheetSceneFor, sceneToSvg, sheetProof } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { CEILING_CROSSINGS_FINDINGS, CEILING_CROSSINGS_GROUP, CEILING_CROSSINGS_IDS, CEILING_CROSSINGS_SHEET } from "../src/seed/showcase-ceiling-crossings";
import { isShowcaseStudyGroup } from "../src/seed/showcase-takeoff";

const model = createShowcaseDemoModel("showcase-a206");
const strip = new Set<string>(Object.values(CEILING_CROSSINGS_IDS).flat());

describe("Showcase A-206: through the ceiling", () => {
  const found = withModelStatePacks(model, () => {
    const engine = new LintEngine();
    engine.build(model, []);
    return engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "coordination" } });
  });

  it("reports the ladder with no opening, the one whose opening is too narrow and the box that hangs below, and nothing else on the strip", () => {
    const onStrip = found.filter((f) => f.elementIds.some((id) => strip.has(id)));
    const ceiling = CEILING_CROSSINGS_IDS.ceiling[0];
    expect(onStrip.map((f) => [f.rule, f.severity, f.elementIds.includes(ceiling as never), f.elementIds.find((id) => (id as string) !== ceiling)]).sort())
      .toEqual(CEILING_CROSSINGS_FINDINGS.map((id) => ["ceiling-no-opening", "warning", true, id]).sort());
    const about = (id: string) => onStrip.find((f) => (f.elementIds as readonly string[]).includes(id))?.message;
    expect(about("a206-ladder-1")).toBe("L-1 passes through ceiling a206-ceiling at 9'-0\" with no opening: it needs one at least 1'-8\" x 0'-2 1/2\"");
    expect(about("a206-ladder-3")).toBe("L-3 doesn't fit the opening in ceiling a206-ceiling at 9'-0\": it needs one at least 1'-8\" x 0'-2 1/2\"");
  });

  it("says how far the box above the ceiling hangs below it", () => {
    const box = found.find((f) => f.elementIds.some((id) => (id as string) === "a206-box-1"));
    expect(box?.message).toBe("VAV-1 goes above the ceiling, but hangs 0'-3\" below ceiling a206-ceiling at 9'-0\"");
    expect(box?.fix?.hint).toContain("raise it at least 0'-3 13/16\"");
  });

  it("finds no part through a ceiling anywhere else, and lists only the two duct risers through the M-205 soffits", () => {
    const elsewhere = found.filter((f) => f.rule.startsWith("ceiling-") && f.rule.endsWith("-opening") && !f.elementIds.some((id) => strip.has(id)));
    expect(elsewhere.map((f) => [f.rule, f.severity, /ceiling (\S+) at (.*)$/.exec(f.message)?.slice(1)])).toEqual(["1b", "2b"].map((riser) => ["ceiling-riser-opening", "info", [`m205-soffit-${riser}-1`, "9'-0\" with no opening: it needs one at least 1'-2\" x 0'-10\""]]));
  });

  it("stays out of the building's schedules", () => {
    expect(isShowcaseStudyGroup(CEILING_CROSSINGS_GROUP)).toBe(true);
  });

  it("prints with no overlaps", () => {
    const svg = sceneToSvg(buildSheetSceneFor(model, CEILING_CROSSINGS_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
    for (const mark of ["L-1", "L-2", "L-3", "P-1", "VAV-1", "VAV-2", "THROUGH THE CEILING"]) expect(svg).toContain(mark);
    expect(sheetProof(model, CEILING_CROSSINGS_SHEET, { projectName: "Showcase" }).counts).toMatchObject({ unit_leak: 0, collision: 0, viewport_overlap: 0, viewport_overhang: 0 });
  });
});
