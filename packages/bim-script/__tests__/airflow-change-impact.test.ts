/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { defineScript, mechanical, runScript, sliceModel, type ScriptContext } from "@permitzip/bim-script";
import { asRevision, builtinPartType, DEFAULT_SETTINGS, executeCommand, type Command, type ModelState } from "@permitzip/bim-kernel";
import { SERVER_FEATURES } from "@permitzip/bim-sync";

installFirstPartyAddOns();

it("airflow-change-impact leaves the preview empty", async () => {
  const model = createShowcaseDemoModel("airflow-change-impact");
  const script = defineScript({
    kind: "route", reads: { all: true, calc: ["mech.pressurization", "mech.duct_system_pressure"] }, parameters: {},
    run(ctx: ScriptContext) {
      const change = { system: "sys-m404-sa", terminals: [{ id: "m404-s-101", cfm: 750 }] };
      ctx.history.begin();
      const impact = mechanical.previewAirflowChange(ctx, change);
      expect(impact.changed).toContainEqual(expect.objectContaining({ beforeCfm: 800, afterCfm: 950 }));
      expect(impact.changed.every((row) => row.afterCfm - row.beforeCfm === 150)).toBe(true);
      expect(impact.after.requiredEspInWc).toBeGreaterThan(impact.before.requiredEspInWc ?? 0);
      expect(() => mechanical.previewAirflowChange(ctx, { ...change, system: "sys-m404-future" })).toThrow(/must be connected/);
      expect(mechanical.airBalance(ctx, { system: change.system }).pressure).toEqual(impact.before);
      ctx.history.undo();
      ctx.report("Review", "Read only");
    },
  });
  const result = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "airflow-change-impact" });
  expect(result).toMatchObject({ kind: "edits", batches: [] });
}, 90000);

it("refuses an isolated terminal on the same system and restores the caller trial", async () => {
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
  // Pressure is anchored on this separate run, under the very same system ID.
  apply({ ...duct, idPrefix: "anchor", points: [{ x: 0, y: 0 }, { x: 0, y: 10 * ft }] });
  apply({ type: "create_load_point", points: [{ hostId: "anchor-s1", port: "end", mark: "Future", values: { cfm: 400 } }] });
  apply({ type: "place_part", partId: "sd", typeId: "builtin:supply-diffuser-24@1", partType: diffuser.definition,
    levelId: "L", position: { x: 20 * ft, y: 0 }, offsetMm: 9 * ft, values: { airflow: 200 } });
  apply({ ...duct, idPrefix: "branch", points: [{ x: 10 * ft, y: 0 }, { x: 17 * ft, y: 0 }] });
  apply({ type: "route_flex", segmentId: "flex", from: { elementId: "branch-s1", port: "end" }, to: { partId: "sd", connectorId: "neck" } });
  expect(model.elements.flex).toMatchObject({ kind: "run_segment", flow: 200 });
  const script = defineScript({
    kind: "route", reads: { all: true, calc: ["mech.pressurization", "mech.duct_system_pressure"] }, parameters: {},
    run(ctx: ScriptContext) {
      ctx.history.begin();
      mechanical.setTerminalAirflow(ctx, { terminals: [{ id: "sd", cfm: 210 }] });
      const change = { system: "sys", terminals: [{ id: "sd", cfm: 250 }] };
      expect(() => mechanical.previewAirflowChange(ctx, change)).toThrow(/outside the connected run/);
      const typo = { ...change, terminals: [{ id: "sd", cfm: 250, prot: "neck" }] };
      expect(() => mechanical.previewAirflowChange(ctx, typo)).toThrow(/terminals\[0\].*"prot".*"port"/);
      expect(ctx.model.get("flex")).toMatchObject({ flow: 210 });
      ctx.history.undo();
      expect(ctx.model.get("flex")).toMatchObject({ flow: 200 });
      ctx.report("Check", "Read only");
    },
  });
  const result = await runScript(script, {
    slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "duct-pressure",
  });
  expect(result).toMatchObject({ kind: "edits", steps: 0, batches: [] });
});
