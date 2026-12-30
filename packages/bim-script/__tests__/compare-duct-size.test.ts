/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { defineScript, mechanical, runScript, sliceModel, type ScriptContext, routes, units } from "@permitzip/bim-script";
import { asRevision, builtinPartType, DEFAULT_SETTINGS, executeCommand, type Command, type ModelState } from "@permitzip/bim-kernel";
import { SERVER_FEATURES } from "@permitzip/bim-sync";

installFirstPartyAddOns();

it("compare-duct-size leaves the preview empty", async () => {
  const model = createShowcaseDemoModel("compare-duct-size");
  const script = defineScript({
    kind: "route", reads: { all: true }, parameters: {},
    run(ctx: ScriptContext) {
      const id = "m404-future-s1";
      const result = mechanical.compareDuctSize(ctx, id, routes.round(units.in(8)));
      expect(result.cfm).toBe(400);
      expect(result.basis.airflow).toBe("carried");
      // Circular area in ft². Reducing 10 to 8 inches increases speed by (10/8)².
      expect(result.drawn.velocityFpm).toBeCloseTo(400 / (Math.PI * (5 / 12) ** 2), 0);
      expect(result.alternative.velocityFpm / result.drawn.velocityFpm).toBeCloseTo(1.5625, 4);
      expect(result.alternative.margin.frictionInPer100Ft).toBeLessThan(0);
      expect(result.alternative.withinCriteria).toBe(false);
      const wide = mechanical.compareDuctSize(ctx, id, routes.rect(units.in(40), units.in(6)));
      expect(wide.alternative.margin.aspectRatio).toBeLessThan(0);
      expect(wide.alternative.withinCriteria).toBe(false);
      expect(() => mechanical.compareDuctSize(ctx, "m404-s-101", routes.round(units.in(8)))).toThrow();
      ctx.report("Review", "Read only");
    },
  });
  const result = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "compare-duct-size" });
  expect(result).toMatchObject({ kind: "edits", batches: [] });
}, 90000);

it("distinguishes flexible duct from an equal rigid size at the friction limit", async () => {
  const diffuser = builtinPartType("builtin:supply-diffuser-24@1");
  if (!diffuser) throw new Error("Missing diffuser");
  let model: ModelState = { modelId: "trial", revision: asRevision(0), elements: {}, settings: DEFAULT_SETTINGS, connections: [] };
  const apply = (cmd: Command) => {
    const result = executeCommand(model, cmd);
    if (!result.ok) throw new Error(result.error.message);
    model = result.model;
  };
  apply({ type: "create_level", levelId: "L", name: "Main", elevationMm: 0 });
  const ft = 304.8;
  const duct = { type: "route_run", levelId: "L", domain: "duct", size: { shape: "round", diameter: 8 * 25.4 },
    elevationMm: 11 * ft, system: { id: "sys", kind: "supply_air", name: "Supply" } } as const;
  apply({ type: "place_part", partId: "sd", typeId: "builtin:supply-diffuser-24@1", partType: diffuser.definition,
    levelId: "L", position: { x: 20 * ft, y: 0 }, offsetMm: 9 * ft, values: { airflow: 200 } });
  apply({ ...duct, idPrefix: "branch", points: [{ x: 10 * ft, y: 0 }, { x: 17 * ft, y: 0 }] });
  apply({ type: "route_flex", segmentId: "flex", from: { elementId: "branch-s1", port: "end" }, to: { partId: "sd", connectorId: "neck" } });
  expect(model.elements.flex).toMatchObject({ kind: "run_segment", flow: 200 });
  const script = defineScript({
    kind: "route", reads: { all: true }, parameters: {},
    run(ctx: ScriptContext) {
      const rigid = mechanical.compareDuctSize(ctx, "branch-s1", routes.round(units.in(8)));
      const flex = mechanical.compareDuctSize(ctx, "flex", routes.round(units.in(8)));
      // At 200 CFM, 20 °C and sea level, Colebrook for 0.09 mm vs 3 mm surfaces.
      expect(rigid.method).toContain("(colebrook)");
      expect(flex.method).toContain("(colebrook)");
      expect(rigid.drawn.frictionInPer100Ft).toBeCloseTo(0.071832, 5);
      expect(rigid.drawn.withinCriteria).toBe(true);
      expect(flex.drawn.frictionInPer100Ft).toBeCloseTo(0.137024, 5);
      expect(flex.alternative.margin.frictionInPer100Ft).toBeCloseTo(-0.057024, 5);
      expect(flex.alternative.withinCriteria).toBe(false);
      expect(flex.basis.material).toBe("segment");
      ctx.report("Check", "Read only");
    },
  });
  const result = await runScript(script, {
    slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "duct-pressure",
  });
  expect(result).toMatchObject({ kind: "edits", steps: 0, batches: [] });

  apply({ type: "set_system_design", systemId: "sys", design: { frictionMethod: "altshul_tsal" } });
  const trial = defineScript({
    kind: "route", reads: { all: true }, parameters: {},
    run(ctx: ScriptContext) {
      const rigid = mechanical.compareDuctSize(ctx, "branch-s1", routes.round(units.in(10)));
      const flex = mechanical.compareDuctSize(ctx, "flex", routes.round(units.in(10)));
      expect(rigid.method).toContain("(altshul_tsal)");
      expect(flex.method).toContain("(altshul_tsal)");
      // At 200 CFM, Re ≈ 39,274 (8 in) and 31,419 (10 in). Darcy loss
      // with f = 0.11 (roughness / diameter + 68 / Re)^0.25, in. w.g. / 100 ft.
      expect(rigid.drawn.frictionInPer100Ft).toBeCloseTo(0.072958, 5);
      expect(rigid.alternative.frictionInPer100Ft).toBeCloseTo(0.024802, 5);
      expect(flex.drawn.frictionInPer100Ft).toBeCloseTo(0.121082, 5);
      expect(flex.alternative.frictionInPer100Ft).toBeCloseTo(0.038066, 5);
      ctx.report("Check", "Read only");
    },
  });
  const checked = await runScript(trial, {
    slice: sliceModel(model, trial.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "duct-altshul",
  });
  expect(checked).toMatchObject({ kind: "edits", steps: 0, batches: [] });
});
