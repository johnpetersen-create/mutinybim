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
import { defineScript, documents, equipment, kitDeclarations, parts, runScript, searchReference, sliceModel, units, type CommissioningChecklist, type CommissioningTemplate } from "../src";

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
