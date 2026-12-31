/** @jest-environment node */
import { DEFAULT_SETTINGS, VIEW_REFERENCE_LABELS_FEATURE, VIEW_SHOW_ONLY_FEATURE, VIEW_TEMPLATES_FEATURE, planCommit, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { defineScript, documents, runScript, sliceModel, type ScriptContext } from "../src";

function oneLevel(): ModelState {
  const base: ModelState = { modelId: "show-only-script", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const d = withUpgradePolicy(() => true, () => planCommit(base, [], {
    idempotencyKey: "level", baseRevision: base.revision, actor: { id: "avery", name: "Avery", kind: "human" },
    command: { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
  }, () => "2026-12-29T00:00:00.000Z"));
  if (!d.ok) throw new Error(d.error.message);
  return d.model;
}

async function reported(run: (ctx: ScriptContext) => unknown): Promise<unknown> {
  const def = defineScript({ kind: "layout", reads: { levels: true, kinds: ["view", "view_template"] }, parameters: {}, run: (ctx) => ctx.report("result", run(ctx) as never) });
  const out = await runScript(def, { slice: sliceModel(oneLevel(), def.manifest.reads, [], [VIEW_REFERENCE_LABELS_FEATURE, VIEW_SHOW_ONLY_FEATURE, VIEW_TEMPLATES_FEATURE]), values: {}, scriptHash: "show-only" });
  if (out.kind !== "edits") throw new Error(out.kind);
  return out.report?.find((r) => r.label === "result")?.value;
}

describe("showOnly on a view", () => {
  it("is set on a new plan and on an existing view, and [] shows everything again", async () => {
    expect(await reported((ctx) => {
      const shown = (view: string) => documents.viewSettings(ctx, view).showOnly;
      const plan = documents.planView(ctx, { level: "Level 1", name: "Plumbing only", showOnly: ["plumbing"] });
      const first = shown(plan);
      documents.setView(ctx, plan, { showOnly: ["mechanical", "electrical"] });
      const second = shown(plan);
      documents.setView(ctx, plan, { showOnly: [] });
      const model = documents.view3d(ctx, { name: "Model", lookFrom: "south_west" });
      documents.setView(ctx, model, { showOnly: ["plumbing"] });
      return [first, second, shown(plan), shown(model)];
    })).toEqual([["plumbing"], ["mechanical", "electrical"], null, ["plumbing"]]);
  });

  it("comes from the template that locks the discipline, everything included", async () => {
    expect(await reported((ctx) => ["plumbing", "all"].map((id) => {
      const viewTemplate = documents.viewTemplate(ctx, { name: `Template ${id}`, viewTypes: ["floor_plan"], locks: ["discipline"], showOnly: [id] });
      const plan = documents.planView(ctx, { level: "Level 1", name: `Plan ${id}`, viewTemplate, showOnly: ["electrical"] });
      return documents.viewSettings(ctx, plan).showOnly;
    }))).toEqual([["plumbing"], null]);
  });

  it("goes with showUnidentified, on a new plan, an existing view and a template", async () => {
    expect(await reported((ctx) => {
      const shown = (view: string) => documents.viewSettings(ctx, view).showUnidentified;
      const plan = documents.planView(ctx, { level: "Level 1", name: "Plumbing only", showOnly: ["plumbing"], showUnidentified: false });
      const ceiling = documents.ceilingView(ctx, { level: "Level 1", name: "Ceiling", showOnly: ["plumbing"] });
      const first = [shown(plan), shown(ceiling)];
      documents.setView(ctx, plan, { showUnidentified: true });
      documents.setView(ctx, ceiling, { showUnidentified: false });
      const second = [shown(plan), shown(ceiling)];
      const viewTemplate = documents.viewTemplate(ctx, { name: "Pipes", viewTypes: ["floor_plan"], locks: ["discipline"], showOnly: ["plumbing"], showUnidentified: false });
      return [first, second, shown(documents.planView(ctx, { level: "Level 1", name: "From a template", viewTemplate }))];
    })).toEqual([[false, true], [true, false], false]);
  });

  it("goes with referenceLabels, each set and cleared by itself, on a new plan, an existing view and a template", async () => {
    expect(await reported((ctx) => {
      const both = (view: string) => { const { showOnly, referenceLabels } = documents.viewSettings(ctx, view); return [showOnly, referenceLabels]; };
      const plan = documents.planView(ctx, { level: "Level 1", name: "Mechanical", discipline: "mechanical", showOnly: ["mechanical", "structure"], referenceLabels: ["structure"] });
      const seen = [both(plan)];
      documents.setView(ctx, plan, { referenceLabels: null });
      seen.push(both(plan));
      documents.setView(ctx, plan, { showOnly: [], referenceLabels: [] });
      seen.push(both(plan));
      const viewTemplate = documents.viewTemplate(ctx, { name: "Ducts", viewTypes: ["floor_plan"], locks: ["discipline"], showOnly: ["mechanical"], referenceLabels: ["all"] });
      return [...seen, both(documents.planView(ctx, { level: "Level 1", name: "From a template", viewTemplate }))];
    })).toEqual([[["mechanical", "structure"], ["structure"]], [["mechanical", "structure"], null], [null, []], [["mechanical"], ["all"]]]);
  });

  it("refuses a discipline the model doesn't have", async () => {
    await expect(reported((ctx) => documents.planView(ctx, { level: "Level 1", name: "Typo", showOnly: ["plumming"] }))).rejects.toThrow(/plumming/);
  });
});
