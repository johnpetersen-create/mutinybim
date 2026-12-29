// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Showcase sheet C-138: the three C-121 massing options on Lot M-1 in one live
 * table. Each row matches the option's own massing fit; the tower fails on
 * height and that is its worst breach. Pushing the bar's top floor past the
 * setback line changes the bar's row on the printed page, the undo prints the
 * page again exactly, and the page prints without collisions.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { copyOfShowcase } from "@permitzip/bim-first-party/seed";
import { buildSheetSceneFor, planCommit, renderCalcBlock, sceneToSvg, sheetProof, withUpgradePolicy, type Changeset, type Command, type ModelState } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { WHOLE_MODEL_READ_SCOPE } from "@permitzip/bim-pack";
import { evaluateMassingComparison, evaluateMassingFit, type MassingCompareResult } from "@permitzip/bim-pack-civil";
import { MASSING_COMPARE_SHEET, MASSING_OPTIONS, massingCompareInput, massingFitInput } from "../src/seed/showcase-massing-options";

installFirstPartyAddOns();

function compare(m: ModelState): MassingCompareResult {
  const out = evaluateMassingComparison(m, massingCompareInput(), WHOLE_MODEL_READ_SCOPE);
  if ("refused" in out) throw new Error(out.refused);
  return out;
}

function table(m: ModelState): string {
  return withModelStatePacks(m, () => {
    const item = m.elements["c138-compare"];
    const spec = item?.kind === "drawing_item" ? item.block : undefined;
    if (!spec?.calc) throw new Error("C-138 has no massing comparison block");
    const { text, unresolved } = renderCalcBlock(m, spec.calc, spec.subjectId);
    expect(unresolved).toEqual([]);
    return text;
  });
}

const page = (m: ModelState) => sceneToSvg(buildSheetSceneFor(m, MASSING_COMPARE_SHEET, { projectName: "Showcase" }));

describe("Showcase C-138: massing options compared", () => {
  const model = copyOfShowcase();

  it("prints one row per option, each the option's own fit, with the tower failing on height", () => {
    expect(model.elements[MASSING_COMPARE_SHEET]).toMatchObject({ kind: "sheet", number: "C-138" });
    const cmp = compare(model);
    expect(cmp.rows.map((r) => r.groupId)).toEqual([...MASSING_OPTIONS]);
    for (const row of cmp.rows) expect(row.fit).toEqual(evaluateMassingFit(model, massingFitInput(row.groupId), WHOLE_MODEL_READ_SCOPE));
    expect(cmp.rows.map((r) => [r.envelope, r.storeys, r.worstBreach?.control ?? null])).toEqual([
      ["inside", 4, null],
      ["inside", 5, null],
      ["outside", 7, "height"],
    ]);
    const text = table(model);
    for (const words of ["Options side by side", "Option A: bar", "38,400 sf", "Option B: L", "42,500 sf", "Option C: podium and tower", "45,200 sf", "PASS", "FAIL", "height 12 ft over (16%)", "not available", "Not on a sheet"]) {
      expect(text).toContain(words);
    }
    const svg = page(model);
    expect(svg).toContain("MASSING OPTIONS COMPARED");
    expect(svg).toContain(">45,200 sf<");
    expect(svg).toContain(">FAIL<");
  });

  it("follows a moved floor on the printed page, and the undo prints it again exactly", () => {
    const actor = { id: "c138-test", name: "C-138 test", kind: "human" } as const;
    const commit = (head: ModelState, command: Command, history: readonly Changeset[] = []) => {
      const result = withUpgradePolicy(() => true, () => planCommit(head, [], {
        idempotencyKey: "c138-test-" + command.type, baseRevision: head.revision, actor, command,
      }, () => "2026-12-29T12:00:00.000Z", history));
      if (!result.ok) throw new Error(result.error.message);
      return result;
    };
    const before = page(model);
    const top = model.elements["massing-opt-bar-s4"];
    if (top?.kind !== "slab" || top.placement?.kind !== "area") throw new Error("C-121 bar has no top floor");
    const placement = { ...top.placement, outline: top.placement.outline.map((p) => ({ x: p.x, y: p.y + 20 * 304.8 })) };
    const { model: moved, changeset } = commit(model, { type: "set_element_placement", elementId: top.id, placement } as unknown as Command);
    expect(compare(moved).rows[0]).toMatchObject({ envelope: "outside", worstBreach: { control: "setbacks" } });
    expect(table(moved)).toContain("setbacks");
    expect(page(moved)).not.toBe(before);

    const { model: undone } = commit(moved, { type: "undo", revision: changeset.revision }, [changeset]);
    expect(table(undone)).toBe(table(model));
    expect(page(undone)).toBe(before);
  });

  it("prints without collisions, overhangs or overlaps", () => {
    const proof = sheetProof(model, MASSING_COMPARE_SHEET, { projectName: "Showcase" });
    expect(proof.counts.collision).toBe(0);
    expect(proof.counts.tight).toBe(0);
    expect(proof.counts.title_block_overflow).toBe(0);
    expect(proof.counts.note_overhang).toBe(0);
  });
});
