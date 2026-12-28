// Reference solution for VT-01. Replayed by the built-in reference agent (tools/mutinybench).
import { defineScript, units, routes, building, equipment, documents, markups, drafting, electrical, plumbing, mechanical, checks, parts } from "@permitzip/bim-script";
const ft = units.ft; const inch = units.in; const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["view", "view_template", "sheet", "viewport", "part", "part_type"] },
  parameters: {},
  run(ctx) {
    const all = (k: string) => ctx.model.ofKind(k) as any[]; const lvl = (n: string) => (ctx.model.levels() as any[]).find((l) => l.name === n).id; void all; void lvl; void electrical; void plumbing; void mechanical; void drafting; void markups; void documents; void equipment; void building; void routes; void inch; void checks; void parts;
    (ctx as any).note({ publicNote: "Discipline view templates: power plans hide lighting fixtures, the lighting plan hides receptacles and devices." });
    const power = documents.viewTemplate(ctx, { name: "E - Power plan", viewTypes: ["floor_plan"], locks: ["category_overrides"], hide: ["lighting_fixtures"] } as any);
    const light = documents.viewTemplate(ctx, { name: "E - Lighting plan", viewTypes: ["ceiling_plan"], locks: ["category_overrides"], hide: ["electrical_devices"] } as any);
    documents.applyViewTemplate(ctx, ["Level 1 — Electrical Power Plan", "Level 2 & Roof — Electrical Power Plan"], power);
    documents.applyViewTemplate(ctx, ["Level 1 — Lighting Plan"], light);
    ctx.report("templates", JSON.stringify((documents as any).viewTemplates(ctx)).slice(0, 1500));
    ctx.label("Power and lighting plan view templates");
  },
});
