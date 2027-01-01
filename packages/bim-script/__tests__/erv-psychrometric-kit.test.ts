/**
 * @jest-environment node
 *
 * Tests for `mechanical.ervPsychrometricSizing` and `mechanical.ervPsychrometricBlock`
 * script-kit helpers and the `erv-psychrometric-sizing` worked example.
 */
import { DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { PROTOCOL_FEATURES, serverProtocol } from "@permitzip/bim-sync";
import {
  checkScriptOutput,
  defineScript,
  documents,
  kitExample,
  mechanical,
  runScript,
  sliceModel,
  units,
  type ErvPsychrometricSizingSpec,
  type ScriptContext,
} from "../src";
import ervExample from "../examples/erv-psychrometric-sizing";

installFirstPartyAddOns();

const EMPTY_MODEL: ModelState = {
  modelId: "erv-kit-test",
  revision: 1 as Revision,
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

const FEATURES = [...new Set([...Object.values(PROTOCOL_FEATURES), ...serverProtocol().features])];

const SAMPLE_SPEC: ErvPsychrometricSizingSpec = {
  mark: "ERV-1",
  device_type: "enthalpy_wheel",
  oa_cfm: 3000,
  ea_cfm: 3000,
  supply_cfm: 3000,
  elevation_ft: 0,
  sensible_effectiveness: 0.75,
  latent_effectiveness: 0.7,
  eatr_pct: 2,
  oacf: 1.02,
  climate_zone: "4A",
  operating_hours_per_year: 3500,
  cooling: { oa_db_f: 95, oa_wb_f: 75, ea_db_f: 75, ea_rh_pct: 50 },
  heating: { oa_db_f: 10, oa_rh_pct: 70, ea_db_f: 70, ea_rh_pct: 35 },
  oa_pd_inwg: 0.75,
  ea_pd_inwg: 0.75,
  fan_efficiency: 0.65,
  motor_efficiency: 0.9,
};

describe("mechanical ERV psychrometric sizing script-kit helpers", () => {
  it("runs mechanical.ervPsychrometricSizing read-only and returns exact ASHRAE/AHRI results", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { calc: ["mech.erv_psychrometric_sizing"] },
      parameters: {},
      run(ctx) {
        const res = mechanical.ervPsychrometricSizing(ctx, SAMPLE_SPEC);
        ctx.report("ERV check", {
          calc: res.calc,
          status: res.status,
          coolTons: Number((res.detail.cooling?.total_tons ?? 0).toFixed(2)),
          codeStatus: res.detail.code_check.status,
          frostRisk: res.detail.frost.frost_risk,
        });
      },
    });

    const out = await runScript(script, {
      slice: sliceModel(EMPTY_MODEL, script.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "sha256:erv-sizing-check-test",
    });
    expect(out.kind).toBe("edits");
    const check = checkScriptOutput(EMPTY_MODEL, out, { features: FEATURES, pictures: false });
    expect(check.ok).toBe(true);
    const report = out.report?.find((r) => r.label === "ERV check")?.value as Record<string, unknown>;
    expect(report).toMatchObject({
      calc: "mech.erv_psychrometric_sizing",
      status: "PASS",
      codeStatus: "PASS",
      frostRisk: false,
    });
    expect(Number(report.coolTons)).toBeGreaterThan(7);
  });

  it("places a live mech.erv_psychrometric_sizing calc block via mechanical.ervPsychrometricBlock", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet", "drawing_item"] },
      parameters: {},
      run(ctx) {
        const block = mechanical.ervPsychrometricBlock(SAMPLE_SPEC);
        const sheet = documents.sheet(ctx, { number: "M-507", name: "ERV PSYCHROMETRIC SIZING" });
        documents.placeCalcBlock(ctx, sheet, block.template, { x: units.mm(25), y: units.mm(25) }, {
          options: block.options,
        });
      },
    });

    const out = await runScript(script, {
      slice: sliceModel(EMPTY_MODEL, script.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "sha256:erv-sizing-block-test",
    });
    expect(out.kind).toBe("edits");
    const check = checkScriptOutput(EMPTY_MODEL, out, { features: FEATURES, pictures: false });
    expect(check.ok).toBe(true);
  });

  it("rejects unknown top-level and nested season options upfront", () => {
    const fakeCtx = {
      edit: () => undefined,
      id: () => "x",
      report: () => undefined,
      calc: () => ({ ok: false, reason: "stub" }),
    } as unknown as ScriptContext;
    expect(() =>
      mechanical.ervPsychrometricSizing(fakeCtx, { ...SAMPLE_SPEC, bogusKey: 1 } as unknown as ErvPsychrometricSizingSpec),
    ).toThrow(/bogusKey/);
    expect(() =>
      mechanical.ervPsychrometricBlock({
        ...SAMPLE_SPEC,
        cooling: { ...SAMPLE_SPEC.cooling!, unknownCoolingKey: 1 } as unknown as ErvPsychrometricSizingSpec["cooling"],
      }),
    ).toThrow(/unknownCoolingKey/);
  });

  it("runs the erv-psychrometric-sizing worked example end to end on sheet M-507", async () => {
    expect(kitExample("erv-psychrometric-sizing")?.name).toBe("erv-psychrometric-sizing");
    const out = await runScript(ervExample, {
      slice: sliceModel(EMPTY_MODEL, ervExample.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "sha256:erv-example-test",
    });
    expect(out.kind).toBe("edits");
    const check = checkScriptOutput(EMPTY_MODEL, out, { features: FEATURES, pictures: false });
    expect(check.ok).toBe(true);
    expect(out.report?.some((r) => r.label === "ERV-1 psychrometric sizing")).toBe(true);
  });
});
