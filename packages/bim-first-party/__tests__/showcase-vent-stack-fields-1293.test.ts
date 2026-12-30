/**
 * @jest-environment node
 *
 * Showcase #1293: P-111 Vent Stacks & Header schedule (VPC 904.5) and Showcase VTR-1
 * both read `stack.vented_dfu` and the `vents_stacks` relationship live from the model,
 * and P-111 passes Print Proof with zero overlaps or overhangs.
 */
import { evaluateScheduleV2, formatFieldTemplate, sheetProof, type ModelState, type ScheduleDefinitionV2 } from "@permitzip/bim-kernel";
import { openScheduleWithFallback } from "@permitzip/bim-kernel/schedules";
import { resolveStackField, ventServedStacksOf, ventedDfuOf } from "@permitzip/bim-pack-plumbing";
import { createShowcaseDemoModel } from "../src/seed";
import { VENT_HEADER_SHEET, VENT_HEADER_VENT_SCHEDULE } from "../src/seed/showcase-vent-header";

describe("Showcase #1293: stack.vented_dfu and vents_stacks on P-111 and VTR-1", () => {
  let m: ModelState;
  beforeAll(() => {
    m = createShowcaseDemoModel();
  });

  it("resolves P-111 stack vents (8 DFU) and 904.5 vent header (24 DFU across stacks 1, 2, 3)", () => {
    expect(ventedDfuOf(m.elements, "p109-a-sv-s1")).toBe(8);
    expect(ventedDfuOf(m.elements, "p109-c-sv-s1")).toBe(8);
    expect(ventedDfuOf(m.elements, "p109-b-sv-s1")).toBe(24);
    expect(ventServedStacksOf(m.elements, "p109-b-sv-s1")).toHaveLength(3);
    expect(formatFieldTemplate(m.elements, "p109-b-sv-s1", "{stack.vented_dfu} DFU · STACKS {vents_stacks.stack.number}").text).toBe(
      "24 DFU · STACKS 1, 2, 3",
    );
  });

  it("resolves Showcase main VTR-1 and vent stack vented DFU and served stacks", () => {
    expect(resolveStackField(m.elements, "vtr-1", "stack.vented_dfu")?.value).toBe(6);
    expect(ventServedStacksOf(m.elements, "vtr-1")).toHaveLength(2);
    expect(resolveStackField(m.elements, "vent-stack-s2", "stack.vented_dfu")?.value).toBe(6);
    expect(resolveStackField(m.elements, "vent-stack-s1", "stack.vented_dfu")?.value).toBe(6);
  });

  it("evaluates the P-111 Vent Stacks & Header schedule and prints cleanly with zero overlap/overhang", () => {
    const view = m.elements[VENT_HEADER_VENT_SCHEDULE];
    if (view?.kind !== "view" || !view.props?.scheduleV2) throw new Error("missing P-111 vent stack schedule");
    const def: ScheduleDefinitionV2 = view.props.scheduleV2;
    const set = openScheduleWithFallback(m, def, { viewId: VENT_HEADER_VENT_SCHEDULE, revision: m.revision }).rows();
    const printed = evaluateScheduleV2(set, def, m.settings.unitSystem);
    expect(printed.rows).toEqual([
      ['2½" PVC', "1, 2, 3", "3 ea", "24.0 DFU"],
      ['2" PVC', "1", "1 ea", "8.0 DFU"],
      ['2" PVC', "3", "1 ea", "8.0 DFU"],
    ]);
    const proof = sheetProof(m, VENT_HEADER_SHEET, { projectName: "MutinyBIM Showcase" });
    expect(proof.findings.filter((f) => f.kind === "viewport_overlap" || f.kind === "viewport_overhang")).toEqual([]);
    expect(proof.findings.filter((f) => f.kind === "value_mismatch" && f.ids.includes(VENT_HEADER_VENT_SCHEDULE))).toEqual([]);
  });
});
