// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Showcase sheet C-112: the C-101 grading feature lines as an IFC file states them. The table is a live calculation
 * block that reads the same face the IFC export writes from each time the sheet draws or prints: it matches the
 * script read and the file, follows a deletion (naming the line that is gone) and its undo to the identical print,
 * and reprints in metric.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { buildSheetSceneFor, commandSchema, executeCommand, planCommit, renderCalcBlock, sceneToSvg, sheetProof, withUpgradePolicy, type Changeset, type Command, type ModelState } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { WHOLE_MODEL_READ_SCOPE } from "@permitzip/bim-pack";
import { evaluateFeatureLineExchange, type FeatureLineExchangeResult } from "@permitzip/bim-pack-civil";
import { FEATURE_LINE_EXCHANGE_BLOCK, FEATURE_LINE_EXCHANGE_LINES, FEATURE_LINE_EXCHANGE_SHEET } from "../src/seed/showcase-feature-line-exchange";

installFirstPartyAddOns();

const ft = (mm: number) => (mm / 304.8).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function read(m: ModelState): FeatureLineExchangeResult {
  const out = evaluateFeatureLineExchange(m, { featureLineIds: [...FEATURE_LINE_EXCHANGE_LINES] }, WHOLE_MODEL_READ_SCOPE);
  if ("refused" in out) throw new Error(out.refused);
  return out;
}

function block(m: ModelState): string {
  return withModelStatePacks(m, () => {
    const item = m.elements[FEATURE_LINE_EXCHANGE_BLOCK];
    const spec = item?.kind === "drawing_item" ? item.block : undefined;
    if (!spec?.calc) throw new Error("C-112 has no feature line block");
    const { text, unresolved } = renderCalcBlock(m, spec.calc, spec.subjectId);
    expect(unresolved).toEqual([]);
    return text;
  });
}

const page = (m: ModelState) => sceneToSvg(buildSheetSceneFor(m, FEATURE_LINE_EXCHANGE_SHEET, { projectName: "Showcase" }));
const row = (text: string, label: string) => text.split("\n").find((l) => l.startsWith(`${label} | `)) ?? "";

describe("Showcase C-112: feature lines in an IFC file", () => {
  const model = createShowcaseDemoModel();

  it("prints each C-101 grading line's points, heights and 3D length as the read gives them", () => {
    expect(model.elements[FEATURE_LINE_EXCHANGE_SHEET]).toMatchObject({ kind: "sheet", number: "C-112" });
    const study = read(model);
    expect(study).toMatchObject({ curves: 4, withoutCurve: 0, notWritten: 0 });
    expect(study.lines.map((l) => l.id)).toEqual([...FEATURE_LINE_EXCHANGE_LINES]);
    const text = block(model);
    for (const line of study.lines) {
      if (!line.curve) throw new Error(line.reason);
      expect(row(text, line.name)).toBe(`${line.name} | ${line.role.replace(/_/g, " ")} | ${line.closed ? "closed" : "open"} | ${line.pointsMm.length} | ${ft(line.lowMm)} ft | ${ft(line.highMm)} ft | ${ft(line.lengthMm)} ft`);
    }
    // The building pad is a closed loop of four corners: five points, ending on the first.
    expect(row(text, "Building Pad FFE")).toContain("| closed | 5 |");
    expect(text).not.toContain("No curve");
    const svg = page(model);
    expect(svg).toContain("C-101 GRADING LINES AS 3D CURVES (LIVE FROM THE MODEL)");
    expect(svg.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ")).toContain("SOUTH DRAINAGE SWALE");
  });

  it("names a deleted line with no curve, and an undo restores the identical print", () => {
    const actor = { id: "c112-test", name: "C-112 test", kind: "human" } as const;
    const commit = (head: ModelState, command: Command, history: readonly Changeset[] = []) => {
      const result = withUpgradePolicy(() => true, () => planCommit(head, [], {
        idempotencyKey: "c112-test-" + command.type, baseRevision: head.revision, actor, command,
      }, () => "2026-12-27T12:00:00.000Z", history));
      if (!result.ok) throw new Error(result.error.message);
      return result;
    };
    const beforeText = block(model);
    const beforeSvg = page(model);
    const { model: edited, changeset } = commit(model, { type: "delete_elements", ids: ["fl-south-swale"], policy: "disconnect" } as Command);
    const after = read(edited);
    expect(after).toMatchObject({ curves: 3, withoutCurve: 0, notWritten: 1 });
    expect(after.lines.find((l) => l.id === "fl-south-swale")).toMatchObject({ curve: false, reason: expect.stringContaining("No element has this id") });
    const text = block(edited);
    expect(text).toContain("fl-south-swale | No element has this id. It may have been deleted.");
    expect(row(text, "South Drainage Swale")).toBe("");
    expect(page(edited)).not.toBe(beforeSvg);

    const { model: undone } = commit(edited, { type: "undo", revision: changeset.revision }, [changeset]);
    expect(read(undone)).toEqual(read(model));
    expect(block(undone)).toBe(beforeText);
    expect(page(undone)).toBe(beforeSvg);
  });

  it("reprints heights and lengths in metric without changing the curves", () => {
    const switched = executeCommand(model, commandSchema.parse({ type: "set_model_unit_system", unitSystem: "metric", expected: "imperial" }));
    if (!switched.ok) throw new Error(switched.error.message);
    const text = block(switched.model);
    const pad = read(model).lines.find((l) => l.id === "fl-building-pad");
    if (!pad?.curve) throw new Error("pad has no curve");
    expect(row(text, "Building Pad FFE")).toContain(`| ${(pad.lengthMm / 1000).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} m`);
    expect(text).not.toMatch(/\d ft\b/);
    const proof = sheetProof(switched.model, FEATURE_LINE_EXCHANGE_SHEET, { projectName: "Showcase" });
    expect(proof.findings.filter((f) => f.kind === "unit_leak" && f.source === "generated")).toEqual([]);
  });

  it("prints without collisions, overhangs or overlaps", () => {
    const proof = sheetProof(model, FEATURE_LINE_EXCHANGE_SHEET, { projectName: "Showcase" });
    expect(proof.counts.collision).toBe(0);
    expect(proof.counts.tight).toBe(0);
    expect(proof.counts.title_block_overflow).toBe(0);
    expect(proof.counts.note_overhang).toBe(0);
  });
});
