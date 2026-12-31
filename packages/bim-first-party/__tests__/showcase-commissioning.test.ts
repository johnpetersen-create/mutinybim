/**
 * @jest-environment node
 *
 * Showcase sheet M-710 (#2287): commissioning checklists for the fans and
 * pumps, two live blocks from supplied templates. Each block stores only its
 * template; the rows, dropped steps and design targets are read from the
 * model every time the sheet draws: a type edit changes the print, undo
 * restores it exactly, and a deleted unit leaves the checklist.
 */
import {
  buildSheetSceneFor, commissioningChecklist, commissioningSystemSummary, planCommit, sceneToSvg, sheetProof, withUpgradePolicy,
  type Changeset, type Command, type ModelState,
} from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";
import {
  COMMISSIONING_FAN_BLOCK, COMMISSIONING_PUMP_BLOCK, COMMISSIONING_SHEET, COMMISSIONING_SUMMARY_BLOCK, COMMISSIONING_SUMMARY_SHEET,
  SHOWCASE_FAN_CHECKLIST, SHOWCASE_PUMP_CHECKLIST,
} from "../src/seed/showcase-commissioning";

let model: ModelState;
beforeAll(() => {
  model = createShowcaseDemoModel("showcase-commissioning");
}, 300_000);

const scene = (m: ModelState) => buildSheetSceneFor(m, COMMISSIONING_SHEET, { projectName: "Showcase" });
const print = (m: ModelState) => sceneToSvg(scene(m)).replace(/\u00a0/g, " ");
const words = (m: ModelState) => scene(m).primitives.flatMap((p) => (p.kind === "text" ? [p.text] : []));
const actor = { id: "m710-test", name: "Commissioning test", kind: "human" } as const;
const commit = (head: ModelState, command: Command, history: readonly Changeset[] = []) => {
  const result = withUpgradePolicy(() => true, () => planCommit(head, [], {
    idempotencyKey: `m710-${command.type}-${head.revision}`, baseRevision: head.revision, actor, command,
  }, () => "2026-12-27T12:00:00.000Z", history));
  if (!result.ok) throw new Error(result.error.message);
  return result;
};

describe("Showcase M-710: equipment commissioning checklists", () => {
  it("is one sheet with two live blocks that store only their template", () => {
    expect(model.elements[COMMISSIONING_SHEET]).toMatchObject({ kind: "sheet", number: "M-710" });
    expect(Object.values(model.elements).filter((e) => e.kind === "sheet" && Reflect.get(e, "number") === "M-710")).toHaveLength(1);
    for (const id of [COMMISSIONING_FAN_BLOCK, COMMISSIONING_PUMP_BLOCK]) {
      const item = model.elements[id];
      expect(item).toMatchObject({ kind: "drawing_item", ownerId: COMMISSIONING_SHEET, shape: "field_block", block: { calc: { template: "kernel.commissioning_checklist" } } });
      // Nothing read is stored: no target value is written in the block.
      expect(JSON.stringify(item)).not.toContain("300 cfm");
    }
  });

  it("reads the fans and both pumps, drops what a unit has nothing for and reports the missing target", () => {
    const fans = commissioningChecklist(model.elements, { templates: [SHOWCASE_FAN_CHECKLIST] });
    expect(fans.equipment.map((id) => (model.elements[id] as { mark: string }).mark)).toEqual(["EF-1", "SF-1", "SF-6"]);
    const ef1 = (key: string) => fans.rows.find((r) => r.mark === "EF-1" && r.step.key === key)!;
    expect(ef1("airflow").target).toMatchObject({ value: 300, unit: "cfm", param: "exhaust_cfm", basis: "type" });
    expect(ef1("static")).toMatchObject({ targetStatus: "missing" });
    expect(ef1("proof").targetStatus).toBe("none");
    expect(fans.skipped.filter((s) => s.mark === "SF-1").map((s) => s.because)).toEqual(["no electrical connector (power)", "no electrical connector (power)", "no electrical connector (electrical.controls)"]);
    expect(fans.problems).toEqual([]);
    const pumps = commissioningChecklist(model.elements, { templates: [SHOWCASE_PUMP_CHECKLIST] });
    expect(pumps.rows.filter((r) => r.step.key === "head")).toMatchObject([
      { mark: "BP-9", targetStatus: "no-unit", target: { value: 115 } },
      { mark: "RP-1", targetStatus: "no-unit", target: { value: 12 } },
    ]);
    expect(pumps.skipped.map((s) => [s.mark, s.step, s.because])).toEqual([
      ["BP-9", "drive", "no value for drive"], ["RP-1", "drive", "no value for drive"],
    ]);
  });

  it("prints both checklists with their targets, MISSING and the dropped steps", () => {
    const w = words(model);
    expect(w).toEqual(expect.arrayContaining(["FAN FUNCTIONAL CHECKLIST (LIVE)", "PUMP FUNCTIONAL CHECKLIST (LIVE)", "300 cfm", "800 cfm", "5 gpm", "12 (NO UNIT)", "MISSING", "STEPS THAT DROP OUT", "M-710"]));
    expect(w).toContain("no electrical connector (electrical.controls)");
  });

  it("draws from the model each time: a type edit changes the print and undo restores it exactly", () => {
    const before = print(model);
    const ef1 = model.elements["ef-1"];
    if (ef1?.kind !== "part") throw new Error("missing EF-1");
    const type = model.elements[ef1.typeId];
    if (type?.kind !== "part_type") throw new Error("missing EF-1 type");
    const definition = { ...type.definition, typeValues: { ...type.definition.typeValues, exhaust_cfm: 350 } };
    const { model: edited, changeset } = commit(model, { type: "save_part_types", preserveInstanceParams: true, types: [{ typeId: type.id, definition }] });
    const after = print(edited);
    expect(after).not.toBe(before);
    expect(words(edited)).toContain("350 cfm");
    expect(words(edited)).not.toContain("300 cfm");
    const { model: restored } = commit(edited, { type: "undo", revision: changeset.revision }, [changeset]);
    expect(print(restored)).toBe(before);
  });

  it("a deleted unit leaves the checklist", () => {
    const { model: edited } = commit(model, { type: "delete_elements", ids: ["m406-sf-6"] } as Command);
    expect(words(edited)).not.toContain("1600 cfm");
    expect(words(model)).toContain("1600 cfm");
  });
});

