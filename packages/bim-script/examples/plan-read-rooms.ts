// SPDX-License-Identifier: Apache-2.0
/**
 * Read walls and rooms from a linked vector PDF plan, with a confidence report, before anything is placed.
 *
 * A synthetic four-room plan at 1/2" = 1'-0" (one PDF point is 4 in.) is linked to Level 1. It has three planted
 * cases: the south wall's west half is broken for 8 in. with no door, the north wall over room 904 is one line,
 * and room 902 holds a hatched square. documents.readPlan reads it inside a window checked on three grid points.
 * It only reads: each wall candidate says why it was read (paired, gap_closed, single_face, layer_only) and which
 * source segments it came from; the hatch goes in notes with its segment ids.
 *
 * The script then places only paired and gap_closed walls with building.wall, and calls building.spaceInWalls at
 * each room label. Room 904 is open (its north wall is one line, not placed), so its trace is refused and reported,
 * not forced. One table lists each wall, room and note with its reason, its source ids and whether it was placed.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server ("run this script"), or
 * `npm run example -- plan-read-rooms`.
 */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

// Clear of the building in the Showcase demo, and of the A-1260 sheet's own plan.
const BASE_FT = { x: 700, y: 400 };
// Grid A/1 sits 36 pt from the sheet's corner. Plan lines are given in points from there (1 pt = 4 in.).
const O = 36;
const line = (x1: number, y1: number, x2: number, y2: number) => ({ x1: O + x1, y1: O + y1, x2: O + x2, y2: O + y2, layer: "PDF" });
const sheetToModel = (pt: number, baseFt: number) => units.in_(units.ft(baseFt), "mm") + units.in_(units.in(pt * 4), "mm");

const WALLS = [
  // South: both faces broken at 18 to 20 pt (8 in.) with no door.
  line(-1, -1, 18, -1), line(20, -1, 97, -1), line(1, 1, 18, 1), line(20, 1, 47, 1), line(49, 1, 95, 1),
  // West and east.
  line(-1, -1, -1, 73), line(1, 1, 1, 35), line(1, 37, 1, 71),
  line(97, -1, 97, 72), line(95, 1, 95, 35), line(95, 37, 95, 72),
  // North over room 903: two faces. Over room 904: one line on the centreline.
  line(-1, 73, 48, 73), line(1, 71, 47, 71), line(48, 72, 96, 72),
  // Middle walls.
  line(47, 1, 47, 35), line(49, 1, 49, 35), line(47, 37, 47, 71), line(49, 37, 49, 71),
  line(1, 35, 47, 35), line(1, 37, 47, 37), line(49, 35, 95, 35), line(49, 37, 95, 37),
];
// A 4 ft square in room 902, hatched at 45 degrees.
const HATCH = [
  line(76, 4, 88, 4), line(88, 4, 88, 16), line(88, 16, 76, 16), line(76, 16, 76, 4),
  ...[-9, -6, -3, 0, 3, 6, 9].map((c) => line(76 + Math.max(0, c), 4 + Math.max(0, -c), 76 + Math.min(12, 12 + c), 4 + Math.min(12, 12 - c))),
];
const LABELS = [["OFFICE 901", 16, 16], ["OFFICE 902", 52, 30], ["STORE 903", 16, 52], ["STORE 904", 64, 52]] as const;

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["drawing_underlay", "wall"] },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Read a synthetic vector PDF plan, place its paired and gap-closed walls, and trace its rooms." });
    const level = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
    const id = documents.linkCad(ctx, {
      name: "Four rooms (synthetic).pdf", format: "pdf", host: { kind: "level", level }, paperScale: '1/2" = 1\'-0"',
      modelAt: { x: units.ft(BASE_FT.x - O / 3), y: units.ft(BASE_FT.y - O / 3) },
      vectors: {
        layers: [{ name: "PDF" }],
        segments: [...WALLS, ...HATCH],
        texts: LABELS.map(([text, x, y]) => ({ x: O + x, y: O + y, text, height: 1.5, layer: "PDF" })),
      },
    });

    // The window and three grid points, in sheet points and model mm. The third, off the first two's line, checks them.
    const grid = (sx: number, sy: number) => ({ sheet: { x: O + sx, y: O + sy }, modelMm: { x: sheetToModel(sx, BASE_FT.x), y: sheetToModel(sy, BASE_FT.y) } });
    const plan = documents.readPlan(ctx, id, {
      crop: { minX: O - 6, minY: O - 6, maxX: O + 102, maxY: O + 78 },
      controls: [grid(0, 0), grid(96, 0), grid(0, 72)],
      toleranceMm: 2,
    });

    // Place what reads as a wall with both faces (or both faces across a short stated gap). Never a one-line wall.
    const rows: Array<Record<string, string>> = [];
    for (const w of plan.walls) {
      const place = w.confidence === "paired" || w.confidence === "gap_closed";
      const placed = place
        ? building.wall(ctx, {
          level, from: { x: units.mm(w.start.x), y: units.mm(w.start.y) }, to: { x: units.mm(w.end.x), y: units.mm(w.end.y) },
          thickness: units.mm(w.thicknessMm), height: units.ft(9),
        })
        : "";
      rows.push({
        item: w.id, kind: "wall", reason: w.confidence + (w.gapMm !== undefined ? ` (${w.gapMm} mm bridged)` : ""),
        sources: w.segmentIds.join(" "), placed: placed || "not placed: one line, thickness assumed",
      });
    }
    // A room at each label. An open room is refused in words and reported, not forced.
    for (const label of plan.labels) {
      const [, name, number] = /^(.*?)\s*(\d+[A-Z]?)$/.exec(label.text) ?? [label.text, label.text, ""];
      let placed: string;
      try {
        placed = building.spaceInWalls(ctx, { level, inside: { x: units.mm(label.at.x), y: units.mm(label.at.y) }, name: name ?? label.text, ...(number ? { number } : {}) });
      } catch (e) {
        placed = `not placed: ${(e as Error).message}`;
      }
      rows.push({ item: label.text, kind: "room", reason: "drawing label", sources: "drawing text", placed });
    }
    for (const n of plan.notes) rows.push({ item: "note", kind: "not read", reason: n.reason, sources: n.segmentIds.join(" "), placed: "not placed" });

    ctx.report("Plan read", { underlay: id, grid: { mmPerPoint: plan.mmPerPoint, residualsMm: plan.residualsMm }, rows });
    ctx.label("Walls and rooms read from a linked vector PDF plan");
  },
});
