/**
 * @jest-environment node
 *
 * Script-kit exposure for ACI 318-19 RC beam checks (`structural.rcBeamCheck`,
 * `structural.rcBeamBlock`), upfront `assertKnownOptions` refusal, and live
 * calc sheet block placement via `documents.placeCalcBlock`.
 */
import { DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { PROTOCOL_FEATURES, serverProtocol } from "@permitzip/bim-sync";
import {
  checkScriptOutput,
  defineScript,
  documents,
  runScript,
  sliceModel,
  structural,
  units,
  type RcBeamCheckSpec,
  type ScriptContext,
} from "../src";

installFirstPartyAddOns();

const EMPTY_MODEL: ModelState = {
  modelId: "rc-beam-kit-test",
  revision: 1 as Revision,
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

const FEATURES = [...new Set([...Object.values(PROTOCOL_FEATURES), ...serverProtocol().features])];

const RECT_SPEC: RcBeamCheckSpec = {
  mark: "B-101",
  bw_in: 14,
  h_in: 24,
  d_in: 21.5,
  fc_psi: { value: 4000, source: "Synthetic structural notes" },
  fy_psi: { value: 60000, source: "ASTM A615 Grade 60" },
  tension_bars: { count: 4, bar_size: "#8" },
  stirrups: { legs: 2, bar_size: "#3", spacing_in: 8 },
  mu_kip_ft: 240,
  vu_kip: 45,
};

describe("structural.rcBeamCheck and structural.rcBeamBlock", () => {
  it("runs structural.rcBeamCheck read-only on an empty model and returns exact ACI 318-19 results", async () => {
    const script = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        const rect = structural.rcBeamCheck(ctx, RECT_SPEC);
        const tbeam = structural.rcBeamCheck(ctx, {
          mark: "TB-201",
          bw_in: 12,
          h_in: 26,
          d_in: 22,
          b_eff_in: 48,
          hf_in: 4,
          fc_psi: { value: 4000, source: "Synthetic structural notes" },
          fy_psi: { value: 60000, source: "ASTM A615 Grade 60" },
          tension_bars: { count: 8, bar_size: "#11" },
          stirrups: { legs: 2, bar_size: "#4", spacing_in: 5 },
          mu_kip_ft: 900,
          vu_kip: 85,
        });
        ctx.report("RC beams", {
          rectStatus: rect.status,
          rectPhiMn: Math.round(rect.detail.phiMnKipFt * 100) / 100,
          rectPhiVn: Math.round(rect.detail.phiVnKip * 100) / 100,
          tbeamBehavior: tbeam.detail.sectionBehavior,
          tbeamStatus: tbeam.status,
        });
      },
    });

    const out = await runScript(script, {
      slice: sliceModel(EMPTY_MODEL, script.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "sha256:rc-beam-check-test",
    });
    expect(out.kind).toBe("edits");
    const check = checkScriptOutput(EMPTY_MODEL, out, { features: FEATURES, pictures: false });
    expect(check.ok).toBe(true);
    const report = out.report?.find((r) => r.label === "RC beams")?.value as Record<string, unknown>;
    expect(report).toEqual({
      rectStatus: "PASS",
      rectPhiMn: 277.41,
      rectPhiVn: 55.16,
      tbeamBehavior: "t_beam",
      tbeamStatus: "PASS",
    });
  });

  it("returns INCOMPLETE, not PASS, when minimum stirrups are missing", async () => {
    const script = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        const { stirrups: _none, ...bare } = RECT_SPEC;
        const r = structural.rcBeamCheck(ctx, { ...bare, mu_kip_ft: 100, vu_kip: 18 });
        ctx.report("No stirrups", { status: r.status, stirrups: r.detail.minShearSteelStatus, failed: r.detail.failedChecks.length });
      },
    });
    const out = await runScript(script, {
      slice: sliceModel(EMPTY_MODEL, script.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "sha256:rc-beam-no-stirrups-test",
    });
    expect(out.report?.find((r) => r.label === "No stirrups")?.value).toEqual({ status: "INCOMPLETE", stirrups: "NOT_PROVEN", failed: 0 });
  });

  it("places a live struct.rc_beam calc block via structural.rcBeamBlock + documents.placeCalcBlock", async () => {
    const script = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        const block = structural.rcBeamBlock(RECT_SPEC);
        const sheet = documents.sheet(ctx, { number: "S-710", name: "RC BEAM CALCULATION" });
        documents.placeCalcBlock(ctx, sheet, block.template, { x: units.mm(30), y: units.mm(30) }, {
          title: "RC BEAM B-101 (ACI 318-19)",
          options: block.options,
        });
      },
    });

    const out = await runScript(script, {
      slice: sliceModel(EMPTY_MODEL, script.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "sha256:rc-beam-block-test",
    });
    expect(out.kind).toBe("edits");
    const check = checkScriptOutput(EMPTY_MODEL, out, { features: FEATURES, pictures: false });
    expect(check.ok).toBe(true);
  });

  it("refuses misspelled top-level and nested options upfront before calling ctx.calc", () => {
    const calc = jest.fn();
    const fakeCtx = { calc, edit: () => undefined, id: () => "x", report: () => undefined } as unknown as ScriptContext;

    expect(() => structural.rcBeamCheck(fakeCtx, { ...RECT_SPEC, bwIn: 14 } as unknown as RcBeamCheckSpec)).toThrow(/bwIn/);
    expect(() => structural.rcBeamCheck(fakeCtx, { ...RECT_SPEC, fc_psi: { value: 4000, src: "x" } as never })).toThrow(/src/);
    expect(() => structural.rcBeamCheck(fakeCtx, { ...RECT_SPEC, tension_bars: { count: 4, bar_size: "#8", extra: 1 } as never })).toThrow(/extra/);
    expect(() =>
      structural.rcBeamCheck(fakeCtx, {
        ...RECT_SPEC,
        stirrups: { legs: 2, bar_size: "#3", spacing_in: 8, fyt_psi: { value: 60000, typo: "x" } } as never,
      }),
    ).toThrow(/typo/);
    expect(calc).not.toHaveBeenCalled();

    expect(() => structural.rcBeamBlock({ ...RECT_SPEC, vuKip: 45 } as unknown as RcBeamCheckSpec)).toThrow(/vuKip/);
    expect(() => structural.rcBeamBlock({ ...RECT_SPEC, d_in: 25 })).toThrow(/d_in/);
  });
});
