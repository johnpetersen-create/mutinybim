/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * Showcase S-508 (#1513): nine timber posts, counted by hand. Four stand on
 * footings, four on posts and one on a beam. Only that one is reported, as
 * struct.column_on_beam's warning naming the beam. Deleting the beam in a
 * saved edit resolves it and raises struct.footing_unsupported's error.
 */
import { buildSheetSceneFor, executeCommand, renderCalcBlock, sceneToSvg, scheduleV2Paper, sheetProof, type ModelState } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { DEFAULT_LINT_CONFIG, lintEdit, LintEngine } from "@permitzip/bim-lint";
import { structuralLoadPath } from "@permitzip/bim-pack-structural";
import { createShowcaseDemoModel } from "../src/seed";
import { FEEDBACK_LOG_COLUMNS } from "../src/seed/showcase-finding-trace";
import { COLUMN_RESECTION_IDS } from "../src/seed/showcase-column-resection";
import { OWN_SECTION_IDS } from "../src/seed/showcase-own-sections";
import { SECTION_OUTLINE_IDS } from "../src/seed/showcase-section-outlines";
import { HSS_TUBE_IDS } from "../src/seed/showcase-hss-tubes";
import { SHELL_CROSSINGS_IDS } from "../src/seed/showcase-shell-crossings";
import { STUD_SPACE_IDS } from "../src/seed/showcase-stud-space";
import { POST_ON_BEAM_CALC_BLOCK, POST_ON_BEAM_FOOTING_MARKS, POST_ON_BEAM_IDS, POST_ON_BEAM_SCHEDULE, POST_ON_BEAM_SHEET } from "../src/seed/showcase-post-on-beam";

const model: ModelState = createShowcaseDemoModel("showcase-s508");
const options = { config: DEFAULT_LINT_CONFIG, onlyRules: ["struct.footing_unsupported", "struct.column_on_beam"] };
const [, , , , onBeam] = POST_ON_BEAM_IDS.upperPosts;
const [beam] = POST_ON_BEAM_IDS.beams;

it("reports the one post on a beam and preserves the seventeen unsupported columns on S-506, S-507, S-510, S-533, A-203, G-962 and A-1120", () => {
  withModelStatePacks(model, () => {
    const engine = new LintEngine();
    engine.build(model, []);
    const findings = engine.check(options);
    expect(findings.filter((f) => f.rule === "struct.footing_unsupported").flatMap((f) => f.elementIds).sort()).toEqual([
      SECTION_OUTLINE_IDS.cross, SECTION_OUTLINE_IDS.h, HSS_TUBE_IDS.squareColumn, HSS_TUBE_IDS.rectColumn, COLUMN_RESECTION_IDS["RS-C1"], COLUMN_RESECTION_IDS["RS-C2"], OWN_SECTION_IDS["OS-C1"], OWN_SECTION_IDS["OS-C2"],
      ...SHELL_CROSSINGS_IDS.posts, ...STUD_SPACE_IDS.posts, ...FEEDBACK_LOG_COLUMNS,
      "a1120-column-b2", "a1120-column-b3", "a1120-column-b4",
    ].sort());
    expect(findings.filter((f) => f.rule === "struct.column_on_beam").map((f) => [f.rule, f.severity, f.message])).toEqual([
      ["struct.column_on_beam", "warning", "TP-9 stands on TB-1, but the load path does not yet carry its load into that beam"],
    ]);
    const mine = new Set<string>(Object.values(POST_ON_BEAM_IDS).flat());
    expect(engine.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => f.rule !== "struct.column_on_beam" && f.elementIds.some((id) => mine.has(id))).map((f) => f.message)).toEqual([]);
  });
});

it("becomes the error when a saved edit deletes the beam", () => {
  withModelStatePacks(model, () => {
    const done = executeCommand(model, { type: "delete_elements", ids: [beam], policy: "disconnect" });
    if (!done.ok) throw new Error("the beam could not be deleted");
    const engine = new LintEngine();
    engine.build(model, []);
    const block = lintEdit(engine, { budgetMs: 5_000, before: model, after: done.model, changedIds: [beam], options });
    expect(block.new).toEqual([expect.objectContaining({ rule: "struct.footing_unsupported", sev: "error", ids: [onBeam], msg: "TP-9 has no footing below it, so its load reaches no foundation" })]);
    expect(block.resolved).toHaveLength(1);
  });
});

