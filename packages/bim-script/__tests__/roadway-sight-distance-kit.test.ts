// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Script-kit tests for `civil.roadwaySightDistance`, `civil.roadwaySightDistanceBlock`,
 * option validation, live sheet placement, and the `roadway-sight-distance` example.
 */
import { DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { PROTOCOL_FEATURES, serverProtocol } from "@permitzip/bim-sync";
import {
  checkScriptOutput,
  civil,
  defineScript,
  documents,
  runScript,
  searchReference,
  sliceModel,
  units,
  type ScriptContext,
} from "../src";
import roadwaySightDistanceExample from "../examples/roadway-sight-distance";

installFirstPartyAddOns();

const EMPTY_MODEL: ModelState = {
  modelId: "roadway-sight-kit-test",
  revision: 1 as Revision,
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

const FEATURES = [...new Set([...Object.values(PROTOCOL_FEATURES), ...serverProtocol().features])];

describe("civil.roadwaySightDistance & civil.roadwaySightDistanceBlock", () => {
  it("refuses unknown top-level and nested options before running the calc", () => {
    const calc = jest.fn();
    const stubCtx = { calc, edit: () => undefined, id: () => "x", report: () => undefined } as unknown as ScriptContext;

    expect(() =>
      civil.roadwaySightDistance(stubCtx, { design_speed_mph: 55, badOption: true } as never),
    ).toThrow(/badOption/);
    expect(() =>
      civil.roadwaySightDistance(stubCtx, {
        design_speed_mph: 55,
        vertical_curve: { kind: "crest", g1_pct: 3, g2_pct: -4, badVc: 1 } as never,
      }),
    ).toThrow(/badVc/);
    expect(() =>
      civil.roadwaySightDistance(stubCtx, {
        design_speed_mph: 50,
        horizontal_curve: { radius_ft: 800, badHc: 1 } as never,
      }),
    ).toThrow(/badHc/);
    expect(calc).not.toHaveBeenCalled();

    expect(() =>
      civil.roadwaySightDistanceBlock({ design_speed_mph: 55, bogus: 1 } as never),
    ).toThrow(/bogus/);
    expect(() =>
      civil.roadwaySightDistanceBlock({ design_speed_mph: 5 }),
    ).toThrow(/15 and 80/);
  });

  it("runs read-only sight distance checks and places a clean live sheet block via documents.placeCalcBlock", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet", "drawing_item"] },
      parameters: {},
      run(ctx) {
        const res = civil.roadwaySightDistance(ctx, {
          mark: "VC-1",
          design_speed_mph: 55,
          grade_pct: -4,
          vertical_curve: { kind: "crest", g1_pct: 3, g2_pct: -4, provided_length_ft: 950 },
          horizontal_curve: { radius_ft: 1200, superelevation_pct: 6, provided_offset_ft: 35 },
          dsd_maneuver: "C",
          include_passing_sight: true,
        });
        expect(res.calc).toBe("civil.roadway_sight_distance");
        expect(res.status).toBe("PASS");
        expect(res.detail.ssdDesignFt).toBe(530);
        expect(res.detail.verticalCurve?.passesLength).toBe(true);
        expect(res.detail.horizontalCurve?.passesHso).toBe(true);
        expect(res.detail.dsdFt).toBe(865);
        expect(res.detail.psdFt).toBe(900);

        const sheet = documents.sheet(ctx, { number: "C-505", name: "Roadway Sight Distance", discipline: "civil" });
        const block = civil.roadwaySightDistanceBlock({
          mark: "VC-1",
          design_speed_mph: 55,
          grade_pct: -4,
          vertical_curve: { kind: "crest", g1_pct: 3, g2_pct: -4, provided_length_ft: 950 },
        });
        documents.placeCalcBlock(ctx, sheet, block.template, { x: units.mm(25), y: units.mm(25) }, {
          options: block.options,
        });
      },
    });

    const out = await runScript(script, {
      slice: sliceModel(EMPTY_MODEL, script.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "sha256:roadway-sight-kit-test",
    });
    expect(out.kind).toBe("edits");
    let applied = EMPTY_MODEL;
    const check = checkScriptOutput(EMPTY_MODEL, out, {
      features: FEATURES,
      pictures: false,
      onAfterEdits: (after) => { applied = after; },
    });
    expect(check.ok).toBe(true);

    const inspectScript = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet", "drawing_item"] },
      parameters: {},
      run(ctx) {
        const layout = documents.inspectSheetLayout(ctx, "C-505");
        expect(layout.overlaps).toEqual([]);
        expect(layout.outOfBounds).toEqual([]);
        expect(layout.items.length).toBe(1);
        ctx.report("layout", { items: layout.items.length, overlaps: layout.overlaps.length });
      },
    });
    const inspected = await runScript(inspectScript, {
      slice: sliceModel(applied, inspectScript.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "sha256:roadway-sight-inspect",
    });
    expect(inspected.kind).toBe("edits");
  });

  it("runs the roadway-sight-distance example end-to-end with zero overlaps on C-505", async () => {
    const out = await runScript(roadwaySightDistanceExample, {
      slice: sliceModel(EMPTY_MODEL, roadwaySightDistanceExample.manifest.reads, [], FEATURES),
      values: { sheet: "C-505" },
      scriptHash: "sha256:roadway-sight-example",
    });
    expect(out.kind).toBe("edits");
    let applied = EMPTY_MODEL;
    const check = checkScriptOutput(EMPTY_MODEL, out, {
      features: FEATURES,
      pictures: false,
      onAfterEdits: (after) => { applied = after; },
    });
    expect(check.ok).toBe(true);

    const checkLayout = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet", "drawing_item"] },
      parameters: {},
      run(ctx) {
        const layout = documents.inspectSheetLayout(ctx, "C-505");
        expect(layout.items.length).toBe(2);
        expect(layout.overlaps).toEqual([]);
        expect(layout.outOfBounds).toEqual([]);
        ctx.report("layout", { items: layout.items.length, overlaps: layout.overlaps.length });
      },
    });
    const checked = await runScript(checkLayout, {
      slice: sliceModel(applied, checkLayout.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "sha256:roadway-sight-example-inspect",
    });
    expect(checked.kind).toBe("edits");
  });

  it("discovers civil.roadwaySightDistance and civil.roadwaySightDistanceBlock in reference search", () => {
    expect(searchReference("stopping sight distance AASHTO", 5).map((h) => h.name)).toContain("civil.roadwaySightDistance");
    expect(searchReference("horizontal sightline offset HSO", 5).map((h) => h.name)).toContain("civil.roadwaySightDistance");
    expect(searchReference("roadway sight distance calc block", 5).map((h) => h.name)).toContain("civil.roadwaySightDistanceBlock");
  });
});