describe("Showcase M-710 recorded results & M-713 commissioning summary by system (#2287 Later Steps)", () => {
  it("prints recorded results on M-710 with zero sheetProof mismatches", () => {
    const joined = words(model).join(" ");
    expect(joined).toContain("295 cfm");
    expect(joined).toContain("3.5 gpm");
    expect(joined).toContain("PASS (IN TOL)");
    expect(joined).toContain("FAIL (OUT OF TOL)");
    expect(sheetProof(model, COMMISSIONING_SHEET, { projectName: "Showcase" }).counts.value_mismatch).toBe(0);
  });

  it("seeds M-713 with one live commissioning summary block storing only its templates", () => {
    expect(model.elements[COMMISSIONING_SUMMARY_SHEET]).toMatchObject({ kind: "sheet", number: "M-713" });
    const block = model.elements[COMMISSIONING_SUMMARY_BLOCK];
    expect(block).toMatchObject({
      kind: "drawing_item",
      ownerId: COMMISSIONING_SUMMARY_SHEET,
      shape: "field_block",
      block: { calc: { template: "kernel.commissioning_summary" } },
    });
    const summary = commissioningSystemSummary(model.elements, { templates: [SHOWCASE_FAN_CHECKLIST, SHOWCASE_PUMP_CHECKLIST] });
    expect(summary.totals.equipmentCount).toBe(5);
    expect(summary.totals.passed).toBe(3);
    expect(summary.totals.failed).toBe(1);
    expect(summary.totals.outOfTolerance).toBe(1);
    expect(summary.systems.length).toBeGreaterThanOrEqual(2);
    expect(sheetProof(model, COMMISSIONING_SUMMARY_SHEET, { projectName: "Showcase" }).counts.value_mismatch).toBe(0);
  });

  it("updates M-713 live when a new commissioning result is recorded and restores on undo", () => {
    const renderM713 = (m: ModelState) => sceneToSvg(buildSheetSceneFor(m, COMMISSIONING_SUMMARY_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
    const before = renderM713(model);
    const { model: edited, changeset } = commit(model, {
      type: "record_commissioning_result",
      elementId: "ef-1",
      templateId: SHOWCASE_FAN_CHECKLIST.id,
      stepKey: "rotation",
      status: "pass",
      recordedBy: "Test",
      recordedOn: "2026-12-28",
    });
    const after = renderM713(edited);
    expect(after).not.toBe(before);
    const { model: restored } = commit(edited, { type: "undo", revision: changeset.revision }, [changeset]);
    expect(renderM713(restored)).toBe(before);
  });
});
