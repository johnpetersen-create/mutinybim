// SPDX-License-Identifier: Apache-2.0
/**
 * Views that frame themselves: a six-storey round frame away from the project
 * origin, its radial grid lines drawn once on Level 1.
 *
 * Neither view is given a crop. The plan of Level 6, where nothing stands yet,
 * is framed to the grid lines and columns that pass through it. The section
 * is framed to the whole height it draws, not the first 30 ft. Then a
 * penthouse is added: a saved crop never moves by itself, so
 * documents.setCrop with fit: true measures the section again.
 */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

const STOREYS = 6;
const STOREY_FT = 13;
const CENTRE = { x: 260, y: 180 };

const at = (radiusFt: number, turn: number) => ({
  x: units.ft(CENTRE.x + radiusFt * Math.cos(turn * 2 * Math.PI)),
  y: units.ft(CENTRE.y + radiusFt * Math.sin(turn * 2 * Math.PI)),
});
const ring = (radiusFt: number) => Array.from({ length: 24 }, (_, i) => at(radiusFt, i / 24));

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["grid", "view"] },
  parameters: {},
  run(ctx) {
    ctx.label("Frame a tall building's plan and section");
    ctx.note({ publicNote: "Synthetic round frame. The plan of an empty level and the section take their crops from what they draw." });
    const levels = Array.from({ length: STOREYS + 1 }, (_, i) =>
      building.level(ctx, { name: i === STOREYS ? "Roof" : `Level ${i + 1}`, elevation: units.ft(i * STOREY_FT) }));
    const [first = "", roof = ""] = [levels[0], levels[STOREYS]];

    for (let i = 0; i < 4; i++) building.grid(ctx, { level: first, label: String(i + 1), from: at(50, i / 8 + 0.5), to: at(50, i / 8) });
    // Columns run past Level 6; its floor isn't modeled yet.
    for (let i = 0; i < 8; i++) building.column(ctx, { level: first, at: at(36, i / 8), height: units.ft(STOREYS * STOREY_FT) });
    levels.forEach((level, i) => {
      if (i !== STOREYS - 1) building.floor(ctx, { level, points: ring(40), thickness: units.in(8) });
    });

    const plan = documents.planView(ctx, { level: `Level ${STOREYS}`, name: "Level 6 Column Plan", scale: 192, discipline: "structure" });
    const section = documents.sectionView(ctx, {
      name: "Building Section",
      // Keep the full height of the section. Only Level 6 plans get the cut marker.
      markerLevelId: levels[STOREYS - 1],
      from: { x: units.ft(CENTRE.x - 55), y: units.ft(CENTRE.y - 10) },
      to: { x: units.ft(CENTRE.x + 55), y: units.ft(CENTRE.y - 10) },
      depth: units.ft(50),
      scale: 192,
    });

    // More is modeled after the section was saved: fit it again.
    for (let i = 0; i < 4; i++) building.column(ctx, { level: roof, at: at(14, i / 4), height: units.ft(12) });
    building.floor(ctx, { level: roof, points: ring(16), thickness: units.in(8), baseOffset: units.ft(12) });
    documents.setCrop(ctx, section, { fit: true });

    const sheet = documents.sheet(ctx, { number: "S-301", name: "COLUMN PLAN AND SECTION", discipline: "structure" });
    documents.place(ctx, sheet, plan, { x: units.mm(230), y: units.mm(280) });
    documents.place(ctx, sheet, section, { x: units.mm(520), y: units.mm(280) });
    ctx.report("Framed the plan and the section to what they draw", { plan, section, sheet, topFt: STOREYS * STOREY_FT + 12 });
  },
});
