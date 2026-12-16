// SPDX-License-Identifier: Apache-2.0
/**
 * Check rule settings kept with the model: list the rules, then set one for the project.
 * Two rooms print their labels on the same spot, which the documents check reports as a
 * warning. The project decides that is an error on its sheets, and loosens one tolerance.
 * The change is one staged edit: nothing is saved until the person approves the preview.
 */
import { building, checks, defineScript, documents, units } from "@permitzip/bim-script";

const RULE = "labels-collide-on-sheet";

const square = (x: number, y: number, w: number) => [
  { x: units.ft(x), y: units.ft(y) }, { x: units.ft(x + w), y: units.ft(y) },
  { x: units.ft(x + w), y: units.ft(y + w) }, { x: units.ft(x), y: units.ft(y + w) },
];

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.label("Set a check rule's severity and a parameter for this project");
    ctx.note({ publicNote: "Label collisions become errors on this project, and the equipment drift check allows 2%. Both are kept in the model, so every check of it agrees." });
    const level = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
    // Room numbers of their own, so it also runs on a model that already has rooms (the Showcase).
    building.space(ctx, { level, number: "R-901", name: "Office", outline: square(2, 2, 12) });
    building.space(ctx, { level, number: "R-902", name: "Storage", outline: square(6, 6, 4) });
    const plan = documents.planView(ctx, { level, name: "Level 1 - Rule Settings Plan", scale: 48 });
    const sheet = documents.sheet(ctx, { number: "G-993", name: "CHECK RULE SETTINGS SAMPLE", discipline: "general" });
    documents.place(ctx, sheet, plan, { x: units.mm(300), y: units.mm(250) });

    // Compare the same sample sheet twice. Existing sheets can have their own label collisions.
    const severities = () => [...new Set(checks.clashes(ctx, { ruleset: "documents", ids: [sheet], onlyRules: [RULE], maxFindings: 100 }).filter((f) => f.rule === RULE).map((f) => f.severity))];
    const before = severities();

    const set = checks.configureRules(ctx, {
      layer: "project",
      rules: {
        [RULE]: { severity: "error" },
        "equipment-requirements-drift": { params: { numericRelativeTolerance: 0.02 } },
      },
      note: "Sample project standard",
    });

    ctx.report("Label collisions before and after the project's setting", { before, after: severities() });
    ctx.report("Rules the project changed", set.rules.map((r) => ({
      id: r.id,
      pack: r.pack,
      defaultSeverity: r.defaultSeverity,
      severity: r.severity,
      setBy: r.setBy,
      parameters: r.parameters.filter((p) => p.overridden).map((p) => ({ name: p.name, default: p.default, value: p.value, unit: p.unit })),
    })));
    ctx.report("Rules with stored settings", checks.rules(ctx, { changedOnly: true }).map((r) => r.id));
  },
});
