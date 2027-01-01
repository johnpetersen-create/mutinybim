/**
 * @jest-environment node
 *
 * Script-kit contract tests for `electrical.nacVoltageDrop` and
 * `electrical.nacVoltageDropBlock` (NFPA 72-2022 fire alarm NAC voltage drop
 * & secondary battery sizing).
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  asRevision,
  DEFAULT_SETTINGS,
  executeCommand,
  renderCalcBlock,
  withUpgradePolicy,
  type ModelState,
} from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES, serverProtocol } from "@permitzip/bim-sync";
import {
  defineScript,
  documents,
  electrical,
  runScript,
  searchReference,
  sliceModel,
  units,
  type NacVoltageDropSpec,
  type ScriptContext,
} from "../src";
import nacExampleScript from "../examples/fire-alarm-nac-voltage-drop";

installFirstPartyAddOns();

const OFFICE_NAC_INPUT: NacVoltageDropSpec = {
  mark: "NAC-1",
  circuit_class: "class_b",
  wire_awg: "14",
  segments: [
    { label: "FACP to Zone 1", distance_from_prev_ft: 100, appliance_count: 3, current_per_appliance_a: 0.15 },
    { label: "Zone 1 to Zone 2", distance_from_prev_ft: 90, appliance_count: 3, current_per_appliance_a: 0.15 },
    { label: "Zone 2 to Zone 3", distance_from_prev_ft: 80, appliance_count: 3, current_per_appliance_a: 0.15 },
    { label: "Zone 3 to Zone 4 (EOL)", distance_from_prev_ft: 80, appliance_count: 3, current_per_appliance_a: 0.15 },
  ],
  standby_current_a: 0.2,
  standby_hours: 24,
  alarm_minutes: 5,
  battery_safety_factor: 1.2,
};

function freshModel(): ModelState {
  return {
    modelId: "nac-voltage-drop-kit-test",
    revision: asRevision(0),
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

function allFeatures(): readonly string[] {
  return [...new Set([...Object.values(PROTOCOL_FEATURES), ...serverProtocol().features])];
}

describe("electrical.nacVoltageDrop & electrical.nacVoltageDropBlock script kit", () => {
  it("runs electrical.nacVoltageDrop and places + renders a live calc sheet block on an empty model", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["sheet"], calc: ["electrical.nac_voltage_drop"] },
      parameters: {},
      run(ctx) {
        const res = electrical.nacVoltageDrop(ctx, OFFICE_NAC_INPUT);
        const sheet = documents.sheet(ctx, { number: "E-710", name: "FIRE ALARM NAC CALCULATIONS", discipline: "electrical" });
        const placed = electrical.nacVoltageDropBlock(ctx, {
          sheet,
          at: { x: units.mm(25), y: units.mm(25) },
          mark: "NAC-1",
          inputs: OFFICE_NAC_INPUT,
        });
        ctx.report("nac_vd", {
          status: res.status,
          vdV: res.worstCaseVdV,
          eolV: res.eolVoltageV,
          recommendedAwg: res.recommendedWireAwg,
          requiredAh: res.battery.requiredBatteryAh,
          itemId: placed.itemId,
          template: placed.template,
          blockRunKey: placed.result.runKey,
          calcRunKey: res.runKey,
        });
      },
    });

    const base = freshModel();
    const out = await runScript(script, {
      slice: sliceModel(base, script.manifest.reads, [], allFeatures()),
      values: {},
      scriptHash: "sha256:nac-voltage-drop-kit-test",
    });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") throw new Error("expected edits");

    const rep = (out.report?.[0]?.value ?? {}) as Record<string, unknown>;
    expect(rep.status).toBe("PASS");
    expect(rep.vdV).toBeCloseTo(2.514, 2);
    expect(rep.eolV).toBeCloseTo(17.886, 2);
    expect(rep.recommendedAwg).toBe("16");
    expect(rep.requiredAh).toBeCloseTo(5.94, 2);
    expect(rep.template).toBe("electrical.nac_voltage_drop");
    expect(rep.blockRunKey).toBe(rep.calcRunKey);

    let model = base;
    for (const batch of out.batches) {
      const applied = withUpgradePolicy(() => true, () => executeCommand(model, batch));
      if (!applied.ok) throw new Error(applied.error.message);
      model = { ...applied.model, revision: asRevision(model.revision + 1) };
    }

    const item = model.elements[rep.itemId as string];
    expect(item?.kind).toBe("drawing_item");
    if (!item || item.kind !== "drawing_item" || !item.block?.calc) {
      throw new Error("Expected placed calc field_block");
    }
    const rendered = renderCalcBlock(model, item.block.calc, item.block.subjectId);
    expect(rendered.unresolved).toEqual([]);
    expect(rendered.text).toContain("Section: Segment Voltage Drop Schedule");
    expect(rendered.text).toContain("Section: Compliance and Secondary Battery Summary");
    expect(rendered.text).toContain("Overall NAC Status | PASS");
  });

  it("runs the fire-alarm-nac-voltage-drop example cleanly with two side-by-side blocks and zero layout overlaps", async () => {
    const base = freshModel();
    const out = await runScript(nacExampleScript, {
      slice: sliceModel(base, nacExampleScript.manifest.reads, [], allFeatures()),
      values: { sheet: "E-710" },
      scriptHash: "sha256:nac-example-test",
    });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") throw new Error("expected edits");

    let model = base;
    for (const batch of out.batches) {
      const applied = withUpgradePolicy(() => true, () => executeCommand(model, batch));
      if (!applied.ok) throw new Error(applied.error.message);
      model = { ...applied.model, revision: asRevision(model.revision + 1) };
    }

    const inspectScript = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet", "viewport", "drawing_item"] },
      parameters: {},
      run(ctx) {
        const layout = documents.inspectSheetLayout(ctx, "E-710");
        ctx.report("layout", {
          itemCount: layout.items.length,
          overlaps: layout.overlaps.length,
          outOfBounds: layout.outOfBounds.length,
          boxes: layout.items.map((i) => ({ id: i.id, box: i.box })),
        });
      },
    });
    const inspected = await runScript(inspectScript, {
      slice: sliceModel(model, inspectScript.manifest.reads, [], allFeatures()),
      values: {},
      scriptHash: "sha256:nac-layout-inspect",
    });
    expect(inspected.kind).toBe("edits");
    if (inspected.kind !== "edits") throw new Error("expected edits");
    const layoutReport = (inspected.report?.[0]?.value ?? {}) as Record<string, unknown>;
    expect(layoutReport.itemCount).toBe(2);
    expect(layoutReport.overlaps).toBe(0);
    expect(layoutReport.outOfBounds).toBe(0);
  });

  it("refuses misspelled options upfront before calling ctx.calc or ctx.edit", () => {
    const calc = jest.fn();
    const edit = jest.fn();
    const fakeCtx = { calc, edit, id: () => "x", report: () => undefined } as unknown as ScriptContext;

    expect(() =>
      electrical.nacVoltageDrop(fakeCtx, { ...OFFICE_NAC_INPUT, wireAwg: "14" } as unknown as NacVoltageDropSpec),
    ).toThrow(/wireAwg/);

    expect(() =>
      electrical.nacVoltageDrop(fakeCtx, {
        ...OFFICE_NAC_INPUT,
        segments: [{ label: "Z1", distance_from_prev_ft: 100, currentPerAppliance: 0.15 } as never],
      }),
    ).toThrow(/currentPerAppliance/);

    expect(() =>
      electrical.nacVoltageDropBlock(fakeCtx, {
        sheet: "E-710",
        at: { x: units.mm(25), y: units.mm(25) },
        inputs: OFFICE_NAC_INPUT,
        unknownOpt: true,
      } as never),
    ).toThrow(/unknownOpt/);

    expect(calc).not.toHaveBeenCalled();
    expect(edit).not.toHaveBeenCalled();
  });

  it("is discoverable via searchReference without perturbing PDF underlay discovery", () => {
    const directHits = searchReference("electrical.nacVoltageDrop", 5).map((h) => h.name);
    expect(directHits).toContain("electrical.nacVoltageDrop");

    const naturalHits = searchReference("NFPA 72 fire alarm NAC voltage drop", 5).map((h) => h.name);
    expect(naturalHits[0]).toBe("electrical.nacVoltageDrop");

    const blockHits = searchReference("fire alarm NAC calc block", 5).map((h) => h.name);
    expect(blockHits).toContain("electrical.nacVoltageDropBlock");

    const pdfHits = searchReference("which PDF pages are linked", 3).map((h) => h.name);
    expect(pdfHits).toContain("documents.underlays");
  });
});
