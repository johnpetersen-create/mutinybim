// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Showcase A-204: what stands inside a wall. The check leaves a post, a
 * header, a pipe, a recessed box and a drain arm that turns down there in a
 * partition's studs alone, says how far two that don't fit stand into which layer, and reads block as a solid. In a
 * block wall with a sloped top, a box in its own pocket is no clash, and one
 * set too far in says by how much.
 */
import { buildSheetSceneFor, sceneToSvg, sheetProof } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { STUD_SPACE_FINDINGS, STUD_SPACE_GROUP, STUD_SPACE_IDS, STUD_SPACE_SHEET } from "../src/seed/showcase-stud-space";
import { isShowcaseStudyGroup } from "../src/seed/showcase-takeoff";

const model = createShowcaseDemoModel("showcase-a204");
const strip = new Set<string>(Object.values(STUD_SPACE_IDS).flat());

describe("Showcase A-204: inside a wall", () => {
  const found = withModelStatePacks(model, () => {
    const engine = new LintEngine();
    engine.build(model, []);
    return engine.check({ config: DEFAULT_LINT_CONFIG, onlyRules: ["clash-hard", "clash-soft", "struct.member_clash", "cast-in-host", "penetration"] }).filter((f) => f.elementIds.some((id) => strip.has(id)));
  });

  it("reports the two that don't fit the studs, the riser out of the wall's end, the pipe in block and the box past its pocket, and nothing else", () => {
    const sorted = (rows: readonly (readonly [string, readonly string[]])[]) => rows.map(([rule, ids]) => `${rule} ${[...ids].sort().join(" ")}`).sort();
    expect(sorted(found.filter((f) => f.rule !== "penetration").map((f) => [f.rule, f.elementIds]))).toEqual(sorted(STUD_SPACE_FINDINGS));
    const about = (id: string) => found.find((f) => f.elementIds.some((e) => e === id))?.message ?? "";
    expect(about("a204-pipe-2-s1")).toMatch(/doesn't fit in the studs of wall .* into .*[Gg]ypsum/);
    expect(about("a204-box-2")).toMatch(/BX-2 doesn't fit in the studs of wall .* into .*[Gg]ypsum/);
    expect(about("a204-pipe-3-s1")).toMatch(/passes .* into wall/);
    expect(about("a204-pipe-5-s1")).toMatch(/comes 0\.287" out of the end of wall/);
    expect(about("a204-box-4")).toMatch(/BX-4 stands 0\.5" past its 0'-3" deep pocket in wall/);
    // The wall over the boxes really slopes.
    const wall = model.elements["a204-wall-4"];
    expect(wall?.kind === "wall" && wall.bodyProfile?.map((q) => Math.round(q.topMm / 304.8))).toEqual([5, 11]);
  });

  it("lists the pipe in the sleeve cast into the block as a crossing to seal, not a clash (#275)", () => {
    expect(model.elements["a204-sleeve-1"]).toMatchObject({ kind: "part", castInId: "a204-wall-3" });
    const listed = found.filter((f) => f.rule === "penetration");
    expect(listed.map((f) => [...f.elementIds].sort())).toEqual([["a204-pipe-6-s1", "a204-wall-3"]]);
    expect(listed[0]?.message).toMatch(/at .*SL-1/);
  });

  it("stays out of the building's schedules", () => {
    expect(isShowcaseStudyGroup(STUD_SPACE_GROUP)).toBe(true);
  });

  it("prints with no overlaps", () => {
    const svg = sceneToSvg(buildSheetSceneFor(model, STUD_SPACE_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
    expect(svg).toContain("INSIDE A WALL");
    for (const mark of ["BX-2", "BX-3", "BX-4"]) expect(svg).toContain(mark);
    expect(sheetProof(model, STUD_SPACE_SHEET, { projectName: "Showcase" }).counts).toMatchObject({ unit_leak: 0, collision: 0, viewport_overlap: 0, viewport_overhang: 0 });
  });
});
