/**
 * @jest-environment node
 *
 * #2287 in the kit: `documents.commissioningChecklist` reads a checklist from
 * supplied templates, refusing a slice that doesn't hold every part and type
 * (including a complete but one-area slice), and
 * `documents.commissioningChecklistBlock` hands `documents.placeCalcBlock` a
 * block that stores the template.
 */
import { DEFAULT_SETTINGS, type BimElement, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { defineScript, documents, equipment, kitDeclarations, parts, runScript, schedule, searchReference, sliceModel, units, type AssetRegister, type CommissioningChecklist, type CommissioningSystemSummary, type CommissioningTemplate } from "../src";

const FEATURES = Object.values(PROTOCOL_FEATURES);
type Ctx = Parameters<Parameters<typeof defineScript>[0]["run"]>[0];
const at = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });

function baseModel(): ModelState {
  const level = { id: "L1", version: 1, authoredRev: {}, kind: "level", name: "Level 1", elevationMm: 0 } as unknown as BimElement;
  return { modelId: "commissioning-kit", revision: 1 as Revision, elements: { L1: level }, connections: [], settings: DEFAULT_SETTINGS };
}

const FAN: CommissioningTemplate = {
  id: "k.fan", label: "Fan", applies: { families: ["Kit fan"] },
  steps: [
    { key: "installed", text: "Installed" },
    { key: "rotation", text: "Rotation", when: [{ connector: "electrical" }] },
    { key: "airflow", text: "Airflow at design", target: { param: "airflow", unit: "cfm" } },
  ],
};

function place(ctx: Ctx) {
  const fan = parts.part("Kit fan", { category: "mechanical_equipment", type: "A" });
  fan.box({ length: units.mm(400), width: units.mm(400), height: units.mm(400) });
  fan.param("airflow", { label: "Airflow", value: 500, unit: "cfm" });
  ctx.edit({ type: "save_part_types", types: [{ typeId: "t.fan", definition: fan.build() }] });
  equipment.place(ctx, { level: "L1", type: "t.fan", at: at(0, 0), mark: "F-1" });
}

async function run(body: (ctx: Ctx) => void, reads: Parameters<typeof defineScript>[0]["reads"] = { all: true }, areaOnly = false) {
  const script = defineScript({ kind: "layout", reads, parameters: {}, run: (ctx) => body(ctx) });
  const slice = sliceModel(baseModel(), reads, [], FEATURES);
  return runScript(script, { slice: areaOnly ? { ...slice, areaOnly: true } : slice, values: {}, scriptHash: "sha256:commissioning-kit" });
}

describe("commissioning checklist in the kit (#2287)", () => {
  it("reads the checklist and places a live block storing the template", async () => {
    let cx: CommissioningChecklist | undefined;
    const out = await run((ctx) => {
      place(ctx);
      cx = documents.commissioningChecklist(ctx, { template: FAN });
      const block = documents.commissioningChecklistBlock({ template: FAN });
      const sheet = documents.sheet(ctx, { number: "M-799", name: "TEST" });
      documents.placeCalcBlock(ctx, sheet, block.template, at(10, 10), { options: block.options, id: "blk" });
    });
    expect(cx!.rows.map((r) => [r.mark, r.step.key, r.targetStatus])).toEqual([["F-1", "installed", "none"], ["F-1", "airflow", "read"]]);
    expect(cx!.rows[1]!.target).toMatchObject({ value: 500, unit: "cfm", basis: "type" });
    expect(cx!.skipped.map((s) => s.because)).toEqual(["no electrical connector"]);
    const commands = out.kind === "edits" ? out.batches.flatMap((b) => b.commands as readonly { readonly type: string }[]) : [];
    const edit = commands.find((c) => c.type === "add_field_block");
    expect(edit).toMatchObject({ block: { calc: { template: "kernel.commissioning_checklist" } } });
  });

  it("refuses bad options in words", async () => {
    const fails = (body: (ctx: Ctx) => void) => run(body);
    await expect(fails((ctx) => documents.commissioningChecklist(ctx, {} as never))).rejects.toThrow("give template or templates, not both and not neither");
    await expect(fails((ctx) => documents.commissioningChecklist(ctx, { template: FAN, templates: [FAN] }))).rejects.toThrow("not both");
    await expect(fails((ctx) => documents.commissioningChecklist(ctx, { template: FAN, filter: {} } as never))).rejects.toThrow("filter isn't an option");
    await expect(fails((ctx) => documents.commissioningChecklist(ctx, { template: { ...FAN, applies: {} } }))).rejects.toThrow("applies needs categories or families");
    await expect(fails(() => documents.commissioningChecklistBlock({ template: FAN, templates: [FAN] } as never))).rejects.toThrow("one template per block");
  });

  it("refuses a slice that doesn't hold every part and type, and a one-area slice", async () => {
    await expect(run((ctx) => documents.commissioningChecklist(ctx, { template: FAN }), { kinds: ["part"] })).rejects.toThrow('add "part_type" to reads.kinds');
    await expect(run((ctx) => documents.commissioningChecklist(ctx, { template: FAN }), { all: true }, true)).rejects.toThrow("read one area only");
  });

  it("is in the reference and the declarations", () => {
    expect(searchReference("commissioning checklist").map((r) => r.name)).toEqual(expect.arrayContaining(["documents.commissioningChecklist", "documents.commissioningChecklistBlock"]));
    const d = kitDeclarations();
    for (const name of ["CommissioningTemplate", "CommissioningChecklist", "CommissioningChecklistBlock"]) expect(d).toContain(`interface ${name}`);
  });
});

