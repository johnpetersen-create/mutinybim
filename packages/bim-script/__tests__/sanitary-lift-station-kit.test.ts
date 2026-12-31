/**
 * @jest-environment node
 *
 * Script-kit exposure for Ten States Standards Ch. 40 & WEF MOP FD-4 sanitary
 * lift station wet well & force main sizing (`civil.sanitaryLiftStation`,
 * `civil.sanitaryLiftStationBlock`), upfront `assertKnownOptions` refusal,
 * runnable example `civil-lift-station.ts`, and reference search discovery.
 */
import { DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { PROTOCOL_FEATURES, serverProtocol } from "@permitzip/bim-sync";
import liftStationExample from "../examples/civil-lift-station";
import {
  checkScriptOutput,
  civil,
  defineScript,
  documents,
  runScript,
  searchReference,
  sliceModel,
  units,
  type CivilSanitaryLiftStationSpec,
  type ScriptContext,
} from "../src";

installFirstPartyAddOns();

const EMPTY_MODEL: ModelState = {
  modelId: "lift-station-kit-test",
  revision: 1 as Revision,
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

const FEATURES = [...new Set([...Object.values(PROTOCOL_FEATURES), ...serverProtocol().features])];

const SAMPLE_SPEC: CivilSanitaryLiftStationSpec = {
  mark: "LS-1",
  peak_flow_gpm: 300,
  average_flow_gpm: 100,
  pump_configuration: "duplex_100_100",
  wastewater_type: "raw_sewage",
  force_main_length_ft: 1200,
  force_main_diameter_in: 6,
  pipe_material: "pvc_c900",
  c_factor: 120,
  minor_loss_k: 4.5,
  wet_well_diameter_ft: 8,
  active_depth_ft: 2.5,
  bottom_elev_ft: 80,
  pump_off_elev_ft: 82,
  influent_invert_elev_ft: 87.5,
  discharge_invert_ft: 112,
  rim_elev_ft: 98,
  groundwater_elev_ft: 90,
  base_projection_in: 12,
};

describe("civil.sanitaryLiftStation and civil.sanitaryLiftStationBlock", () => {
  it("runs civil.sanitaryLiftStation read-only on an empty model and returns Ten States / WEF MOP FD-4 results", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { calc: ["civil.sanitary_lift_station"] },
      parameters: {},
      run(ctx) {
        const res = civil.sanitaryLiftStation(ctx, SAMPLE_SPEC);
        ctx.report("Lift station", {
          status: res.status,
          tdhAgedFt: Math.round(res.detail.tdhAgedFt * 100) / 100,
          selectedMotorHp: res.detail.selectedMotorHp,
          flotationFs: Math.round((res.detail.flotationFs ?? 0) * 1000) / 1000,
        });
      },
    });

    const out = await runScript(script, {
      slice: sliceModel(EMPTY_MODEL, script.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "sha256:lift-station-kit-test",
    });
    expect(out.kind).toBe("edits");
    expect(checkScriptOutput(EMPTY_MODEL, out, { features: FEATURES, pictures: false }).ok).toBe(true);
    const report = out.report?.find((r) => r.label === "Lift station")?.value as Record<string, unknown>;
    expect(report).toEqual({
      status: "PASS",
      tdhAgedFt: 40.7,
      selectedMotorHp: 7.5,
      flotationFs: 1.449,
    });
  });

  it("places a live civil.sanitary_lift_station calc block and runs the worked example civil-lift-station.ts", async () => {
    const out = await runScript(liftStationExample, {
      slice: sliceModel(EMPTY_MODEL, liftStationExample.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "sha256:civil-lift-station-example",
    });
    expect(out.kind).toBe("edits");
    const check = checkScriptOutput(EMPTY_MODEL, out, { features: FEATURES, pictures: false });
    expect(check.ok).toBe(true);
    const report = out.report?.find((r) => r.label === "Sanitary lift station LS-1")?.value as Record<string, unknown>;
    expect(report).toMatchObject({
      status: "PASS",
      designPeakGpm: 300,
      firmCapacityGpm: 300,
      selectedMotorHp: 7.5,
    });
  });

  it("places a block directly via civil.sanitaryLiftStationBlock + documents.placeCalcBlock", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet", "drawing_item"] },
      parameters: {},
      run(ctx) {
        const block = civil.sanitaryLiftStationBlock(SAMPLE_SPEC);
        const sheet = documents.sheet(ctx, { number: "C-503", name: "LIFT STATION", discipline: "civil" });
        documents.placeCalcBlock(ctx, sheet, block.template, { x: units.mm(25), y: units.mm(25) }, {
          title: "LS-1",
          options: block.options,
        });
      },
    });
    const out = await runScript(script, {
      slice: sliceModel(EMPTY_MODEL, script.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "sha256:lift-station-block-test",
    });
    expect(out.kind).toBe("edits");
    expect(checkScriptOutput(EMPTY_MODEL, out, { features: FEATURES, pictures: false }).ok).toBe(true);
  });

  it("refuses misspelled options upfront before calling ctx.calc", () => {
    const calc = jest.fn();
    const fakeCtx = { calc, edit: () => undefined, id: () => "x", report: () => undefined } as unknown as ScriptContext;

    expect(() =>
      civil.sanitaryLiftStation(fakeCtx, { ...SAMPLE_SPEC, peakFlowGpm: 300 } as unknown as CivilSanitaryLiftStationSpec),
    ).toThrow(/peakFlowGpm/);
    expect(calc).not.toHaveBeenCalled();

    expect(() =>
      civil.sanitaryLiftStationBlock({ ...SAMPLE_SPEC, forceMainLen: 1000 } as unknown as CivilSanitaryLiftStationSpec),
    ).toThrow(/forceMainLen/);
    expect(() =>
      civil.sanitaryLiftStationBlock({ ...SAMPLE_SPEC, average_daily_flow_gpd: 100000 }),
    ).toThrow(/peak_flow_gpm/);
  });

  it("is discoverable via searchReference without hurting existing queries", () => {
    const liftHits = searchReference("sanitary lift station wet well force main", 5).map((h) => h.name);
    expect(liftHits).toContain("civil.sanitaryLiftStation");

    const blockHits = searchReference("lift station calculation sheet block", 5).map((h) => h.name);
    expect(blockHits).toContain("civil.sanitaryLiftStationBlock");
  });
});
