// SPDX-License-Identifier: Apache-2.0
/**
 * Print a room's name and number on one line.
 *
 * A plan labels each room with its name and, under it, its number. Set
 * `roomLabelFormat` on the view to change that in this view only:
 *
 * - "two_lines" is the default;
 * - "one_line" prints `OFFICE 101`;
 * - "name_only" and "number_only" print one of the two.
 *
 * The room keeps its own name and number, and a tag somebody placed keeps its
 * own format. A room with no number prints its name alone on one line, and
 * nothing at all under "number_only". A view template that locks
 * `annotations` can carry the format.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- room-labels-on-one-line`.
 */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

const { ft, mm } = units;
// Clear of the building in the Showcase demo.
const at = (x: number, y: number) => ({ x: ft(1800 + x), y: ft(1700 + y) });
const crop = { from: at(-2, -2), to: at(32, 14) };

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Label rooms on one line, by name only and by number only." },
  reads: { levels: true },
  parameters: { sheet: { type: "text", label: "Sheet number", default: "A-952" } },
  run(ctx, params) {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    building.space(ctx, { level, number: "101", name: "Office", outline: [at(0, 0), at(15, 0), at(15, 12), at(0, 12)] });
    building.space(ctx, { level, number: "102", name: "Meeting room", outline: [at(15, 0), at(30, 0), at(30, 12), at(15, 12)] });

    const plan = (name: string) => documents.planView(ctx, { level, name, discipline: "architecture", scale: 96, crop });
    const usual = plan("Number under the name");
    const oneLine = documents.planView(ctx, { level, name: "One line", discipline: "architecture", scale: 96, crop, roomLabelFormat: "one_line" });
    const names = plan("Name only");
    documents.setView(ctx, names, { roomLabelFormat: "name_only" });
    const numbers = plan("Number only");
    documents.setView(ctx, numbers, { roomLabelFormat: "number_only" });

    const sheet = documents.sheet(ctx, { number: params.sheet, name: "ROOM LABELS" });
    documents.place(ctx, sheet, usual, { x: mm(150), y: mm(130) });
    documents.place(ctx, sheet, oneLine, { x: mm(330), y: mm(130) });
    documents.place(ctx, sheet, names, { x: mm(150), y: mm(260) });
    documents.place(ctx, sheet, numbers, { x: mm(330), y: mm(260) });

    ctx.label("Two rooms labelled four ways");
  },
});
