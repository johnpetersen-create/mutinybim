// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Script-kit tests for `electrical.selectiveCoordination`,
 * `electrical.selectiveCoordinationBlock`, option validation, discovery,
 * and live sheet placement on E-711.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, asRevision, type ModelState } from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import {
  defineScript,
  documents,
  electrical,
  runScript,
  searchReference,
  sliceModel,
  units,
  type ScriptContext,
} from "../src";

installFirstPartyAddOns();

const EMPTY_MODEL: ModelState = {
  modelId: "selective-coord-kit-test",
  revision: asRevision(1),
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

describe("electrical.selectiveCoordination & electrical.selectiveCoordinationBlock script kit", () => {
  it("runs PASS and FAIL coordination pairs through runScript and places both live blocks on E-711", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet", "drawing_item"], calc: ["electrical.selective_coordination"] },
      parameters: {},
      run(ctx) {
        const fuseSpec = {
          systemClass: "emergency_700" as const,
          availableFaultKa: 35,
          systemVoltageV: 480,
          upstreamDeviceType: "fuse_class_j" as const,
          upstreamRatingA: 400,
          downstreamDeviceType: "fuse_class_j" as const,
          downstreamRatingA: 200,
          upstreamMark: "ATS-EM1 / F-400",
          downstreamMark: "EM-DP1 / F-200",
          mark: "SC-EM-01",
        };
        const mccbSpec = {
          systemClass: "emergency_700" as const,
          availableFaultKa: 22,
          systemVoltageV: 480,
          upstreamDeviceType: "mccb_thermal_magnetic" as const,
          upstreamRatingA: 400,
          upstreamInstantaneousPickupMult: 10,
          downstreamDeviceType: "mccb_thermal_magnetic" as const,
          downstreamRatingA: 100,
          downstreamInstantaneousPickupMult: 8,
          upstreamMark: "MDP-EM / CB-400",
          downstreamMark: "EM-LP1 / CB-100",
          mark: "SC-EM-02",
        };

        const passRun = electrical.selectiveCoordination(ctx, fuseSpec);
        const failRun = electrical.selectiveCoordination(ctx, mccbSpec);
        if (!passRun.ok || !failRun.ok) throw new Error("calc failed");

        const sheet = documents.sheet(ctx, {
          number: "E-711",
          name: "SELECTIVE COORDINATION STUDY",
          discipline: "electrical",
        });
        const b1 = electrical.selectiveCoordinationBlock(fuseSpec);
        const b2 = electrical.selectiveCoordinationBlock(mccbSpec);
        documents.placeCalcBlock(ctx, sheet, b1.template, { x: units.mm(25), y: units.mm(25) }, { options: b1.options });
        documents.placeCalcBlock(ctx, sheet, b2.template, { x: units.mm(445), y: units.mm(25) }, { options: b2.options });
        const layout = documents.inspectSheetLayout(ctx, sheet);

        ctx.report("result", {
          passStatus: passRun.run.values.find((v) => v.key === "coordination_status")?.value,
          passRatio: passRun.run.values.find((v) => v.key === "ampere_ratio")?.value,
          failStatus: failRun.run.values.find((v) => v.key === "coordination_status")?.value,
          failOverlap: failRun.run.values.find((v) => v.key === "instantaneous_overlap")?.value,
          overlaps: layout.overlaps.length,
          outOfBounds: layout.outOfBounds.length,
          itemCount: layout.items.length,
        });
      },
    });

    const slice = sliceModel(EMPTY_MODEL, script.manifest.reads, [], serverProtocol().features);
    const out = await runScript(script, { slice, values: {}, scriptHash: "sha256:selective-coord-kit" });
    const report = out.report?.find((r) => r.label === "result")?.value as {
      passStatus: string;
      passRatio: number;
      failStatus: string;
      failOverlap: boolean;
      overlaps: number;
      outOfBounds: number;
      itemCount: number;
    };
    expect(report.passStatus).toBe("pass");
    expect(report.passRatio).toBeCloseTo(2.0, 3);
    expect(report.failStatus).toBe("fail");
    expect(report.failOverlap).toBe(true);
    expect(report.overlaps).toBe(0);
    expect(report.outOfBounds).toBe(0);
    expect(report.itemCount).toBe(2);
  });

  it("refuses misspelled options immediately via assertKnownOptions on both helpers", () => {
    const fakeCtx = { edit: () => undefined, id: () => "x", report: () => undefined } as unknown as ScriptContext;
    expect(() =>
      electrical.selectiveCoordination(fakeCtx, {
        systemClass: "emergency_700",
        availableFaultKa: 35,
        upstreamDeviceType: "fuse_class_j",
        upstreamRatingA: 400,
        downstreamDeviceType: "fuse_class_j",
        downstreamRatingA: 200,
        availableFaultTypo: 35,
      } as never),
    ).toThrow(/availableFaultTypo/);

    expect(() =>
      electrical.selectiveCoordinationBlock({
        systemClass: "emergency_700",
        availableFaultKa: 35,
        upstreamDeviceType: "fuse_class_j",
        upstreamRatingA: 400,
        downstreamDeviceType: "fuse_class_j",
        downstreamRatingA: 200,
        upstreamRatignA: 400,
      } as never),
    ).toThrow(/upstreamRatignA.*upstreamRatingA/);
  });

  it("discovers electrical.selectiveCoordination and electrical.selectiveCoordinationBlock on natural queries", () => {
    expect(searchReference("selective coordination study NEC 700.32", 3).map((h) => h.name)).toContain(
      "electrical.selectiveCoordination",
    );
    expect(searchReference("OCPD selective coordination fuse ratio and breaker instantaneous overlap", 3).map((h) => h.name)).toContain(
      "electrical.selectiveCoordination",
    );
    expect(searchReference("check NEC 517.31 health care selective coordination 0.1 second", 3).map((h) => h.name)).toContain(
      "electrical.selectiveCoordination",
    );
    expect(searchReference("place selective coordination calc block on sheet", 3).map((h) => h.name)).toContain(
      "electrical.selectiveCoordinationBlock",
    );
  });
});
