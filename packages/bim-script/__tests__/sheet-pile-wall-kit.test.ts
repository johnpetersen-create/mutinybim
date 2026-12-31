// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Script-kit tests for `civil.sheetPileWall`, `civil.sheetPileWallBlock`,
 * option validation, discovery, and live sheet placement on C-509.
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
  modelId: "sheet-pile-kit-test",
  revision: asRevision(1),
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

describe("civil.sheetPileWall & civil.sheetPileWallBlock script kit", () => {
  it("runs cantilever and anchored walls through runScript with Measure inputs", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet", "drawing_item"], calc: ["civil.sheet_pile_wall"] },
      parameters: {},
      run(ctx) {
        const cant = civil.sheetPileWall(ctx, {
          wallType: "cantilever",
          retainedHeight: units.ft(12),
          frictionAngleDeg: 32,
          soilUnitWeightPcf: 120,
          surchargePsf: 200,
          mark: "SPW-1",
        });
        const anch = civil.sheetPileWall(ctx, {
          wallType: "anchored_free_earth",
          retainedHeight: units.ft(22),
          anchorDepth: units.ft(4),
          waterTableDepth: units.ft(5),
          frictionAngleDeg: 34,
          providedSection: "PZ35",
          mark: "SPW-2",
        });
        if (!cant.ok || !anch.ok) throw new Error("calc failed");

        const sheet = documents.sheet(ctx, { number: "C-509", name: "SHEET PILE WALL DESIGN", discipline: "civil" });
        const b1 = civil.sheetPileWallBlock({
          wallType: "cantilever",
          retainedHeight: units.ft(12),
          frictionAngleDeg: 32,
          soilUnitWeightPcf: 120,
          surchargePsf: 200,
          mark: "SPW-1",
        });
        const b2 = civil.sheetPileWallBlock({
          wallType: "anchored_free_earth",
          retainedHeight: units.ft(22),
          anchorDepth: units.ft(4),
          waterTableDepth: units.ft(5),
          frictionAngleDeg: 34,
          providedSection: "PZ35",
          mark: "SPW-2",
        });
        documents.placeCalcBlock(ctx, sheet, b1.template, { x: units.mm(25), y: units.mm(25) }, { options: b1.options });
        documents.placeCalcBlock(ctx, sheet, b2.template, { x: units.mm(445), y: units.mm(25) }, { options: b2.options });
        const layout = documents.inspectSheetLayout(ctx, sheet);

        ctx.report("result", {
          cantStatus: cant.run.values.find((v) => v.key === "status")?.value,
          cantSection: cant.run.values.find((v) => v.key === "selected_section")?.value,
          anchAnchorKlf: anch.run.values.find((v) => v.key === "anchor_force_kip_per_ft")?.value,
          overlaps: layout.overlaps.length,
          outOfBounds: layout.outOfBounds.length,
          itemCount: layout.items.length,
        });
      },
    });

    const slice = sliceModel(EMPTY_MODEL, script.manifest.reads, [], serverProtocol().features);
    const out = await runScript(script, { slice, values: {}, scriptHash: "sha256:sheet-pile-kit" });
    const report = out.report?.find((r) => r.label === "result")?.value as {
      cantStatus: string;
      cantSection: string;
      anchAnchorKlf: number;
      overlaps: number;
      outOfBounds: number;
      itemCount: number;
    };
    expect(report.cantStatus).toBe("pass");
    expect(report.cantSection).toBe("PZC13");
    expect(report.anchAnchorKlf).toBeCloseTo(3.8384, 3);
    expect(report.overlaps).toBe(0);
    expect(report.outOfBounds).toBe(0);
    expect(report.itemCount).toBe(2);
  });

  it("refuses misspelled options immediately via assertKnownOptions on both helpers", () => {
    const fakeCtx = { edit: () => undefined, id: () => "x", report: () => undefined } as unknown as ScriptContext;
    expect(() =>
      civil.sheetPileWall(fakeCtx, {
        wallType: "cantilever",
        retainedHeight: units.ft(12),
        frictionAngleDeg: 32,
        passiveFsTypo: 1.5,
      } as never),
    ).toThrow(/passiveFsTypo/);

    expect(() =>
      civil.sheetPileWallBlock({
        wallType: "cantilever",
        retainedHeight: units.ft(12),
        frictionAngleDeg: 32,
        anchorDepht: units.ft(3),
      } as never),
    ).toThrow(/anchorDepht.*anchorDepth/);
  });

  it("discovers civil.sheetPileWall and civil.sheetPileWallBlock on natural queries", () => {
    expect(searchReference("sheet pile wall embedment depth USACE", 3).map((h) => h.name)).toContain("civil.sheetPileWall");
    expect(searchReference("anchored bulkhead free earth support tieback force", 3).map((h) => h.name)).toContain("civil.sheetPileWall");
    expect(searchReference("place sheet pile wall calc block on sheet", 3).map((h) => h.name)).toContain("civil.sheetPileWallBlock");
  });
});