describe("commissioning results, system summary and asset register handover in the kit (#2287 Later Steps 1-3)", () => {
  it("records results, reads system summary, places live summary block and surfaces status in assetRegister", async () => {
    let cx: CommissioningChecklist | undefined;
    let summary: CommissioningSystemSummary | undefined;
    let reg: AssetRegister | undefined;
    let scheduleCx: string | undefined;
    const out = await run((ctx) => {
      place(ctx);
      const res = documents.recordCommissioningResult(ctx, {
        element: "F-1", templateId: FAN.id, stepKey: "airflow", status: "pass",
        measured: 490, unit: "cfm", tolerance: { percent: 10 },
        recordedBy: "TAB Tech", recordedOn: "2026-12-28",
      });
      expect(res.elementId).toBeTruthy();
      cx = documents.commissioningChecklist(ctx, { template: FAN });
      summary = documents.commissioningSummary(ctx, { template: FAN });
      reg = schedule.assetRegister(ctx, { commissioningTemplates: [FAN] });
      const view = documents.assetRegisterSchedule(ctx, { id: "v-reg" });
      scheduleCx = documents.scheduleRows(ctx, view).rows[0]?.display.commissioning;
      const sumBlock = documents.commissioningSummaryBlock({ templates: [FAN] });
      const sheet = documents.sheet(ctx, { number: "M-798", name: "SUMMARY" });
      documents.placeCalcBlock(ctx, sheet, sumBlock.template, at(10, 10), { options: sumBlock.options, id: "blk-sum" });
    });
    const airRow = cx!.rows.find((r) => r.step.key === "airflow")!;
    expect(airRow.result).toMatchObject({ status: "pass", measured: 490, unit: "cfm", deviation: -10, withinTolerance: true, passConflictsWithTolerance: false });
    expect(summary!.systems).toHaveLength(1);
    expect(summary!.systems[0]).toMatchObject({ systemName: "Unassigned", equipmentCount: 1, totalSteps: 2, passed: 1, failed: 0, notTested: 1, completionPercent: 50 });
    expect(reg!.rows[0]).toMatchObject({ mark: "F-1", commissioningStatus: "in_progress", commissioning: { status: "in_progress", passed: 1, failed: 0, notTested: 1, total: 2, lastRecordedOn: "2026-12-28" } });
    expect(scheduleCx).toBe("Passed (1/1)");
    const commands = out.kind === "edits" ? out.batches.flatMap((b) => b.commands as readonly { readonly type: string }[]) : [];
    expect(commands.some((c) => c.type === "record_commissioning_result")).toBe(true);
    expect(commands.some((c) => c.type === "add_field_block" && JSON.stringify(c).includes("kernel.commissioning_summary"))).toBe(true);
  });

  it("refuses missing system kinds or one-area slices for commissioningSummary and invalid inputs for recordCommissioningResult", async () => {
    await expect(run((ctx) => documents.commissioningSummary(ctx, { template: FAN }), { kinds: ["part", "part_type"] })).rejects.toThrow('add "run_segment"');
    await expect(run((ctx) => documents.commissioningSummary(ctx, { template: FAN }), { all: true }, true)).rejects.toThrow("read one area only");
    await expect(run((ctx) => {
      place(ctx);
      documents.recordCommissioningResult(ctx, { element: "F-1", templateId: FAN.id, stepKey: "airflow", status: "pass", unit: "cfm" });
    })).rejects.toThrow("unit goes with measured");
    await expect(run((ctx) => {
      place(ctx);
      documents.recordCommissioningResult(ctx, { element: "MISSING-99", templateId: FAN.id, stepKey: "airflow", status: "pass" });
    })).rejects.toThrow('no placed part matches "MISSING-99"');
  });

  it("is discoverable in reference search and kit declarations", () => {
    expect(searchReference("record commissioning result measured tolerance").map((r) => r.name)).toContain("documents.recordCommissioningResult");
    expect(searchReference("commissioning summary by system unassigned").map((r) => r.name)).toContain("documents.commissioningSummary");
    expect(searchReference("commissioning summary block sheet").map((r) => r.name)).toContain("documents.commissioningSummaryBlock");
    const d = kitDeclarations();
    for (const name of ["CommissioningResultInput", "CommissioningRowResult", "CommissioningSystemSummary", "CommissioningSummaryBlockSpec", "AssetCommissioningSummary"]) {
      expect(d).toContain(`interface ${name}`);
    }
  });
});
