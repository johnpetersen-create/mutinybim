// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Showcase sheet C-118: Parcel B-1's site yield from stated controls. The
 * figures are a live calculation block that works the same read as
 * `civil.yieldStudy` each time the sheet draws or prints: it prints the
 * controls with their sources, every step, the binding control and the
 * unverified FAR as a not-checked result, follows an edit to the parcel and
 * its undo, and the printed page matches the script read at every step.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { buildSheetSceneFor, commandSchema, executeCommand, planCommit, renderCalcBlock, sceneToSvg, sheetProof, withUpgradePolicy, type Changeset, type Command, type ModelState } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { WHOLE_MODEL_READ_SCOPE } from "@permitzip/bim-pack";
import { evaluateSiteYield, type SiteYieldResult } from "@permitzip/bim-pack-civil";
import { SHOWCASE_SITE_YIELD_INPUT, SITE_YIELD_BLOCK, SITE_YIELD_SHEET } from "../src/seed/showcase-site-yield";

installFirstPartyAddOns();

const SF = 304.8 * 304.8;
const sf = (mm2: number | null) => Math.round((mm2 ?? Number.NaN) / SF).toLocaleString("en-US");

function read(m: ModelState): SiteYieldResult {
  const study = evaluateSiteYield(m, SHOWCASE_SITE_YIELD_INPUT, WHOLE_MODEL_READ_SCOPE);
  if ("refused" in study) throw new Error(study.refused);
  return study;
}

function block(m: ModelState): string {
  return withModelStatePacks(m, () => {
    const item = m.elements[SITE_YIELD_BLOCK];
    const spec = item?.kind === "drawing_item" ? item.block : undefined;
    if (!spec?.calc) throw new Error("C-118 has no yield study block");
    const { text, unresolved } = renderCalcBlock(m, spec.calc, spec.subjectId);
    expect(unresolved).toEqual([]);
    return text;
  });
}

const page = (m: ModelState) => sceneToSvg(buildSheetSceneFor(m, SITE_YIELD_SHEET, { projectName: "Showcase" }));
const row = (text: string, label: string) => text.split("\n").find((l) => l.startsWith(`${label} | `)) ?? "";

/** The block's figures are the script read's figures, on the block and on the printed page. */
function expectMatchesRead(m: ModelState) {
  const study = read(m);
  const text = block(m);
  expect(row(text, "FAR cap")).toContain(`| ${sf(study.farCapMm2)} | sf |`);
  expect(row(text, "Gross floor area")).toContain(`| ${sf(study.grossAreaMm2)} | sf |`);
  expect(row(text, "Net area")).toContain(`| ${sf(study.netAreaMm2)} | sf |`);
  expect(row(text, "Units")).toContain(`| ${study.units} | units |`);
  expect(row(text, "Parking stalls")).toContain(`| ${study.stalls} | stalls |`);
  expect(text).toContain(study.bindingMessage!);
  const svg = page(m);
  for (const figure of [sf(study.grossAreaMm2), sf(study.netAreaMm2)]) expect(svg).toContain(`>${figure}<`);
  return { study, text, svg };
}

describe("Showcase C-118: site yield study", () => {
  const model = createShowcaseDemoModel();

  it("prints the controls, steps, binding control and not-checked result the read works", () => {
    const study = read(model);
    expect(study).toMatchObject({ state: "not_checked", unverified: ["FAR limit"], storeys: 5, units: 26, stalls: 26, binding: ["far"] });
    expect(model.elements[SITE_YIELD_SHEET]).toMatchObject({ kind: "sheet", number: "C-118" });
    const { text, svg } = expectMatchesRead(model);
    expect(text).toContain("Result | NOT CHECKED (UNVERIFIED)");
    expect(text).toContain("| UNVERIFIED");
    for (const step of study.steps) expect(text).toContain(`${step.label} | `);
    expect(svg).toContain("YIELD, STEP BY STEP (LIVE FROM THE PARCEL AND SETBACK ZONE)");
    expect(svg).toContain(">27,300<");
  });

  it("follows an edit to the parcel's FAR and its undo, on the block and on the printed page", () => {
    const actor = { id: "c118-test", name: "C-118 test", kind: "human" } as const;
    const commit = (head: ModelState, command: Command, history: readonly Changeset[] = []) => {
      const result = withUpgradePolicy(() => true, () => planCommit(head, [], {
        idempotencyKey: "c118-test-" + command.type, baseRevision: head.revision, actor, command,
      }, () => "2026-12-26T12:00:00.000Z", history));
      if (!result.ok) throw new Error(result.error.message);
      return result;
    };
    const { model: edited, changeset } = commit(model, { type: "set_element_values", elementIds: ["civil-parcel-1"], values: { "civil.max_far": 1 } } as Command);
    const after = expectMatchesRead(edited);
    expect(after.study).toMatchObject({ units: 40, binding: ["far"] });
    expect(sf(after.study.grossAreaMm2)).toBe("42,000");
    expect(after.svg).not.toContain(">27,300<");

    const { model: undone } = commit(edited, { type: "undo", revision: changeset.revision }, [changeset]);
    const back = expectMatchesRead(undone);
    expect(back.study).toMatchObject({ units: 26 });
    expect(block(undone)).toBe(block(model));
  });

  it("reprints lengths and areas in the model units without changing the yield", () => {
    const switched = executeCommand(model, commandSchema.parse({ type: "set_model_unit_system", unitSystem: "metric", expected: "imperial" }));
    if (!switched.ok) throw new Error(switched.error.message);
    const text = block(switched.model);
    // 65 × 0.3048 = 19.812 m. 27,300 × 0.3048² = 2,536.25 m² to two decimals.
    expect(text).toContain("Height cap | 19.81 m |");
    expect(row(text, "Gross floor area")).toContain("| 2,536 | m² |");
    expect(row(text, "Units")).toContain("| 26 | units |");
    expect(row(text, "Parking stalls")).toContain("| 26 | stalls |");
    const proof = sheetProof(switched.model, SITE_YIELD_SHEET, { projectName: "Showcase" });
    expect(proof.findings.filter((f) => f.kind === "unit_leak" && f.source === "generated")).toEqual([]);
    expect(row(block(model), "Gross floor area")).toContain("| 27,300 | sf |");
  });

  it("prints without collisions, overhangs or overlaps", () => {
    const proof = sheetProof(model, SITE_YIELD_SHEET, { projectName: "Showcase" });
    expect(proof.counts.collision).toBe(0);
    expect(proof.counts.tight).toBe(0);
    expect(proof.counts.viewport_overhang).toBe(0);
    expect(proof.counts.viewport_overlap).toBe(0);
    expect(proof.counts.title_block_overflow).toBe(0);
    expect(proof.counts.note_overhang).toBe(0);
  });
});
