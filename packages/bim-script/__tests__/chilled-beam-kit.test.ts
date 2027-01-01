/**
 * @jest-environment node
 *
 * Script-kit exposure for ASHRAE / REHVA active & passive chilled beam sizing
 * (`mechanical.chilledBeamSizing`, `mechanical.chilledBeamBlock`), upfront
 * `assertKnownOptions` refusal, live sheet block placement on M-509, and
 * search reference discovery.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES, serverProtocol } from "@permitzip/bim-sync";
import chilledBeamExample from "../examples/chilled-beam-sizing";
import {
  checkScriptOutput,
  defineScript,
  documents,
  mechanical,
  runScript,
  searchReference,
  sliceModel,
  units,
  type ChilledBeamSizingSpec,
  type ScriptContext,
} from "../src";

installFirstPartyAddOns();

const EMPTY_MODEL: ModelState = {
  modelId: "chilled-beam-kit-test",
  revision: 1 as Revision,
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

const FEATURES = [...new Set([...Object.values(PROTOCOL_FEATURES), ...serverProtocol().features])];

const ACTIVE_OFFICE_SPEC: ChilledBeamSizingSpec = {
  mark: "ACB-1",
  mode: "active",
  room_db_f: 75,
  room_rh_pct: 50,
  elevation_ft: 0,
  space_sensible_btuh: 12_000,
  space_latent_btuh: 2_400,
  primary_air_cfm: 250,
  primary_air_db_f: 55,
  primary_air_dp_f: 46,
  induction_ratio: 4.0,
  nozzle_static_in_wg: 0.5,
  ewt_f: 58,
  water_delta_t_f: 4,
  min_condensation_margin_f: 2.0,
  beam_length_ft: 8,
  beam_count: 4,
};

describe("mechanical.chilledBeamSizing and mechanical.chilledBeamBlock", () => {
  it("runs mechanical.chilledBeamSizing read-only and returns exact ASHRAE/REHVA results", async () => {
    const script = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        const office = mechanical.chilledBeamSizing(ctx, ACTIVE_OFFICE_SPEC);
        const failCond = mechanical.chilledBeamSizing(ctx, { ...ACTIVE_OFFICE_SPEC, room_rh_pct: 60 });
        ctx.report("Chilled beams", {
          officeStatus: office.status,
          roomDpF: Math.round(office.detail.roomDpF * 100) / 100,
          marginF: Math.round(office.detail.condensationMarginF * 100) / 100,
          qCoilReqBtuh: Math.round(office.detail.qCoilReqBtuh),
          totalChwGpm: Math.round(office.detail.totalChwGpm * 1000) / 1000,
          failCondStatus: failCond.status,
          failCondRisk: failCond.detail.condensationRisk,
        });
      },
    });

    const out = await runScript(script, {
      slice: sliceModel(EMPTY_MODEL, script.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "sha256:chilled-beam-kit-check",
    });
    expect(out.kind).toBe("edits");
    const check = checkScriptOutput(EMPTY_MODEL, out, { features: FEATURES, pictures: false });
    expect(check.ok).toBe(true);
    const report = out.report?.find((r) => r.label === "Chilled beams")?.value as Record<string, unknown>;
    expect(report).toEqual({
      officeStatus: "PASS",
      roomDpF: 55.12,
      marginF: 2.88,
      qCoilReqBtuh: 6600,
      totalChwGpm: 3.3,
      failCondStatus: "FAIL",
      failCondRisk: "condensing",
    });
  });

  it("places a live mech.chilled_beam_sizing calc block via mechanical.chilledBeamBlock + documents.placeCalcBlock", async () => {
    const script = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        const block = mechanical.chilledBeamBlock(ACTIVE_OFFICE_SPEC);
        const sheet = documents.sheet(ctx, { number: "M-509", name: "CHILLED BEAM SIZING" });
        documents.placeCalcBlock(ctx, sheet, block.template, { x: units.mm(25), y: units.mm(20) }, {
          title: block.title,
          options: block.options,
        });
      },
    });

    const out = await runScript(script, {
      slice: sliceModel(EMPTY_MODEL, script.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "sha256:chilled-beam-kit-block",
    });
    expect(out.kind).toBe("edits");
    const check = checkScriptOutput(EMPTY_MODEL, out, { features: FEATURES, pictures: false });
    expect(check.ok).toBe(true);
  });

  it("runs the standalone chilled-beam-sizing example cleanly and places sheet M-509", async () => {
    const out = await runScript(chilledBeamExample, {
      slice: sliceModel(EMPTY_MODEL, chilledBeamExample.manifest.reads, [], FEATURES),
      values: { sheet: "M-509" },
      scriptHash: "sha256:chilled-beam-example",
    });
    expect(out.kind).toBe("edits");
    const check = checkScriptOutput(EMPTY_MODEL, out, { features: FEATURES, pictures: false });
    expect(check.ok).toBe(true);
    const report = out.report?.find((r) => r.label === "Chilled beam sizing (ASHRAE / REHVA)")?.value as Record<string, unknown>;
    expect(report).toMatchObject({
      activeOffice: { status: "PASS", roomDpF: 55.12, totalChwGpm: 3.3 },
      condensationFail: { status: "FAIL", condensationRisk: "condensing" },
      latentDeficit: { status: "FAIL", latentBalancePass: false, secondaryCondensationRisk: true },
      passiveLab: { status: "PASS", requiredBeamCount: 4 },
      reference_cases: 4,
    });
  });

  it("refuses misspelled options upfront before calling ctx.calc", () => {
    const calc = jest.fn();
    const fakeCtx = { calc, edit: () => undefined, id: () => "x", report: () => undefined } as unknown as ScriptContext;

    expect(() =>
      mechanical.chilledBeamSizing(fakeCtx, { ...ACTIVE_OFFICE_SPEC, roomDbF: 75 } as unknown as ChilledBeamSizingSpec),
    ).toThrow(/roomDbF/);
    expect(calc).not.toHaveBeenCalled();

    expect(() =>
      mechanical.chilledBeamBlock({ ...ACTIVE_OFFICE_SPEC, ewtF: 58 } as unknown as ChilledBeamSizingSpec),
    ).toThrow(/ewtF/);
    expect(() =>
      mechanical.chilledBeamBlock({ ...ACTIVE_OFFICE_SPEC, mode: "passive", induction_ratio: 3 }),
    ).toThrow(/induction_ratio/);
  });

  it("is discoverable via searchReference without hurting existing discovery tests", () => {
    expect(searchReference("chilled beam condensation margin", 5).map((h) => h.name)).toContain("mechanical.chilledBeamSizing");
    expect(searchReference("active chilled beam sizing", 5).map((h) => h.name)).toContain("mechanical.chilledBeamSizing");
    expect(searchReference("chilled beam calc block", 5).map((h) => h.name)).toContain("mechanical.chilledBeamBlock");
  });
});
