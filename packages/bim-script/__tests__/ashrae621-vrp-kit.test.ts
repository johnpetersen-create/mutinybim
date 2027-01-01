// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Script-kit tests for `mechanical.ashrae621Vrp` and `mechanical.ashrae621VrpBlock`:
 * - End-to-end execution through `runScript` + `checkScriptOutput`
 * - Exact parity between `mechanical.ashrae621Vrp` and the live `mech.ashrae621_vrp`
 *   calc sheet block placed via `documents.placeCalcBlock`
 * - Upfront `assertKnownOptions` refusal for typos on spec, zones, customRates, and block spec
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type DrawingItem, type ModelState } from "@permitzip/bim-kernel";
import { calcSheetTemplate, evaluateCalcSheet, renderCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import { serverProtocol } from "@permitzip/bim-sync";
import {
  checkScriptOutput,
  defineScript,
  documents,
  mechanical,
  runScript,
  sliceModel,
  units,
  type Ashrae621VrpSpec,
} from "../src";

installFirstPartyAddOns();

const EMPTY_MODEL: ModelState = {
  modelId: "ashrae621-kit-test",
  revision: 1 as ModelState["revision"],
  elements: {
    L1: { id: "L1", version: 1, authoredRev: {}, kind: "level", name: "Level 1", elevationMm: 0 } as never,
  },
  connections: [],
  settings: DEFAULT_SETTINGS,
};

const MULTI_ZONE_SPEC: Ashrae621VrpSpec = {
  systemType: "multi_zone_recirculating",
  systemLabel: "AHU-1 (Office VAV)",
  evMethod: "appendix_a",
  systemPopulation: 34,
  designOaIntakeCfm: 650,
  zones: [
    { zoneId: "z1", name: "Open Office", occupancyCategory: "office_space", areaFt2: 4000, occupants: 20, airDistribution: "ceiling_cool_supply", primaryAirflowVpzCfm: 3200 },
    { zoneId: "z2", name: "Conference Room", occupancyCategory: "conference_meeting", areaFt2: 500, occupants: 20, airDistribution: "ceiling_cool_supply", primaryAirflowVpzCfm: 400 },
    { zoneId: "z3", name: "Corridor", occupancyCategory: "corridor", areaFt2: 1000, occupants: 0, airDistribution: "ceiling_cool_supply", primaryAirflowVpzCfm: 400 },
  ],
};

describe("mechanical.ashrae621Vrp and mechanical.ashrae621VrpBlock", () => {
  it("runs inside a script, passes checkScriptOutput, and agrees identically with the live sheet block", async () => {
    let calcVot: number | null = null;
    let calcEv: number | null = null;
    let calcStatus: string | null = null;

    const script = defineScript({
      kind: "layout",
      reads: { levels: true, kinds: ["sheet"], calc: ["mech.ashrae621_vrp"] },
      parameters: {},
      run(ctx) {
        const res = mechanical.ashrae621Vrp(ctx, MULTI_ZONE_SPEC);
        if (!res.ok) throw new Error(res.reason);
        calcVot = res.run.values.find((v) => v.key === "vot_cfm")?.value as number;
        calcEv = res.run.values.find((v) => v.key === "ev")?.value as number;
        calcStatus = res.run.values.find((v) => v.key === "status")?.value as string;

        const sheet = documents.sheet(ctx, { number: "M-601", name: "VENTILATION VRP" });
        const blk = mechanical.ashrae621VrpBlock({ ...MULTI_ZONE_SPEC, mark: "AHU-1" });
        documents.placeCalcBlock(ctx, sheet, blk.template, { x: units.mm(25), y: units.mm(25) }, {
          title: "ASHRAE 62.1-2022 VRP",
          options: blk.options,
        });
        ctx.report("VRP", { vot: calcVot, ev: calcEv, status: calcStatus });
      },
    });

    const features = serverProtocol().features;
    const output = await runScript(script, {
      slice: sliceModel(EMPTY_MODEL, script.manifest.reads, [], features),
      values: {},
      scriptHash: "test-ashrae621-vrp",
    });
    expect(output.kind).toBe("edits");
    if (output.kind !== "edits") return;

    const checked = checkScriptOutput(EMPTY_MODEL, output, { features });
    expect(checked.ok).toBe(true);
    expect(calcVot).toBe(625);
    expect(calcEv).toBe(0.8);
    expect(calcStatus).toBe("PASS");

    // Apply commands to produce the sheet & calc block and verify sheet == script.
    let model = EMPTY_MODEL;
    withUpgradePolicy(() => true, () => {
      for (const batch of output.batches) {
        const applied = executeCommand(model, batch);
        if (!applied.ok) throw new Error(applied.error.message);
        model = applied.model;
      }
    });
    const calcItem = Object.values(model.elements).find(
      (e): e is DrawingItem => e.kind === "drawing_item" && e.block?.calc?.template === "mech.ashrae621_vrp",
    );
    expect(calcItem).toBeDefined();
    const tpl = calcSheetTemplate("mech.ashrae621_vrp");
    expect(tpl).not.toBeNull();
    const spec = tpl!.build(model, { options: calcItem!.block!.calc!.options });
    if ("refused" in spec) throw new Error(spec.refused);
    const ev = evaluateCalcSheet(model, spec, { tables: { table: () => null }, limits: {} });
    if ("refused" in ev) throw new Error(ev.refused);
    expect(ev.missing).toEqual([]);
    expect(ev.values.vot_cfm).toBe(calcVot);
    expect(ev.values.ev).toBe(calcEv);
    const rendered = renderCalcSheet(spec, ev);
    expect(rendered.text).toContain("PASS");
    expect(rendered.text).toContain("z2*");
  });

  it("refuses misspelled options upfront on spec, zones, customRates, and block spec", () => {
    const fakeCtx = { calc: jest.fn(), edit: jest.fn(), id: () => "x", report: jest.fn() } as never;
    expect(() =>
      mechanical.ashrae621Vrp(fakeCtx, { ...MULTI_ZONE_SPEC, systemTyp: "single_zone" } as never),
    ).toThrow(/"systemTyp".*"systemType"/);
    expect(() =>
      mechanical.ashrae621Vrp(fakeCtx, {
        ...MULTI_ZONE_SPEC,
        zones: [{ ...MULTI_ZONE_SPEC.zones[0]!, areaFt: 2000 } as never],
      }),
    ).toThrow(/"areaFt".*"areaFt2"/);
    expect(() =>
      mechanical.ashrae621Vrp(fakeCtx, {
        systemType: "single_zone",
        zones: [
          {
            zoneId: "z1",
            name: "Custom",
            areaFt2: 1000,
            occupants: 5,
            customRates: { rpCfmPerPerson: 5, raCfmPerSqft: 0.06, sourc: "BOD" } as never,
          },
        ],
      }),
    ).toThrow(/"sourc".*"source"/);
    expect(() =>
      mechanical.ashrae621VrpBlock({ ...MULTI_ZONE_SPEC, mrk: "AHU-1" } as never),
    ).toThrow(/"mrk".*"mark"/);
  });
});
