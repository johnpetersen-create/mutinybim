/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/** Showcase S-535: both ends of both rafters come down through the plates on the stud under them, and nothing is reported until one is raised. */
import { buildSheetSceneFor, sceneToSvg, sheetProof, type ModelState } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { structuralLoadPath } from "@permitzip/bim-pack-structural";
import { createShowcaseDemoModel } from "../src/seed";
import { RAFTER_PLATES_IDS, RAFTER_PLATES_SHEET } from "../src/seed/showcase-rafter-plates";

const model: ModelState = createShowcaseDemoModel("showcase-s535");
const mine = new Set<string>(Object.values(RAFTER_PLATES_IDS).flat());
const [first] = RAFTER_PLATES_IDS.rafters;

const findings = (m: ModelState) => withModelStatePacks(m, () => {
  const engine = new LintEngine();
  engine.build(m, []);
  return engine.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => f.elementIds.some((id) => mine.has(id))).map((f) => `${f.rule}: ${f.message}`);
});

it("gives each rafter end to the stud the note names", () => {
  const path = structuralLoadPath(model);
  const studs = path.beams.filter((b) => (RAFTER_PLATES_IDS.rafters as readonly string[]).includes(b.id)).map((b) => [b.id, b.startColumnId, b.endColumnId]).sort();
  expect(studs).toEqual([
    ["s535-rafter-1", "s535-stud-low-1", "s535-stud-high-1"],
    ["s535-rafter-2", "s535-stud-low-3", "s535-stud-high-3"],
  ]);
  expect(path.unsupportedBeamEnds.filter((u) => mine.has(u.beamId))).toEqual([]);
});

it("reports nothing as drawn, and both ends of a rafter raised off the plates", () => {
  expect(findings(model)).toEqual([]);
  const rafter = model.elements[first];
  if (rafter?.kind !== "beam" || rafter.placement?.kind !== "line") throw new Error("The rafter is missing");
  const placement = { ...rafter.placement, startOffsetMm: rafter.placement.startOffsetMm + 100, endOffsetMm: rafter.placement.endOffsetMm + 100 };
  const raised = findings({ ...model, elements: { ...model.elements, [first]: { ...rafter, placement } } });
  expect(raised).toHaveLength(2);
  for (const said of raised) expect(said).toMatch(/^struct\.bearing_length: S[LH]-2 is .+ from R-1 at its (start|end) but stops too low to carry it/);
});

it("prints S-535 with its marks and no layout finding", () => {
  const page = sceneToSvg(buildSheetSceneFor(model, RAFTER_PLATES_SHEET, { projectName: "Showcase" }));
  for (const text of ["R-1", "R-2", "SL-2", "SH-2", "PL-2", "PH-2", "SECTION ALONG RAFTER R-1", "R-1 ON THE HIGH PLATES"]) expect(page).toContain(text);
  expect(sheetProof(model, RAFTER_PLATES_SHEET, { projectName: "Showcase" }).findings).toEqual([]);
});
