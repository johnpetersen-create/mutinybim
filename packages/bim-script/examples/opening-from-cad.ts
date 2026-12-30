// SPDX-License-Identifier: Apache-2.0
/**
 * Place a wall opening from one line of a linked DXF.
 *
 * Links a small synthetic architect's plan (in millimetres) on its own level, away from any building, with the wall
 * on layer A-WALL and the opening drawn as a short line on layer A-OPENING along the wall's centreline. Models the
 * wall, then asks documents.openingFromCad for an opening from that one line: the line gives the width and centre,
 * the script gives the height and sill. Two controls show what is refused and why: a wall face line (not an opening
 * layer) and a short arc drawn on A-OPENING (a chain of lines, not one straight line). Nothing is placed for them.
 *
 * Run it: `npm run example -- opening-from-cad`.
 */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

// Where the drawing's 0,0 lands in the model: well away from the Showcase campus.
const AT = { x: -300_000, y: 760_000 };
const OPENING_LINE = { from: { x: 2400, y: 0 }, to: { x: 3500, y: 0 } };
// A short arc on A-OPENING, stored as four chords joined end to end.
const arcPoint = (i: number) => ({ x: Math.round(4500 + 300 * Math.cos(Math.PI * i / 4)), y: Math.round(300 * Math.sin(Math.PI * i / 4)) });
const arc = [0, 1, 2, 3].map((i) => ({ from: arcPoint(i), to: arcPoint(i + 1) }));

export default defineScript({
  kind: "layout",
  parameters: {},
  reads: { levels: true, kinds: ["wall", "opening", "drawing_underlay"] },
  notes: { publicNote: "Place one wall opening from a line on the A-OPENING layer of a linked synthetic DXF, and show two lines it refuses." },
  run(ctx) {
    const level = building.level(ctx, { name: "DXF opening example", elevation: units.mm(0) });
    const drawing = documents.linkCad(ctx, {
      name: "A-201_Level_2_synthetic.dxf", format: "dxf", host: { kind: "level", level }, cadUnit: "mm",
      modelAt: { x: units.mm(AT.x), y: units.mm(AT.y) },
      vectors: {
        unit: "mm",
        layers: [{ name: "A-WALL" }, { name: "A-OPENING" }],
        segments: [
          { x1: 0, y1: -100, x2: 6000, y2: -100, layer: "A-WALL" },
          { x1: 0, y1: 100, x2: 6000, y2: 100, layer: "A-WALL" },
          { x1: OPENING_LINE.from.x, y1: 0, x2: OPENING_LINE.to.x, y2: 0, layer: "A-OPENING" },
          ...arc.map(({ from, to }) => ({ x1: from.x, y1: from.y, x2: to.x, y2: to.y, layer: "A-OPENING" })),
        ],
      },
    });
    const wall = building.wall(ctx, {
      level, from: { x: units.mm(AT.x), y: units.mm(AT.y) }, to: { x: units.mm(AT.x + 6000), y: units.mm(AT.y) },
      height: units.mm(3000), thickness: units.mm(200),
    });
    const common = { underlay: drawing, wall, openingLayers: ["A-OPENING"], height: units.mm(1100), sill: units.mm(300) };
    const placed = documents.openingFromCad(ctx, { ...common, line: OPENING_LINE, id: "dxf-opening-example", mark: "OP-1" });
    ctx.report("Opening from the A-OPENING line", placed.status === "staged"
      ? { opening: placed.openingId, layer: placed.layer, alongMm: units.in_(placed.along, "mm"), widthMm: units.in_(placed.width, "mm") }
      : placed);
    const face = documents.openingFromCad(ctx, { ...common, line: { from: { x: 0, y: 100 }, to: { x: 6000, y: 100 } } });
    const curve = documents.openingFromCad(ctx, { ...common, line: { from: arcPoint(1), to: arcPoint(2) } });
    ctx.report("Refused, nothing placed", { wallFace: face, arc: curve });
    ctx.label(placed.status === "staged" ? "Place one wall opening from a linked DXF line" : `Opening not placed: ${placed.reason}`);
  },
});
