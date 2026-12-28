// SPDX-License-Identifier: Apache-2.0
/**
 * Where a wood house stands, and what it is built from.
 *
 * A 24 ft x 12 ft room of 2x6 walls with a door and a window.
 *
 * 1. Frame the walls, then ask what is done (structural.woodHouseStatus).
 *    The framing passes, and every other stage says it was not started: a
 *    stage with nothing in it is never left off or counted as done.
 * 2. State a lumber order. That stage passes, and the takeoff
 *    (structural.woodTakeoff) counts its lumber and the wall faces to
 *    sheathe. What it can't count, it lists with what would supply it.
 * 3. Save one wall's framing as parts and widen the window in it. The saved
 *    parts no longer match, so the framing turns stale; the rest is read
 *    again as it is now.
 *
 * Sizes and lengths are SAMPLE choices. Not for construction.
 *
 * Run it: `npm run example -- wood-house-status`.
 */
import { building, defineScript, structural, units } from "@permitzip/bim-script";

const { ft, in: inch } = units;
// Away from anything else, so it also runs on a model that already has a building (the Showcase).
const at = (xFt: number, yFt: number) => ({ x: ft(1000 + xFt), y: ft(-640 + yFt) });

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  notes: { publicNote: "Frame a 24 ft x 12 ft room in 2x6, then list which stages of its structure are done, and what it is built from. SAMPLE sizes." },
  run(ctx) {
    const level = building.level(ctx, { name: "HS Level 1", elevation: ft(0) });
    const wall = (from: [number, number], to: [number, number]) => building.wall(ctx, { level, from: at(...from), to: at(...to), thickness: inch(5.5), height: ft(9) });
    const south = wall([0, 0], [24, 0]);
    const walls = [south, wall([24, 0], [24, 12]), wall([24, 12], [0, 12]), wall([0, 12], [0, 0])];
    building.door(ctx, { wall: south, along: ft(6), width: inch(36), height: inch(80) });
    const window = building.window(ctx, { wall: south, along: ft(16), width: inch(48), height: inch(48), sill: inch(36) });
    const framing = walls.map((w) => structural.frameWall(ctx, { wall: w, studSize: "2x6", studSpacing: inch(16), topPlates: 2, bearing: "bearing", headerSize: "2-2x10", jacksPerSide: 1 }));
    const say = () => {
      const s = structural.woodHouseStatus(ctx, { framing });
      return { house: s.state, stages: s.rows.map((r) => `${r.stage}${r.id ? ` ${r.id}` : ""}: ${r.state}. ${r.reasons[0] ?? ""}`) };
    };
    ctx.report("1. Framed, and nothing else", say());

    const source = "SAMPLE framing notes S-001, yard list of 2026-12";
    const stockIn = [96, 120, 144, 168, 192];
    structural.lumberOrder(ctx, {
      sets: framing, kerfIn: 0.125,
      materials: [
        { id: "studs and plates", sizes: ["2x6"], species: "SPF", grade: "No. 2", stockIn, source },
        { id: "bottom plates", sizes: ["2x6"], roles: ["bottom_plate"], species: "Southern Pine", grade: "No. 2", treatment: "Preservative treated", stockIn, source },
        { id: "headers", sizes: ["2x10"], species: "Douglas Fir-Larch", grade: "No. 2", stockIn, source },
      ],
      joined: { roles: ["bottom_plate", "top_plate"], minPieceIn: 48, source: "SAMPLE note: plates may be joined, laps per the framing details" },
    });
    ctx.report("2a. With a lumber order", say());
    const t = structural.woodTakeoff(ctx, { framing });
    ctx.report("2b. Takeoff", {
      lines: t.lines.map((l) => `${l.group}: ${l.item}, ${typeof l.quantity === "number" ? `${l.quantity} ${l.unit}` : `${l.quantity.value} ${l.unit === "area" ? "m2" : "m"}`} (${l.basis})`),
      notCounted: t.missing.map((m) => `${m.group}: ${m.why}`),
    });

    structural.saveWallFraming(ctx, framing[0] ?? "");
    ctx.edit({ type: "set_opening_size", elementIds: [window], widthMm: 6 * 304.8 });
    ctx.report("3. Parts saved, then the window widened", say());
    ctx.label("What is done and what is open, stage by stage. SAMPLE sizes, not for construction.");
  },
});
