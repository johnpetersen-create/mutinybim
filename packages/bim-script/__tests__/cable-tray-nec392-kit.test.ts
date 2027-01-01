/**
 * @jest-environment node
 *
 * Script-kit contract tests for `electrical.cableTrayNec392` and
 * `electrical.cableTrayNec392Block` (NFPA 70 / NEC 2023 Article 392 & NEMA VE 1).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, DEFAULT_SETTINGS, executeCommand, renderCalcBlock, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES, serverProtocol } from "@permitzip/bim-sync";
import { defineScript, documents, electrical, runScript, searchReference, sliceModel, units, type CableTrayNec392Spec, type ScriptContext } from "../src";
import cableTrayExample from "../examples/cable-tray-fill-nec392";

installFirstPartyAddOns();

const FEATURES = [...new Set([...Object.values(PROTOCOL_FEATURES), ...serverProtocol().features])];

function freshModel(): ModelState {
  return {
    modelId: "cable-tray-kit-test",
    revision: asRevision(0),
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

const SAMPLE_INPUT: CableTrayNec392Spec = {
  mark: "CT-1",
  tray_type: "ladder",
  tray_width_in: 18,
  tray_depth_in: 4,
  future_spare_pct: 20,
  support_span_ft: 12,
  cables: [
    {
      label: "3/C 250 kcmil Cu Type TC-ER",
      cable_category: "multiconductor_4_0_and_larger",
      count: 4,
      outer_diameter_in: 1.65,
      weight_lb_per_ft: 2.95,
      voltage_class: "power_600v",
    },
    {
      label: "4/C #10 AWG Cu Type TC",
      cable_category: "multiconductor_smaller_than_4_0",
      count: 24,
      outer_diameter_in: 0.56,
      weight_lb_per_ft: 0.25,
      voltage_class: "power_600v",
    },
  ],
};

describe("electrical.cableTrayNec392 & electrical.cableTrayNec392Block kit helpers", () => {
  it("keeps kit-cable-tray-nec392.ts pack-decoupled with zero @permitzip/bim-pack-electrical imports", () => {
    const src = readFileSync(join(__dirname, "../src/kit-cable-tray-nec392.ts"), "utf8");
    expect(src).not.toMatch(/from\s+["']@permitzip\/bim-pack-electrical/);
  });

  it("runs electrical.cableTrayNec392 and places + renders a live calc sheet block on an empty model", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["sheet"], calc: ["electrical.cable_tray_nec392"] },
      parameters: {},
      run(ctx) {
        const res = electrical.cableTrayNec392(ctx, SAMPLE_INPUT);
        const sheet = documents.sheet(ctx, { number: "E-710", name: "CABLE TRAY CALCULATIONS", discipline: "electrical" });
        const placed = electrical.cableTrayNec392Block(ctx, {
          sheet,
          at: { x: units.mm(25), y: units.mm(25) },
          mark: "CT-1",
          inputs: SAMPLE_INPUT,
        });
        ctx.report("tray", {
          status: res.status,
          fillPct: res.fillUtilizationPct,
          sparePct: res.spareCapacityPct,
          nema: res.requiredNemaLoadClass,
          amp: res.ampacityAdjustmentFactor,
          itemId: placed.itemId,
          template: placed.template,
          blockRunKey: placed.result.runKey,
          calcRunKey: res.runKey,
        });
      },
    });

    const base = freshModel();
    const out = await runScript(script, {
      slice: sliceModel(base, script.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "sha256:cable-tray-kit-test",
    });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") throw new Error("expected edits");

    const rep = (out.report?.[0]?.value ?? {}) as Record<string, unknown>;
    expect(rep).toMatchObject({
      status: "PASS",
      nema: "12A",
      amp: 1,
      template: "electrical.cable_tray_nec392",
    });
    expect(Number(rep.fillPct)).toBeCloseTo(65.86, 1);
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
    expect(rendered.text).toContain("Section: Cable Schedule");
    expect(rendered.text).toContain("Section: NEC 392 & NEMA VE 1 Compliance Summary");
    expect(rendered.text).toContain("Overall Tray Status | 18 in x 4 in Ladder Tray | CT-1 | PASS");
  });

  it("refuses misspelled options upfront before calling ctx.calc or ctx.edit", () => {
    const calc = jest.fn();
    const edit = jest.fn();
    const stubCtx = { calc, edit } as unknown as ScriptContext;

    expect(() =>
      electrical.cableTrayNec392(stubCtx, {
        ...SAMPLE_INPUT,
        bogusKey: 123,
      } as unknown as CableTrayNec392Spec),
    ).toThrow(/bogusKey/);

    expect(() =>
      electrical.cableTrayNec392(stubCtx, {
        ...SAMPLE_INPUT,
        cables: [
          {
            ...SAMPLE_INPUT.cables[0]!,
            unknownCableOpt: true,
          } as unknown as CableTrayNec392Spec["cables"][number],
        ],
      }),
    ).toThrow(/unknownCableOpt/);

    expect(() =>
      electrical.cableTrayNec392Block(stubCtx, {
        sheet: "E-710",
        at: { x: units.mm(25), y: units.mm(25) },
        inputs: SAMPLE_INPUT,
        badBlockOpt: true,
      } as unknown as Parameters<typeof electrical.cableTrayNec392Block>[1]),
    ).toThrow(/badBlockOpt/);

    expect(calc).not.toHaveBeenCalled();
    expect(edit).not.toHaveBeenCalled();
  });

  it("runs the cable-tray-fill-nec392 example with two side-by-side live blocks and zero overlaps or out-of-bounds items on E-710", async () => {
    const base = freshModel();
    const out = await runScript(cableTrayExample, {
      slice: sliceModel(base, cableTrayExample.manifest.reads, [], FEATURES),
      values: { sheet: "E-710" },
      scriptHash: "sha256:cable-tray-example-test",
    });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") throw new Error("expected edits");

    let applied = base;
    for (const batch of out.batches) {
      const res = withUpgradePolicy(() => true, () => executeCommand(applied, batch));
      if (!res.ok) throw new Error(res.error.message);
      applied = { ...res.model, revision: asRevision(applied.revision + 1) };
    }

    const inspectScript = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet", "drawing_item", "viewport"] },
      parameters: {},
      run(ctx) {
        const layout = documents.inspectSheetLayout(ctx, "E-710");
        ctx.report("layout", {
          itemCount: layout.items.length,
          overlaps: layout.overlaps.length,
          outOfBounds: layout.outOfBounds.length,
          ids: layout.items.map((i) => i.id),
        });
      },
    });
    const inspected = await runScript(inspectScript, {
      slice: sliceModel(applied, inspectScript.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "sha256:cable-tray-inspect-test",
    });
    expect(inspected.kind).toBe("edits");
    const layout = inspected.report?.find((r) => r.label === "layout")?.value as {
      itemCount: number;
      overlaps: number;
      outOfBounds: number;
      ids: readonly string[];
    };
    expect(layout.itemCount).toBe(2);
    expect(layout.overlaps).toBe(0);
    expect(layout.outOfBounds).toBe(0);
  });

  it("discovers electrical.cableTrayNec392 at rank #1 for NEC 392 cable tray queries without perturbing PDF underlay discovery", () => {
    const hits = searchReference("NEC 392 cable tray fill NEMA VE 1", 5).map((h) => h.name);
    expect(hits[0]).toBe("electrical.cableTrayNec392");
    expect(searchReference("cable tray calc block NEC 392", 5).map((h) => h.name)).toContain("electrical.cableTrayNec392Block");
    expect(searchReference("which PDF pages are linked", 3).map((h) => h.name)).toContain("documents.underlays");
  });
});
