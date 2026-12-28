// SPDX-License-Identifier: Apache-2.0
/**
 * What lumber to buy for a framed room, and how to cut it.
 *
 * A 24 ft x 12 ft room of 2x6 walls with a door and a window.
 *
 * 1. Frame the walls (structural.frameWall). The pieces come from there.
 * 2. State the wood for each size with its source, the lengths sold and the
 *    saw cut (structural.lumberOrder). The bottom plates are treated wood, so
 *    they never share a stick with the studs. No header lumber is stated at
 *    first: those pieces are listed as left out, not guessed.
 * 3. State it, and read the order (structural.lumberOrderOf): lengths to
 *    buy, how to cut each stick, net against bought, and whether any plan
 *    could buy less. The 24 ft plates are longer than anything sold, so
 *    the engineer says plates may be joined, and from pieces of what length.
 * 4. Compare the same framing bought in 16 ft lengths alone.
 *
 * Species, grades and lengths are SAMPLE choices. Not for construction.
 *
 * Run it: `npm run example -- lumber-order`.
 */
import { building, defineScript, structural, units } from "@permitzip/bim-script";

const { ft, in: inch } = units;
// Away from anything else, so it also runs on a model that already has a building (the Showcase).
const at = (xFt: number, yFt: number) => ({ x: ft(1000 + xFt), y: ft(-560 + yFt) });

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "component", "part"] },
  parameters: {},
  notes: { publicNote: "Frame a 24 ft x 12 ft room in 2x6, then list the SAMPLE lumber to buy for it and how to cut each stick." },
  run(ctx) {
    const level = building.level(ctx, { name: "LO Level 1", elevation: ft(0) });
    const wall = (from: [number, number], to: [number, number]) => building.wall(ctx, { level, from: at(...from), to: at(...to), thickness: inch(5.5), height: ft(9) });
    const south = wall([0, 0], [24, 0]);
    const walls = [south, wall([24, 0], [24, 12]), wall([24, 12], [0, 12]), wall([0, 12], [0, 0])];
    building.door(ctx, { wall: south, along: ft(6), width: inch(36), height: inch(80) });
    building.window(ctx, { wall: south, along: ft(16), width: inch(48), height: inch(48), sill: inch(36) });
    const sets = walls.map((w) => structural.frameWall(ctx, { wall: w, studSize: "2x6", studSpacing: inch(16), topPlates: 2, bearing: "bearing", headerSize: "2-2x10", jacksPerSide: 1 }));

    const source = "SAMPLE framing notes S-001, yard list of 2026-12";
    const lengths = [96, 120, 144, 168, 192];
    const studs = { id: "studs and plates", sizes: ["2x6"], species: "SPF", grade: "No. 2", stockIn: lengths, source };
    const sills = { id: "bottom plates", sizes: ["2x6"], roles: ["bottom_plate"], species: "Southern Pine", grade: "No. 2", treatment: "Preservative treated", stockIn: lengths, source };
    const headers = { id: "headers", sizes: ["2x10"], species: "Douglas Fir-Larch", grade: "No. 2", stockIn: lengths, source };
    const joined = { roles: ["bottom_plate", "top_plate"], minPieceIn: 48, source: "SAMPLE note: plates may be joined, laps per the framing details" };
    const say = (id: string) => {
      const o = structural.lumberOrderOf(ctx, id);
      const len = (n: number) => `${Math.floor(n / 12)} ft ${Math.round((n % 12) * 16) / 16} in.`;
      return {
        complete: o.complete, members: o.count,
        buy: o.groups.map((g) => `${g.size} ${g.species} ${g.grade}: ${g.buy.map((b) => `${b.count} at ${len(b.lengthIn)}`).join(", ")} (${g.boardFeet} board feet)`),
        waste: o.groups.map((g) => `${g.material}: net ${len(g.netIn)}, saw cuts ${len(g.sawCutsIn)}, offcuts ${len(g.offcutsIn)}, bought ${len(g.boughtIn)}${g.least ? ", the least possible" : `, never under ${len(g.leastIn)}`}`),
        cuts: o.groups.flatMap((g) => g.cuts.map((c) => `${c.sticks} x ${g.size} ${g.material} at ${len(c.lengthIn)}: ${c.each.map((e) => `${e.count} at ${len(e.lengthIn)}`).join(", ")}`)),
        leftOut: o.leftOut.length, findings: o.findings.map((f) => `${f.severity}: ${f.message}`),
      };
    };

    const order = structural.lumberOrder(ctx, { sets, kerfIn: 0.125, materials: [studs, sills], joined });
    ctx.report("1. Header lumber not stated", say(order));
    structural.lumberOrder(ctx, { id: order, sets, kerfIn: 0.125, materials: [studs, sills, headers], joined });
    ctx.report("2. Every member", say(order));

    // The same framing, from one length only.
    const only16 = (m: typeof studs) => ({ ...m, stockIn: [192] });
    structural.lumberOrder(ctx, { id: order, sets, kerfIn: 0.125, materials: [only16(studs), only16(sills), only16(headers)], joined });
    const one = structural.lumberOrderOf(ctx, order);
    structural.lumberOrder(ctx, { id: order, sets, kerfIn: 0.125, materials: [studs, sills, headers], joined });
    const many = structural.lumberOrderOf(ctx, order);
    const feet = (o: typeof one) => Math.round(o.groups.reduce((n, g) => n + (g.boardFeet ?? 0), 0));
    ctx.report("3. Board feet bought", { sixteenFootOnly: feet(one), everyLength: feet(many) });
    ctx.label(`Lumber order: ${many.count.framing} members, ${feet(many)} board feet. SAMPLE wood and lengths, not for construction.`);
  },
});
