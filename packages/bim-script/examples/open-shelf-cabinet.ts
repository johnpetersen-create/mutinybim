// SPDX-License-Identifier: Apache-2.0
/**
 * Editable open-shelf cabinet with a geometry-backed panel receipt.
 *
 * Places two copies of the built-in parametric two-bay open-shelf cabinet
 * (`builtin:open-shelf-cabinet@1`, ten named rectangular board solids S1, S2,
 * T1, B1, D1, F1–F4, K1): CAB-1 (editable) and CAB-2 (rotated 30° control).
 * Resizes CAB-1's width from 1200 mm to 1500 mm through `set_parameters`
 * (`scope: "instance"`), leaving CAB-2 untouched.
 *
 * `parts.solids` derives every board's length, width, thickness and stock-area
 * total independently from the resolved solid geometry in each cabinet's local
 * frame, verifies zero pairwise solid overlaps, and stays invariant when a
 * cabinet is rotated in plan. Places native plan, front elevation and locked
 * isometric views alongside the geometry-backed panel receipt on one sheet.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- open-shelf-cabinet`.
 */
import { building, defineScript, documents, drafting, equipment, parts, units } from "@permitzip/bim-script";

const { mm } = units;
// Keep the example clear of the Showcase campus.
const originMm = { x: 1_210_000, y: 1_210_000 };
const at = (x: number, y: number) => ({ x: mm(originMm.x + x), y: mm(originMm.y + y) });

function formatPanelTable(label: string, receipt: ReturnType<typeof parts.solids>): string {
  const rows = receipt.solids.map((s) => {
    const l = s.length ? Math.round(units.in_(s.length, "mm") * 10) / 10 : 0;
    const w = s.width ? Math.round(units.in_(s.width, "mm") * 10) / 10 : 0;
    const t = s.thickness ? Math.round(units.in_(s.thickness, "mm") * 10) / 10 : 0;
    return `${s.id}  ${l} x ${w} x ${t} mm  (${(s.faceAreaM2 ?? 0).toFixed(6)} m2)`;
  });
  const totals = receipt.byThickness
    .map((g) => `${Math.round(units.in_(g.thickness, "mm"))} mm stock: ${g.count} boards, ${g.areaM2.toFixed(6)} m2`)
    .join("; ");
  return [
    `${label} (${receipt.mark}, ${receipt.solids.length} boards, ${receipt.overlaps.length} overlaps)`,
    ...rows,
    `Totals (before kerf/nesting): ${totals}`,
  ].join("\n");
}

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["part", "part_type", "view", "sheet", "viewport"] },
  parameters: {
    widthMm: { type: "number", label: "Resized CAB-1 width (mm)", min: 60, max: 3000, default: 1500 },
  },
  run(ctx, { widthMm }) {
    const level = building.level(ctx, { name: "Cabinet shop level", elevation: mm(0) });
    const typeId = "builtin:open-shelf-cabinet@1";

    const cab1 = equipment.place(ctx, { level, type: typeId, at: at(0, 0), mark: "CAB-1" });
    const cab2 = equipment.place(ctx, { level, type: typeId, at: at(0, 2600), rotationDeg: 30, mark: "CAB-2" });

    const before = parts.solids(ctx, cab1.id);
    ctx.edit({ type: "set_parameters", id: cab1.id, scope: "instance", values: { width: widthMm } });
    const after = parts.solids(ctx, cab1.id);
    const control = parts.solids(ctx, cab2.id);

    // Native plan, front elevation (looking at +x front face from east toward west) and locked isometric.
    const plan = documents.planView(ctx, {
      level,
      name: "Example open-shelf cabinets — Plan",
      discipline: "architecture",
      scale: 20,
      crop: { from: at(-800, -1200), to: at(800, 3800) },
    });
    const elevation = documents.elevationView(ctx, {
      name: "Example CAB-1 — Front elevation",
      from: at(900, -1200),
      to: at(900, 1200),
      direction: 1,
      depth: mm(1600),
      crop: { from: { x: mm(0), y: mm(-100) }, to: { x: mm(2400), y: mm(1200) } },
      scale: 20,
    });
    const iso = documents.view3d(ctx, {
      name: "Example CAB-1 — Locked isometric",
      lookFrom: "south_east",
      projection: "orthographic",
      cropBox: { center: { ...at(0, 0), z: mm(450) }, halfSize: { x: mm(600), y: mm(1000), z: mm(600) } },
    });
    documents.setView(ctx, iso, { scale: 20, locked: true });

    const sheet = documents.sheet(ctx, { number: "A-915", name: "Open-shelf cabinet & panel receipt" });
    documents.place(ctx, sheet, plan, { x: mm(190), y: mm(220) }, 20);
    documents.place(ctx, sheet, elevation, { x: mm(430), y: mm(210) }, 20);
    documents.place(ctx, sheet, iso, { x: mm(660), y: mm(210) }, 20);

    drafting.note(ctx, {
      view: sheet,
      at: { x: mm(80), y: mm(395) },
      width: mm(300),
      text: formatPanelTable("BEFORE RESIZE (1200 mm, snapshot)", before),
    });
    const panels = documents.formSchedule(ctx, { kind: "architecture.cabinet_panels", element: cab1.id, name: "CAB-1 — Current boards" });
    documents.place(ctx, sheet, panels, { x: mm(555), y: mm(449) });
    documents.renderSheet(ctx, sheet, { label: "Open-shelf cabinet plan, elevation, locked isometric and panel receipt", maxPx: 1600 });

    ctx.report("CAB-1 panel receipt", {
      partId: cab1.id,
      before: {
        boards: before.solids.map((s) => ({
          id: s.id,
          l: s.length ? units.in_(s.length, "mm") : null,
          w: s.width ? units.in_(s.width, "mm") : null,
          t: s.thickness ? units.in_(s.thickness, "mm") : null,
        })),
        byThickness: before.byThickness.map((g) => ({ thicknessMm: units.in_(g.thickness, "mm"), count: g.count, areaM2: g.areaM2 })),
        overlaps: before.overlaps.length,
      },
      after: {
        boards: after.solids.map((s) => ({
          id: s.id,
          l: s.length ? units.in_(s.length, "mm") : null,
          w: s.width ? units.in_(s.width, "mm") : null,
          t: s.thickness ? units.in_(s.thickness, "mm") : null,
        })),
        byThickness: after.byThickness.map((g) => ({ thicknessMm: units.in_(g.thickness, "mm"), count: g.count, areaM2: g.areaM2 })),
        overlaps: after.overlaps.length,
      },
      controlUntouched: {
        partId: cab2.id,
        rotationDeg: control.rotationDeg,
        byThickness: control.byThickness.map((g) => ({ thicknessMm: units.in_(g.thickness, "mm"), count: g.count, areaM2: g.areaM2 })),
        overlaps: control.overlaps.length,
      },
    });
    ctx.note({ publicNote: `Placed two open-shelf cabinets (CAB-1 resized to ${widthMm} mm, CAB-2 rotated 30° control) with geometry-backed panel receipts on sheet A-915.` });
    ctx.label(`Open-shelf cabinet: resize CAB-1 to ${widthMm} mm and check panel receipt`);
  },
});
