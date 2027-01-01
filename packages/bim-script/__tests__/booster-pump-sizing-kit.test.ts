/**
 * @jest-environment node
 *
 * Script-kit integration tests for `plumbing.boosterPumpSizing` and
 * `plumbing.boosterPumpSizingBlock`: read-only calculation, unknown-option
 * refusal, live calc sheet placement + SVG rendering, and reference search.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  DEFAULT_SETTINGS,
  buildSheetSceneFor,
  sceneToSvg,
  type ModelState,
  type Revision,
} from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES, serverProtocol } from "@permitzip/bim-sync";
import {
  checkScriptOutput,
  defineScript,
  documents,
  plumbing,
  runScript,
  searchReference,
  sliceModel,
  units,
  type BoosterPumpSizingSpec,
} from "../src";

installFirstPartyAddOns();

const EMPTY_MODEL: ModelState = {
  modelId: "booster-kit-test",
  revision: 1 as Revision,
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

const FEATURES = [...new Set([...Object.values(PROTOCOL_FEATURES), ...serverProtocol().features])];

const TOWER_SPEC: BoosterPumpSizingSpec = {
  mark: "BP-1",
  design_flow_gpm: 180,
  min_suction_psi: 45,
  max_suction_psi: 60,
  suction_friction_loss_psi: 2,
  highest_fixture_elevation_ft: 110,
  min_fixture_residual_psi: 25,
  meter_loss_psi: 6,
  rpz_loss_psi: 12,
  piping_friction_loss_psi: 15,
  safety_margin_psi: 5,
  arrangement: "triplex_50_50_50",
  min_cycle_minutes: 4,
  low_flow_shutdown_gpm: 25,
  cut_in_psi: 111,
  cut_out_psi: 126,
  precharge_psi: 109,
};

describe("plumbing.boosterPumpSizing & plumbing.boosterPumpSizingBlock script kit", () => {
  it("runs read-only calculation and places live sheet block that renders to SVG", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet", "drawing_item"] },
      parameters: {},
      run(ctx) {
        const res = plumbing.boosterPumpSizing(ctx, TOWER_SPEC);
        ctx.report("Sizing", {
          status: res.status,
          tdhFt: res.detail.tdhFt,
          motorHp: res.detail.selectedMotorHp,
          prvRequired: res.detail.prvRequired,
          cavitationOk: res.detail.cavitationOk,
        });
        const sheet = documents.sheet(ctx, { number: "P-511", name: "BOOSTER PUMP SIZING", discipline: "plumbing" });
        const block = plumbing.boosterPumpSizingBlock(TOWER_SPEC);
        documents.placeCalcBlock(ctx, sheet, block.template, { x: units.mm(25), y: units.mm(25) }, {
          title: "BOOSTER PUMP SIZING - BP-1",
          options: block.options,
        });
      },
    });

    const out = await runScript(script, {
      slice: sliceModel(EMPTY_MODEL, script.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "sha256:booster-pump-kit-test",
    });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") throw new Error(`Expected edits output, got ${out.kind}`);
    let afterModel: ModelState | null = null;
    const check = checkScriptOutput(EMPTY_MODEL, out, {
      features: FEATURES,
      pictures: false,
      onAfterEdits: (after) => {
        afterModel = after;
      },
    });
    expect(check.ok).toBe(true);
    if (!check.ok || !afterModel) throw new Error("Expected checkScriptOutput to succeed with post-script model");
    expect(out.report?.[0]?.value).toMatchObject({
      status: "PASS",
      motorHp: 7.5,
      prvRequired: true,
      cavitationOk: true,
    });

    const current: ModelState = afterModel;
    const sheet = Object.values(current.elements).find((el) => el.kind === "sheet" && el.number === "P-511");
    expect(sheet).toBeDefined();
    if (!sheet || sheet.kind !== "sheet") throw new Error("Expected sheet P-511");
    const svg = sceneToSvg(buildSheetSceneFor(current, sheet.id, { projectName: "Booster Test" }));
    expect(svg).toContain("BOOSTER PUMP SIZING - BP-1");
    expect(svg).toContain("156.15");
    expect(svg).toContain("7.5 HP");
    expect(svg).toContain("PRV REQUIRED");
  });

  it("uses the registered sheet encoder for pressure limits and the arrangement default", () => {
    const { arrangement: _arrangement, ...spec } = TOWER_SPEC;
    expect(plumbing.boosterPumpSizingBlock(spec).options.arrangement).toBe("duplex_50_50");
    expect(() => plumbing.boosterPumpSizingBlock({ ...spec, max_suction_psi: 20 })).toThrow(/max_suction_psi/);
    expect(() => plumbing.boosterPumpSizingBlock({ ...spec, total_wsfu: 80 })).toThrow(/total_wsfu/);
  });

  it("refuses unknown options on both boosterPumpSizing and boosterPumpSizingBlock", async () => {
    const script = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        plumbing.boosterPumpSizing(ctx, {
          ...TOWER_SPEC,
          bogus_option: 42,
        } as unknown as BoosterPumpSizingSpec);
      },
    });
    await expect(
      runScript(script, {
        slice: sliceModel(EMPTY_MODEL, script.manifest.reads, [], FEATURES),
        values: {},
        scriptHash: "sha256:booster-pump-bad-opt",
      }),
    ).rejects.toThrow(/bogus_option/);

    expect(() =>
      plumbing.boosterPumpSizingBlock({
        ...TOWER_SPEC,
        bogus_option: 42,
      } as unknown as BoosterPumpSizingSpec),
    ).toThrow(/bogus_option/);
  });

  it("is discoverable via reference search without polluting PDF underlay search", () => {
    expect(searchReference("domestic water booster pump sizing", 3).map((h) => h.name)).toContain(
      "plumbing.boosterPumpSizing",
    );
    expect(searchReference("booster pump TDH and motor HP", 3).map((h) => h.name)).toContain(
      "plumbing.boosterPumpSizing",
    );
    expect(searchReference("hydropneumatic pressure tank sizing", 3).map((h) => h.name)).toContain(
      "plumbing.boosterPumpSizing",
    );
    expect(searchReference("which PDF pages are linked", 3).map((h) => h.name)).toContain("documents.underlays");
  });
});
