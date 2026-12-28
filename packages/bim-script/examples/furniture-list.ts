// SPDX-License-Identifier: Apache-2.0
/**
 * Check a furniture schedule and a supplier's list against what is placed.
 *
 * Builds a meeting room with a table, chairs of one type and two cabinets, and
 * a furniture schedule that prints only marked pieces. Then it compares the
 * model with a made-up supplier's list: one chair is missing, one cabinet has
 * no mark so the schedule leaves it out, and two chairs stand on one spot. It
 * fixes those and compares again. Sheet A-1157 shows the schedule beside a
 * live block of the check.
 *
 * Run: npm run example -- furniture-list
 */
import { building, defineScript, documents, units, type FurnitureListResult } from "@permitzip/bim-script";

const { mm } = units;
// Clear of anything else in the model.
const X = 700_000, Y = 320_000;
const at = (x: number, y: number) => ({ x: mm(X + x), y: mm(Y + y) });
const brief = (r: FurnitureListResult) => ({ pieces: r.quantity, toSortOut: r.problems.map((p) => p.message) });

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Check a furniture schedule and a supplier's list against the pieces placed." });
    const level = building.level(ctx, { name: "Furniture list sample", elevation: mm(0) });
    const space = building.space(ctx, { level, number: "FUR-1", name: "Meeting", outline: [at(0, 0), at(6000, 0), at(6000, 4000), at(0, 4000)] });
    const type = (typeId: string, name: string, manufacturer: string, model: string) => ctx.edit({ type: "create_element_type", typeId, name, forKinds: ["component"], values: { manufacturer, model } });
    type("fur-table", "Meeting table", "Sample Co.", "T200");
    type("fur-chair", "Meeting chair", "Sample Co.", "C100");
    type("fur-cabinet", "Storage cabinet", "Example Works", "S45");
    const piece = (id: string, label: string, mark: string | null, typeId: string, x: number, y: number, w: number, d: number, h: number) =>
      building.furniture(ctx, { id, level, label, typeId, at: at(x, y), width: mm(w), depth: mm(d), height: mm(h), ...(mark ? { values: { mark } } : {}) });
    piece("fur-t1", "Meeting table", "T-1", "fur-table", 3000, 2000, 2400, 1100, 740);
    piece("fur-c1", "Meeting chair", "C-1", "fur-chair", 2400, 1100, 500, 500, 820);
    piece("fur-c2", "Meeting chair", "C-1", "fur-chair", 3600, 1100, 500, 500, 820);
    piece("fur-c3", "Meeting chair", "C-1", "fur-chair", 3600, 1100, 500, 500, 820);
    piece("fur-s1", "Storage cabinet", "S-1", "fur-cabinet", 700, 3700, 900, 450, 1100);
    piece("fur-s2", "Storage cabinet", null, "fur-cabinet", 1700, 3700, 900, 450, 1100);

    const schedule = documents.schedule(ctx, {
      name: "Meeting room furniture", classes: ["arch.component"], columns: ["mark", "type", "count"], itemize: false, groups: ["mark"], showAutoCount: false,
      filters: [{ path: "mark", op: "in", value: ["T-1", "C-1", "S-1"] }],
    });
    // A made-up supplier's list.
    const expected = [{ mark: "T-1", quantity: 1, product: "Sample Co. T200" }, { mark: "C-1", quantity: 4, product: "Sample Co. C100" }, { mark: "S-1", quantity: 2, product: "Example Works S45" }];
    const before = building.furnitureList(ctx, { rooms: [space], expected, schedule });
    ctx.report("Before", brief(before));

    // Move the doubled chair to its own place, add the missing one, and mark the cabinet.
    ctx.edit({ type: "move_elements", ids: ["fur-c3"], delta: { x: -1200, y: 1800 } });
    piece("fur-c4", "Meeting chair", "C-1", "fur-chair", 3600, 2900, 500, 500, 820);
    ctx.edit({ type: "set_element_values", elementIds: ["fur-s2"], values: { mark: "S-1" } });
    const after = building.furnitureList(ctx, { rooms: [space], expected, schedule });
    ctx.report("After", brief(after));

    const sheet = documents.sheet(ctx, { number: "A-1157", name: "FURNITURE CHECK", discipline: "architecture" });
    documents.place(ctx, sheet, schedule, { x: mm(90), y: mm(60) });
    documents.placeCalcBlock(ctx, sheet, "architecture.furniture_list", { x: mm(182), y: mm(20) }, {
      title: "FURNITURE CHECK", options: { spaceIds: space, expected: expected.map((l) => `${l.mark} = ${l.quantity} = ${l.product}`).join("; ") },
    });
  },
});
