// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Script-kit tests for `civil.gravitySewer`, `civil.gravitySewerBlock`,
 * option validation, discovery, and live sheet placement on C-502.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, asRevision, type ModelState } from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import {
  civil,
  defineScript,
  documents,
  runScript,
  searchReference,
  sliceModel,
  units,
  type ScriptContext,
} from "../src";

installFirstPartyAddOns();

const EMPTY_MODEL: ModelState = {
  modelId: "gravity-sewer-kit-test",
  revision: asRevision(1),
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

describe("civil.gravitySewer & civil.gravitySewerBlock script kit", () => {
  it("runs PASS and FAIL sewer reaches through runScript and places live blocks on C-502 with zero overlaps", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet", "drawing_item"], calc: ["civil.gravity_sewer"] },
      parameters: {},
      run(ctx) {
        const ss1 = civil.gravitySewer(ctx, {
          pipeDiameter: units.in(8),
          slopeFtPerFt: 0.0045,
          averageDailyFlowGpd: 120000,
          manningN: 0.013,
          coverDepth: units.ft(4.5),
          mark: "SS-1",
        });
        const ss2 = civil.gravitySewer(ctx, {
          pipeDiameter: units.in(8),
          slopeFtPerFt: 0.002,
          averageDailyFlowGpd: 90000,
          manningN: 0.013,
          coverDepth: units.ft(2.5),
          dropHeight: units.ft(2.4),
          mark: "SS-2",
        });
        if (!ss1.ok || !ss2.ok) throw new Error("calc failed");

        const sheet = documents.sheet(ctx, { number: "C-502", name: "SANITARY GRAVITY SEWER SIZING", discipline: "civil" });
        const b1 = civil.gravitySewerBlock({
          pipeDiameter: units.in(8),
          slopeFtPerFt: 0.0045,
          averageDailyFlowGpd: 120000,
          manningN: 0.013,
          coverDepth: units.ft(4.5),
          mark: "SS-1",
        });
        const b2 = civil.gravitySewerBlock({
          pipeDiameter: units.in(8),
          slopeFtPerFt: 0.002,
          averageDailyFlowGpd: 90000,
          manningN: 0.013,
          coverDepth: units.ft(2.5),
          dropHeight: units.ft(2.4),
          mark: "SS-2",
        });
        documents.placeCalcBlock(ctx, sheet, b1.template, { x: units.mm(25), y: units.mm(25) }, { options: b1.options });
        documents.placeCalcBlock(ctx, sheet, b2.template, { x: units.mm(445), y: units.mm(25) }, { options: b2.options });
        const layout = documents.inspectSheetLayout(ctx, sheet);

        ctx.report("result", {
          ss1Status: ss1.run.values.find((v) => v.key === "status")?.value,
          ss1DepthRatio: ss1.run.values.find((v) => v.key === "depth_ratio")?.value,
          ss1Tau: ss1.run.values.find((v) => v.key === "tractive_force_psf")?.value,
          ss2Status: ss2.run.values.find((v) => v.key === "status")?.value,
          ss2RecDiam: ss2.run.values.find((v) => v.key === "recommended_diameter_in")?.value,
          ss2DropReq: ss2.run.values.find((v) => v.key === "drop_manhole_required")?.value,
          overlaps: layout.overlaps.length,
          outOfBounds: layout.outOfBounds.length,
          itemCount: layout.items.length,
        });
      },
    });

    const slice = sliceModel(EMPTY_MODEL, script.manifest.reads, [], serverProtocol().features);
    const out = await runScript(script, { slice, values: {}, scriptHash: "sha256:gravity-sewer-kit" });
    const report = out.report?.find((r) => r.label === "result")?.value as {
      ss1Status: string;
      ss1DepthRatio: number;
      ss1Tau: number;
      ss2Status: string;
      ss2RecDiam: number;
      ss2DropReq: boolean;
      overlaps: number;
      outOfBounds: number;
      itemCount: number;
    };
    expect(report.ss1Status).toBe("pass");
    expect(report.ss1DepthRatio).toBeCloseTo(0.7137, 3);
    expect(report.ss1Tau).toBeCloseTo(0.0558, 3);
    expect(report.ss2Status).toBe("fail");
    expect(report.ss2RecDiam).toBe(10);
    expect(report.ss2DropReq).toBe(true);
    expect(report.overlaps).toBe(0);
    expect(report.outOfBounds).toBe(0);
    expect(report.itemCount).toBe(2);
  });

  it("refuses misspelled options immediately via assertKnownOptions on both helpers", () => {
    const fakeCtx = { edit: () => undefined, id: () => "x", report: () => undefined } as unknown as ScriptContext;
    expect(() =>
      civil.gravitySewer(fakeCtx, {
        pipeDiameter: units.in(8),
        slopeFtPerFt: 0.0045,
        averageDailyFlowGpd: 120000,
        manningTypo: 0.013,
      } as never),
    ).toThrow(/manningTypo/);

    expect(() =>
      civil.gravitySewerBlock({
        pipeDiameter: units.in(8),
        slopeFtPerFt: 0.0045,
        averageDailyFlowGpd: 120000,
        dropHeigth: units.ft(2.5),
      } as never),
    ).toThrow(/dropHeigth.*dropHeight/);
  });

  it("discovers civil.gravitySewer and civil.gravitySewerBlock on natural queries", () => {
    expect(searchReference("gravity sewer sizing Ten States Standards", 3).map((h) => h.name)).toContain("civil.gravitySewer");
    expect(searchReference("sanitary sewer partial flow d/D and tractive force ASCE MOP 60", 3).map((h) => h.name)).toContain("civil.gravitySewer");
    expect(searchReference("Harmon peaking factor sanitary gravity sewer", 3).map((h) => h.name)).toContain("civil.gravitySewer");
    expect(searchReference("place gravity sewer calc block on sheet", 3).map((h) => h.name)).toContain("civil.gravitySewerBlock");
  });
});