it("carries none of the post's load into the beam, as the note says", () => {
  const lp = structuralLoadPath(model);
  expect(lp.columns.find((c) => c.id === onBeam)?.bearsOn).toBeNull();
  for (const id of POST_ON_BEAM_IDS.upperPosts.slice(0, 4)) expect(lp.columns.find((c) => c.id === id)?.bearsOn?.kind).toBe("column");
  for (const id of POST_ON_BEAM_IDS.groundPosts) expect(lp.columns.find((c) => c.id === id)?.bearsOn?.kind).toBe("footing");
});

it("checks TB-1 as a wood beam with TP-9's load typed in (#2074)", () => {
  withModelStatePacks(model, () => {
    const block = model.elements[POST_ON_BEAM_CALC_BLOCK];
    const spec = block?.kind === "drawing_item" ? block.block : undefined;
    if (!spec?.calc) throw new Error("S-508 has no wood beam block");
    const { text, unresolved, dependsOn } = renderCalcBlock(model, spec.calc, spec.subjectId);
    expect(unresolved).toEqual([]);
    expect(dependsOn).toEqual([beam]);
    // By hand: M = 180 x 12² / 8 + 2,400 x 12 / 4 = 10,440 lb-ft; S = 7.5 x 11.25² / 6 = 158.2 in³; fb = 792 psi.
    // R = 1,080 + 1,200 = 2,280 lb: fv = 1.5 x 2,280 / 84.375 = 41 psi; bearing 2,280 / (7.5 x 3.75) = 81 psi.
    expect(text).toMatch(/Bending \| fb 792 psi vs Fb' \d+ psi .*WITHIN/);
    expect(text).toMatch(/Shear parallel to grain \| fv 41 psi vs Fv' 150 psi/);
    expect(text).toMatch(/fc-perp 81 psi vs Fc-perp' 500 psi/);
    expect(text).toContain("SAMPLE NUMBERS, not a real species or grade");
    expect(text).toContain("not a finding that the member meets a code");
  });
});

it("schedules each timber beam's own size and leaves its uncalculated forces blank", () => {
  const paper = withModelStatePacks(model, () => scheduleV2Paper(model, POST_ON_BEAM_SCHEDULE));
  if (paper.kind !== "list") throw new Error("expected a list");
  const { headings, rows } = paper.table.evaluated;
  expect(headings).toEqual(["MARK", "SPAN", "WIDTH", "DEPTH", "MAX MOMENT", "END REACTION"]);
  expect(rows.map((r) => r[0])).toEqual(["TB-1", "TB-2", "TB-3", "TB-4"]);
  for (const r of rows) {
    expect(r[2]).toMatch(/7 1\/2/);
    expect(r[3]).toMatch(/11 1\/4/);
    expect(r.slice(4)).toEqual(["", ""]);
  }
});

it("draws and tags the frame on S-508 with no crowded label, and stays off S-101's footing schedule", () => {
  const page = sceneToSvg(buildSheetSceneFor(model, POST_ON_BEAM_SHEET, { projectName: "Showcase" }));
  for (const text of ["TP-5", "TP-9", "TB-1", "SECTION ALONG TB-1 UNDER TP-9", "TB-1 WOOD BEAM CHECK, TP-9 AT MID-SPAN", "TIMBER BEAM SCHEDULE"]) expect(page).toContain(text);
  // With the beam schedule to its right the wood beam block is squeezed until its words break. Here each result prints whole.
  expect(page.match(/>WITHIN</g)).toHaveLength(6);
  expect(sheetProof(model, POST_ON_BEAM_SHEET, { projectName: "Showcase" }).findings).toEqual([]);
  const campus = sceneToSvg(buildSheetSceneFor(model, "sheet-s101", { projectName: "Showcase" }));
  expect(campus).toContain("FOOTING AND PILE CAP SCHEDULE");
  for (const mark of POST_ON_BEAM_FOOTING_MARKS) expect(campus).not.toContain(`>${mark}<`);
});
