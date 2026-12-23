// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Showcase A-204: what stands inside a stud wall. The check leaves a post, a
 * header, a pipe and a recessed box in a partition's studs alone, says how far
 * two that don't fit stand into which layer, and reads block as a solid.
 */
import { buildSheetSceneFor, sceneToSvg, sheetProof } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { STUD_SPACE_FINDINGS, STUD_SPACE_GROUP, STUD_SPACE_IDS, STUD_SPACE_SHEET } from "../src/seed/showcase-stud-space";
import { isShowcaseStudyGroup } from "../src/seed/showcase-takeoff";

const model = createShowcaseDemoModel("showcase-a204");
const strip = new Set<string>(Object.values(STUD_SPACE_IDS).flat());

describe("Showcase A-204: inside a stud wall", () => {
  const found = withModelStatePacks(model, () => {
    const engine = new LintEngine();
    engine.build(model, []);
    return engine.check({ config: DEFAULT_LINT_CONFIG, onlyRules: ["clash-hard", "clash-soft", "struct.member_clash"] }).filter((f) => f.elementIds.some((id) => strip.has(id)));
  });

  it("reports the two that don't fit and the pipe in block, and nothing in the first wall", () => {
    const sorted = (rows: readonly (readonly [string, readonly string[]])[]) => rows.map(([rule, ids]) => `${rule} ${[...ids].sort().join(" ")}`).sort();
    expect(sorted(found.map((f) => [f.rule, f.elementIds]))).toEqual(sorted(STUD_SPACE_FINDINGS));
    const about = (id: string) => found.find((f) => f.elementIds.some((e) => e === id))?.message ?? "";
    expect(about("a204-pipe-2-s1")).toMatch(/doesn't fit in the studs of wall .* into .*[Gg]ypsum/);
    expect(about("a204-box-2")).toMatch(/BX-2 doesn't fit in the studs of wall .* into .*[Gg]ypsum/);
    expect(about("a204-pipe-3-s1")).toMatch(/passes .* into wall/);
  });

  it("stays out of the building's schedules", () => {
    expect(isShowcaseStudyGroup(STUD_SPACE_GROUP)).toBe(true);
  });

  it("prints with no overlaps", () => {
    const svg = sceneToSvg(buildSheetSceneFor(model, STUD_SPACE_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
    expect(svg).toContain("INSIDE A STUD WALL");
    expect(svg).toContain("BX-2");
    expect(sheetProof(model, STUD_SPACE_SHEET, { projectName: "Showcase" }).counts).toMatchObject({ unit_leak: 0, collision: 0, viewport_overlap: 0, viewport_overhang: 0 });
  });
});
