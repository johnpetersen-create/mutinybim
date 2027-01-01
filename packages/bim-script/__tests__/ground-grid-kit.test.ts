// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Script-kit exposure for IEEE Std 80-2013 grounding grid checks
 * (`electrical.groundGridIeee80`, `electrical.groundGridIeee80Block`),
 * upfront `assertKnownOptions` refusal, live calc sheet block placement on
 * sheet E-705, and discovery via `searchReference`.
 */
import { DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { PROTOCOL_FEATURES, serverProtocol } from "@permitzip/bim-sync";
import {
  checkScriptOutput,
  defineScript,
  documents,
  electrical,
  runScript,
  searchReference,
  sliceModel,
  units,
  type GroundGridIeee80Spec,
  type ScriptContext,
} from "../src";
import groundGridExample from "../examples/ground-grid-ieee80";

installFirstPartyAddOns();

const EMPTY_MODEL: ModelState = {
  modelId: "ground-grid-kit-test",
  revision: 1 as Revision,
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
};

const FEATURES = [...new Set([...Object.values(PROTOCOL_FEATURES), ...serverProtocol().features])];

const PASS_SPEC: GroundGridIeee80Spec = {
  mark: "SUB-MAT-1",
  lx_m: 20,
  ly_m: 15,
  d_m: 2.5,
  h_m: 0.6,
  n_rods: 8,
  lr_m: 3.0,
  rho_ohm_m: 100,
  rho_s_ohm_m: 3000,
  hs_m: 0.15,
  if_a: 2500,
  sf: 0.7,
  xr_ratio: 15,
  freq_hz: 60,
  tf_s: 0.5,
  cp: 1.0,
  body_weight: "50kg",
  conductor_material: "copper_annealed",
  cond_area_mm2: 107.2,
  d_cond_mm: 13.4,
  ta_c: 40,
};

describe("electrical.groundGridIeee80 & electrical.groundGridIeee80Block kit helpers", () => {
  it("runs read-only grounding grid check and returns PASS with IEEE 80 outputs", async () => {
    const script = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        const res = electrical.groundGridIeee80(ctx, PASS_SPEC);
        ctx.report("grid", {
          calc: res.calc,
          status: res.status,
          rgOhm: res.detail.rgOhm,
          gprV: res.detail.gprV,
          emV: res.detail.emV,
          etouchV: res.detail.etouchV,
          esV: res.detail.esV,
          estepV: res.detail.estepV,
          conductorOk: res.detail.conductorOk,
        });
      },
    });
    const out = await runScript(script, {
      slice: sliceModel(EMPTY_MODEL, script.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "sha256:ground-grid-check-test",
    });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") throw new Error("expected edits");
    expect(out.steps).toBe(0);
    expect(out.batches).toEqual([]);
    const check = checkScriptOutput(EMPTY_MODEL, out, { features: FEATURES, pictures: false });
    expect(check.ok).toBe(true);
    const grid = out.report?.find((r) => r.label === "grid")?.value as Record<string, unknown>;
    expect(grid.calc).toBe("electrical.ground_grid_ieee80");
    expect(grid.status).toBe("PASS");
    expect(grid.rgOhm).toBeCloseTo(2.7433, 3);
    expect(grid.emV).toBeCloseTo(513.74, 1);
    expect(grid.conductorOk).toBe(true);
  });

  it("places a live electrical.ground_grid_ieee80 block on sheet E-705 with zero overlaps or out-of-bounds", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { kinds: ["sheet", "viewport"] },
      parameters: {},
      run(ctx) {
        const sheet = documents.sheet(ctx, { number: "E-705", name: "GROUNDING GRID CALCULATION", discipline: "electrical" });
        const block = electrical.groundGridIeee80Block(PASS_SPEC);
        const blockId = documents.placeCalcBlock(
          ctx,
          sheet,
          block.template,
          { x: units.mm(25), y: units.mm(25) },
          { title: "SUB-MAT-1 GROUNDING GRID SAFETY (IEEE STD 80-2013)", options: block.options },
        );
        const layout = documents.inspectSheetLayout(ctx, sheet);
        ctx.report("layout", { blockId, overlaps: layout.overlaps.length, outOfBounds: layout.outOfBounds.length, itemCount: layout.items.length });
      },
    });
    const out = await runScript(script, {
      slice: sliceModel(EMPTY_MODEL, script.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "sha256:ground-grid-block-test",
    });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") throw new Error("expected edits");
    const check = checkScriptOutput(EMPTY_MODEL, out, { features: FEATURES, pictures: false });
    expect(check.ok).toBe(true);
    const layout = out.report?.find((r) => r.label === "layout")?.value as { overlaps: number; outOfBounds: number; itemCount: number };
    expect(layout.itemCount).toBeGreaterThan(0);
    expect(layout.overlaps).toBe(0);
    expect(layout.outOfBounds).toBe(0);
  });

  it("runs the shipped ground-grid-ieee80 example cleanly", async () => {
    const out = await runScript(groundGridExample, {
      slice: sliceModel(EMPTY_MODEL, groundGridExample.manifest.reads, [], FEATURES),
      values: {},
      scriptHash: "sha256:ground-grid-example-test",
    });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") throw new Error("expected edits");
    expect(out.steps).toBeGreaterThan(0);
    const check = checkScriptOutput(EMPTY_MODEL, out, { features: FEATURES, pictures: false });
    expect(check.ok).toBe(true);
    const gridReport = out.report?.find((r) => r.label === "IEEE Std 80-2013 grounding grid")?.value as Record<string, unknown>;
    expect(gridReport.status).toBe("PASS");
    expect(gridReport.rgOhm).toBeCloseTo(2.7433, 3);
  });

  it("refuses unknown options on the first line before running any calculation", () => {
    const calc = jest.fn();
    const fakeCtx = {
      edit: () => undefined,
      id: () => "x",
      report: () => undefined,
      calc,
    } as unknown as ScriptContext;
    expect(() =>
      electrical.groundGridIeee80(fakeCtx, { ...PASS_SPEC, bogus_option: 123 } as unknown as GroundGridIeee80Spec),
    ).toThrow(/bogus_option/);
    expect(calc).not.toHaveBeenCalled();

    expect(() =>
      electrical.groundGridIeee80Block({ ...PASS_SPEC, bogus_option: 123 } as unknown as GroundGridIeee80Spec),
    ).toThrow(/bogus_option/);
  });

  it("is discoverable via searchReference for IEEE 80 grounding grid queries", () => {
    for (const q of ["IEEE 80 grounding grid", "touch and step voltage", "Sverak grid resistance", "ground potential rise"]) {
      const names = searchReference(q, 5).map((h) => h.name);
      expect(names.some((n) => n === "electrical.groundGridIeee80" || n === "electrical.groundGridIeee80Block")).toBe(true);
    }
  });
});
