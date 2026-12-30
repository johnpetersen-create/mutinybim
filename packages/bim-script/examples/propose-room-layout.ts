// SPDX-License-Identifier: Apache-2.0
/**
 * Find places for furniture in a room.
 *
 * Builds a 5 m by 4 m office with a door that opens in and a column, then asks
 * for two desks, a cabinet and a table. Each gets a place where nothing stands
 * in the floor it needs. Asking for twelve desks finds none and says what the
 * places tried ran into. A second look, with the pieces placed, keeps them.
 *
 * Run: npm run example -- propose-room-layout
 */
import { building, defineScript, documents, units, type LayoutItemSpec, type LayoutProposalResult } from "@permitzip/bim-script";

const { mm } = units;
// Clear of anything else in the model.
const X = 720_000, Y = 300_000;
const at = (x: number, y: number) => ({ x: mm(X + x), y: mm(Y + y) });
const rect = (x0: number, y0: number, x1: number, y1: number) => [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];
const brief = (r: LayoutProposalResult) => ({ status: r.status, pieces: r.pieces.map((p) => `${p.place.id}: ${p.state}`), items: r.items, problems: r.problems });

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Find places for two desks, a cabinet and a table in an office, and place them." });
    const level = building.level(ctx, { name: "Proposed layout sample", elevation: mm(0) });
    const walls = building.walls(ctx, { level, points: rect(0, 0, 5200, 4200), closed: true, thickness: mm(200), height: mm(2700) });
    building.door(ctx, { wall: walls.element(1), along: mm(1000), width: mm(900), height: mm(2100), mark: "D-1", swing: "inward" });
    building.column(ctx, { level, at: at(3600, 2100), width: mm(300), depth: mm(300), height: mm(2700), mark: "C-1" });
    building.space(ctx, { level, number: "PRO-1", name: "Office", outline: rect(100, 100, 5100, 4100), use: "office_space" });

    // The sizes and clear distances are made up for this sample.
    const desk: LayoutItemSpec = { key: "desk", label: "Desk", count: 2, width: mm(1400), depth: mm(700), height: mm(740), place: "wall", clearFront: mm(900) };
    const items: LayoutItemSpec[] = [
      desk,
      { key: "cabinet", label: "Cabinet", count: 1, width: mm(900), depth: mm(450), height: mm(1200), place: "wall", clearFront: mm(600), category: "casework" },
      { key: "table", label: "Table", count: 1, width: mm(700), depth: mm(700), height: mm(740), place: "open", clearSides: mm(300), clearFront: mm(300) },
    ];
    ctx.report("Twelve desks", brief(building.proposeLayout(ctx, { space: "PRO-1", name: "too-many", items: [{ ...desk, count: 12 }], step: mm(200) })));

    const proposal = building.proposeLayout(ctx, { space: "PRO-1", name: "office-a", items });
    ctx.report("Proposal", brief(proposal));
    for (const piece of proposal.pieces) if (piece.state === "new") building.furniture(ctx, piece.place);

    ctx.report("Run again", brief(building.proposeLayout(ctx, { space: "PRO-1", name: "office-a", items })));
    const plan = documents.planView(ctx, { level, name: "Proposed layout sample plan", scale: 50, discipline: "architecture", crop: { from: at(-300, -300), to: at(5500, 4500) } });
    const sheet = documents.sheet(ctx, { number: "A-1178", name: "PROPOSED LAYOUT", discipline: "architecture" });
    documents.place(ctx, sheet, plan, { x: mm(120), y: mm(140) });
  },
});
