// SPDX-License-Identifier: Apache-2.0
/**
 * The pieces to cut for a hip roof and its walls.
 *
 * A 30 ft x 22 ft building, 6/12 hip roof, 12 in. eaves.
 *
 * 1. Frame the four walls and the roof from stated lumber.
 * 2. List the pieces (structural.woodPieces). Pieces with the same cuts share
 *    a mark. Each is drawn with its plumb, cheek and seat cuts, and the hips
 *    with their backing. No angle is typed: at 6/12 a jack comes out marked at
 *    26.6 degrees with the saw at 45, and a hip at 19.5.
 * 3. Read every schedule in one register (structural.woodSchedulesOf). What
 *    the model has nothing for is named, not left out.
 * 4. Issue the list as revision A. Then run a pipe through the back wall and
 *    change the rafter spacing: the list says which marks have other holes,
 *    and where, which are new, which changed in number and which are gone.
 *
 * The lumber is a SAMPLE. Nothing here is designed or approved for cutting.
 *
 * Run it: `npm run example -- wood-pieces`.
 */
import { building, defineScript, routes, structural, units } from "@permitzip/bim-script";

const { ft, in: inch } = units;
// Away from anything else, so it also runs on a model that already has a building.
const X0 = 2300 * 12;
const Y0 = -420 * 12;
const L = 360;
const W = 264;
const E = 2.75;
const WALL_H = 96;
const SOURCE = "SAMPLE structural notes S-001";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  notes: { publicNote: "Frame a 30 ft x 22 ft building with a hip roof, list and draw the pieces to cut, issue the list, and show what a change does to it. SAMPLE lumber." },
  run(ctx) {
    const level = building.level(ctx, { name: "PC Level 1", elevation: ft(0) });
    const at = (x: number, y: number) => ({ x: inch(X0 + x), y: inch(Y0 + y) });
    const wall = (from: [number, number], to: [number, number]) => building.wall(ctx, { level, from: at(...from), to: at(...to), thickness: inch(5.5), height: inch(WALL_H) });
    const walls = [wall([E, E], [L - E, E]), wall([E, W - E], [L - E, W - E]), wall([E, E], [E, W - E]), wall([L - E, E], [L - E, W - E])];
    building.door(ctx, { wall: walls[0] ?? "", along: ft(8), width: inch(36), height: inch(80) });
    const roof = building.roof(ctx, {
      level, shape: { form: "hip", rises: [0.5, 0.5, 0.5, 0.5] }, thickness: inch(1), baseOffset: inch(WALL_H + 7.25 * Math.sqrt(1.25) - 2 - 6),
      points: [at(-12, -12), at(L + 12, -12), at(L + 12, W + 12), at(-12, W + 12)],
    });

    // 1. Framing.
    const wallSets = walls.map((w) => structural.frameWall(ctx, { wall: w, studSize: "2x6", studSpacing: inch(16), topPlates: 2, bearing: "bearing", headerSize: "2-2x10", jacksPerSide: 1, kingsPerSide: 1 }));
    const frame = (spacing: number, id?: string) => structural.frameRoof(ctx, { roof, rafterSize: "2x8", hipSize: "2x10", spacing: inch(spacing), supports: walls, ridge: { kind: "board", size: "2x10" }, ...(id ? { id } : {}) });
    const roofSet = frame(16);
    structural.lumberOrder(ctx, {
      sets: [...wallSets, roofSet], kerfIn: 0.125,
      materials: [{ id: "framing", sizes: ["2x6", "2x8", "2x10"], species: "SPF", grade: "No. 2", stockIn: [96, 120, 144, 168, 192, 240], source: SOURCE }],
      joined: { roles: ["bottom_plate", "top_plate"], minPieceIn: 48, source: "SAMPLE note: joints as detailed" },
    });

    // 2. The pieces.
    const list = structural.woodPieces(ctx, { framing: [...wallSets, roofSet], draw: { roles: ["rafter", "jack_rafter", "hip_rafter"] } });
    const say = (keep: (role: string) => boolean) => structural.woodPiecesOf(ctx, list).pieces.filter((p) => keep(p.role)).map((p) =>
      `${p.mark}: ${p.count} x ${p.size} ${p.role.replace(/_/g, " ")} from ${p.cutFromIn} in.; ${p.ends.map((e) => e.words).join(" / ")}${p.seats.map((s) => `; seat ${s.seatIn} in., heel ${s.heelIn} in.`).join("")}${p.backing ? `; back ${p.backing.deg.join(" and ")} deg or drop ${p.backing.dropIn} in.` : ""}`);
    const info = structural.woodPiecesOf(ctx, list);
    ctx.report("1. Roof pieces", say((r) => r.includes("rafter") || r.startsWith("ridge")));
    ctx.report("2. Wall pieces", say((r) => !r.includes("rafter") && !r.startsWith("ridge")));
    ctx.report("3. Open items", info.findings.map((f) => `${f.severity}: ${f.message}`));

    // 3. The register.
    const all = structural.woodSchedulesOf(ctx, list);
    ctx.report("4. Schedules", { rows: all.rows.length, first: all.rows.slice(0, 5), none: all.none });
    if (!info.complete) { ctx.label("The framing is incomplete: see the open items."); return; }

    // 4. Issue it, then put a pipe through the wall and change the roof.
    structural.issueWoodPieces(ctx, list, { revision: "A", date: "2026-12-26", note: "SAMPLE issue" });
    ctx.report("5. Issued", { stale: structural.woodPiecesOf(ctx, list).stale });
    routes.along(ctx, {
      level, domain: "pipe", size: routes.pipe(inch(0.75), "copper"), system: { id: ctx.id("system-pipe"), kind: "domestic_cold_water", name: "WP-DCW" }, height: inch(40),
      points: [40, 100].map((x) => ({ ...at(x, W - E), height: inch(40) })),
    });
    const drilled = structural.woodPiecesOf(ctx, list).pieces.filter((p) => p.revision === "changed_holes");
    ctx.report("5a. After a pipe through the back wall", drilled.flatMap((p) => p.services.map((s) => `${p.mark}, ${s.member}: ${s.hole ? `${s.hole.diameterIn ?? s.hole.heightIn} in. ${s.hole.shape}, ${s.hole.alongIn} in. from its ${s.hole.fromEnd} end and ${s.hole.upIn} in. from its ${s.hole.fromEdge} edge` : "not through it"} (${s.class})`)));
    frame(24, roofSet);
    const after = structural.woodPiecesOf(ctx, list);
    ctx.report("6. After the rafters went to 24 in.", {
      stale: after.stale, new: after.pieces.filter((p) => p.revision === "new").map((p) => p.mark), count: after.pieces.filter((p) => p.revision === "changed_count").map((p) => p.mark), gone: after.gone.map((g) => g.mark),
    });
    ctx.label("Pieces to cut for a hip roof and its walls. SAMPLE lumber, not for construction.");
  },
});
