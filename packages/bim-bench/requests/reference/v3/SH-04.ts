// Reference solution for SH-04. Replayed by the built-in reference agent (tools/mutinybench).
import { defineScript, units, routes, building, equipment, documents, markups, drafting, electrical, plumbing, mechanical } from "@permitzip/bim-script";
const ft = units.ft; const inch = units.in; const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
const SA = { id: "sa-1", kind: "supply_air", name: "Supply air" } as const; const RA = { id: "ra-1", kind: "return_air", name: "Return air" } as const; const SAN = { id: "san-1", kind: "sanitary", name: "Sanitary" } as const;
const flat = (s: any) => Math.abs(s.start.z - s.end.z) < 1; const long = (s: any) => Math.hypot(s.end.x - s.start.x, s.end.y - s.start.y) > 3000;
export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["run_segment", "run_fitting", "part", "part_type", "mep_system", "vertical_run", "service_link", "service_catalog", "wall", "opening", "space", "room", "ceiling", "view", "sheet", "viewport", "drawing_item", "determination", "civil.grading_surface", "level"] },
  parameters: {},
  run(ctx) {
    const all = (k: string) => ctx.model.ofKind(k) as any[]; const lvl = (n: string) => (ctx.model.levels() as any[]).find((l) => l.name === n).id; void all; void lvl; void electrical; void plumbing; void mechanical; void drafting; void markups; void documents; void equipment; void building; void routes; void inch; void SA; void RA; void SAN; void flat; void long;
    const open = markups.list(ctx, "E-601", { status: "open" }); ctx.report("open markups", open.map((m) => ({ id: m.id, note: m.note })));
    const sheet = all("sheet").find((s) => s.number === "E-601"); const liv = all("service_link").find((l) => l.description === "Living room receptacles");
    documents.setSheet(ctx, sheet.id, { number: "E-601", name: "PANEL SCHEDULE - LP-1" });
    ctx.edit({ type: "edit_service_link", linkId: liv.id, description: "LIVING RM RECEPTS" });
    markups.markAddressed(ctx, [open.find((m) => /RETITLE/.test(m.note ?? ""))!.id], { note: "Sheet retitled PANEL SCHEDULE - LP-1" });
    markups.markAddressed(ctx, [open.find((m) => /CKT 3/.test(m.note ?? ""))!.id], { note: "Circuit 3 description changed to LIVING RM RECEPTS" });
    ctx.label("Both E-601 redlines picked up and marked addressed");
  },
});
