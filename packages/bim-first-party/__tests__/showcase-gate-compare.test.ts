/**
 * @jest-environment node
 *
 * Sheet G-963 (#2261, later step 2): the design record against the as-built,
 * gate to gate. A site office drawn and frozen at construction documents, a
 * partition added on site, the as-built frozen with its own lineage label. A live
 * calculation block stores only the two gate ids and compares the gates each
 * time the sheet draws: the site office's cost code shows one more wall, its
 * length and face area. Quantities only. A gate that is gone, or whose
 * record no longer matches its digest, prints why it can't compare. The model
 * is back at its first stage after the seed, as it was before.
 */
import { buildSheetSceneFor, renderCalcBlock, sceneToSvg, sheetDependsOn, sheetProof, type ModelState } from "@permitzip/bim-kernel";
import { gateComparisonSheetOptions } from "@permitzip/bim-kernel/calc-sheets";
import { currentStageIdOf, gateSummaries, type GateElement } from "@permitzip/bim-kernel/lifecycle";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { GATE_COMPARE_BLOCK, GATE_COMPARE_GATES, GATE_COMPARE_PARTITION, GATE_COMPARE_SHEET } from "../src/seed/showcase-gate-compare";

const model = createShowcaseDemoModel();

const page = (m: ModelState) => sceneToSvg(buildSheetSceneFor(m, GATE_COMPARE_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ").replace(/&quot;/g, "\"");

function block(m: ModelState, refused = false): string {
  return withModelStatePacks(m, () => {
    const item = m.elements[GATE_COMPARE_BLOCK];
    const spec = item?.kind === "drawing_item" ? item.block : undefined;
    if (!spec?.calc) throw new Error("G-963 has no gate comparison block");
    const { text, unresolved } = renderCalcBlock(m, spec.calc, spec.subjectId);
    expect(unresolved).toEqual(refused ? [spec.calc.template] : []);
    return text;
  });
}

const without = (m: ModelState, id: string): ModelState => {
  const elements = { ...m.elements };
  delete elements[id];
  return { ...m, elements };
};

describe("Showcase G-963: design record against as-built", () => {
  it("holds the two gates, intact, and is back at its first stage", () => {
    const gates = gateSummaries(model.elements).filter((g) => g.id.startsWith("gate-g963-"));
    expect(gates.map((g) => [g.id, g.stageId, g.label, g.lineageId, g.frozenBy, g.intact])).toEqual([
      [GATE_COMPARE_GATES.design, "construction_documents", "Design record (CD issue)", "main", "Campus EOR", true],
      [GATE_COMPARE_GATES.asBuilt, "occupancy", "As built at handover", "as-built", "Campus EOR", true],
    ]);
    expect(currentStageIdOf(model.elements)).toBe("due_diligence");
  });

  it("stores only the two gate ids and prints the site office's lines live, with no amounts", () => {
    expect(model.elements[GATE_COMPARE_SHEET]).toMatchObject({ kind: "sheet", number: "G-963" });
    const item = model.elements[GATE_COMPARE_BLOCK];
    if (item?.kind !== "drawing_item" || !item.block?.calc) throw new Error("missing the G-963 block");
    expect(item.block.calc).toEqual({ template: "kernel.gate_comparison", options: gateComparisonSheetOptions({ from: GATE_COMPARE_GATES.design, to: GATE_COMPARE_GATES.asBuilt }) });
    const text = block(model);
    expect(text).toContain("G963-OFFICE | Count | 4 ea | 5 ea | +1 ea | not recorded +1 ea");
    expect(text).toContain("G963-OFFICE | Length | 100 ft | 120 ft | +20 ft | not recorded +20 ft");
    expect(text).toContain("lineage main,");
    expect(text).toContain("lineage as-built,");
    expect(text).toContain("different recorded lineages");
    const svg = page(model);
    expect(svg).toContain("DESIGN RECORD AGAINST AS-BUILT (LIVE FROM THE TWO GATES)");
    expect(svg).toContain("G963-OFFICE");
    expect(svg).not.toMatch(/\$|USD/);
    expect(JSON.stringify(model.elements["note-g963-gate-compare"])).toContain("cost.compareGates");
    expect(model.elements[GATE_COMPARE_PARTITION]).toMatchObject({ kind: "wall" });
  });

  it("redraws when either gate changes, and prints why when one is gone or changed", () => {
    const reads = sheetDependsOn(model, GATE_COMPARE_SHEET, { includeMarkups: false });
    expect(reads(GATE_COMPARE_GATES.design, model.elements[GATE_COMPARE_GATES.design])).toBe(true);
    expect(reads(GATE_COMPARE_GATES.asBuilt, undefined)).toBe(true);
    const before = page(model);
    const gone = without(model, GATE_COMPARE_GATES.asBuilt);
    expect(block(gone, true)).toContain(`Not compared: there is no gate ${GATE_COMPARE_GATES.asBuilt} in this model`);
    expect(page(gone)).not.toBe(before);
    const g = model.elements[GATE_COMPARE_GATES.asBuilt] as unknown as GateElement;
    const changed = { ...model, elements: { ...model.elements, [g.id]: { ...g, gate: { ...g.gate, label: "Edited after" } } } } as unknown as ModelState;
    expect(block(changed, true)).toContain(`Not compared: gate ${GATE_COMPARE_GATES.asBuilt} no longer matches the digest it was frozen with`);
    for (const invalid of [gone, changed]) {
      expect(page(invalid)).not.toContain("Lines that differ = 0");
      expect(sheetDependsOn(invalid, GATE_COMPARE_SHEET, { includeMarkups: false })(g.id, model.elements[g.id])).toBe(true);
    }
    const restored = { ...gone, elements: { ...gone.elements, [g.id]: model.elements[g.id]! } };
    expect(page(restored)).toBe(before);
    expect(block(restored)).toContain("G963-OFFICE");
    const design = model.elements[GATE_COMPARE_GATES.design] as unknown as GateElement;
    const same = { ...model, elements: { ...model.elements, [g.id]: { ...g, gate: design.gate, digest: design.digest } } } as unknown as ModelState;
    expect(block(same)).toContain("Lines that differ = 0");
    expect(block(same)).toContain("No quantity differs");
    expect(block(same)).toContain("same recorded lineage");
  });

  it("prints without findings", () => {
    expect(sheetProof(model, GATE_COMPARE_SHEET).findings).toEqual([]);
  });
});
