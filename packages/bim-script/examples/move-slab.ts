// SPDX-License-Identifier: Apache-2.0
/**
 * Move a slab that is already drawn, without drawing its outline again.
 *
 * An equipment pad has a drain hole, a turned-down edge and a water heater
 * standing on it. `building.moveSlab` shifts it 6 ft east and 4 in up:
 *
 * - the outline, hole and turned-down edge move by the same amount, and the
 *   pad keeps its id, thickness and area;
 * - the water heater rides along and still stands on the pad.
 *
 * A second slab has a partition below that runs up to it. Moving it clear of
 * the partition is refused, and nothing changes: the partition would be left
 * with no surface over it. The example reports the refusal's words.
 *
 * Run it: `npm run example -- move-slab`. The geometry is synthetic and sits
 * away from the Showcase building.
 */
import { building, defineScript, equipment, units } from "@permitzip/bim-script";

const { ft } = units;
const inch = units.in;
const at = (x: number, y: number) => ({ x: ft(900 + x), y: ft(900 + y) });
const rect = (x0: number, y0: number, x1: number, y1: number) => [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Move a slab with its hole, turned-down edge and the equipment on it." },
  reads: { levels: true, kinds: ["slab", "wall", "part", "part_type"] },
  parameters: {},
  run(ctx) {
    const l1 = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const l2 = ctx.model.levels().find((l) => l.name === "Level 2")?.id ?? building.level(ctx, { name: "Level 2", elevation: ft(12) });

    const pad = building.floor(ctx, { level: l1, points: rect(0, 0, 12, 8), holes: [rect(9, 3, 10, 4)], thickness: inch(6), baseOffset: inch(6), mark: "PAD-1" });
    building.slabEdge(ctx, pad, { id: "south", edge: 0, width: inch(12), depth: inch(18) });
    const heater = equipment.place(ctx, { level: l1, type: "builtin:plumbing-water-heater-electric-tank@1", at: at(4, 4), onSlab: pad, mark: "WH-PAD" });

    const netSf = () => Math.round(units.in_(building.planArea(ctx, pad).netArea, "ft2") * 100) / 100;
    const before = netSf();
    building.moveSlab(ctx, pad, { by: { x: ft(6), y: ft(0) }, rise: inch(4) });

    // A slab over a partition that runs up to it can't be taken away from it.
    const deck = building.floor(ctx, { level: l2, points: rect(30, 0, 50, 12), thickness: inch(8), mark: "DECK-1" });
    building.wall(ctx, { level: l1, from: at(33, 6), to: at(47, 6), thickness: inch(5), top: "structure above" });
    let refused = "";
    try {
      building.moveSlab(ctx, deck, { by: { x: ft(60), y: ft(0) } });
    } catch (e) {
      refused = e instanceof Error ? e.message : String(e);
    }
    ctx.report("Slab move", { pad, netAreaBeforeSf: before, netAreaAfterSf: netSf(), heater: heater.id, refused });
    ctx.label("Equipment pad moved 6 ft east and 4 in up, with its hole, edge and water heater");
  },
});
