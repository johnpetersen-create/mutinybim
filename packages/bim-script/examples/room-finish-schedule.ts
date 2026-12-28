// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- room-finish-schedule
 * Builds a washroom and an office, then lists each room's floor, wall and ceiling finish from what is drawn. The office
 * ceiling has no material, so the schedule says so.
 */
import { building, defineScript, documents, rendering, units } from "@permitzip/bim-script";

const { m, mm } = units;

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: { sheet: { type: "text", default: "A-1138", label: "New sheet number" } },
  run(ctx, params) {
    ctx.note({ publicNote: "Build two rooms with floor, wall and ceiling finishes, and list them on a new sheet." });
    const at = (x: number, y: number) => ({ x: m(x), y: m(y) });
    const rect = (x0: number, x1: number) => [at(x0, 0), at(x1, 0), at(x1, 4), at(x0, 4)];
    const level = building.level(ctx, { name: "Finish schedule study", elevation: m(120) });
    const material = (id: string, name: string, color: string) => rendering.defineMaterial(ctx, { id: `project.${id}`, name, category: "finish", color });
    const paint = material("schedule_paint", "Paint", "#efe9dc");
    const tile = material("schedule_tile", "Ceramic tile", "#a9c4cc");
    const carpet = material("schedule_carpet", "Carpet tile", "#6b7280");

    const size = { level, height: mm(3000), thickness: mm(200) };
    const shell = building.walls(ctx, { ...size, closed: true, points: rect(0, 7) });
    rendering.setMaterial(ctx, [1, 2, 3, 4].map((n) => shell.element(n)), paint);
    // Drawn south to north, so the washroom is on its left.
    const shared = building.wall(ctx, { ...size, from: at(3, 0), to: at(3, 4) });
    rendering.setFaceMaterials(ctx, shared, { exterior: tile, interior: paint, exteriorSide: "left" });
    building.door(ctx, { wall: shared, along: m(1), width: mm(900), height: mm(2100) });

    // Each room's floor finish is its own slab area here.
    const floor = (x0: number, x1: number, finish: string) => rendering.setMaterial(ctx, building.floor(ctx, { level, points: rect(x0, x1), thickness: mm(150) }), finish);
    floor(0, 3, tile);
    floor(3, 7, carpet);
    building.spaceInWalls(ctx, { level, inside: at(1, 2), number: "101", name: "WASHROOM" });
    building.spaceInWalls(ctx, { level, inside: at(5, 2), number: "102", name: "OFFICE" });
    building.ceiling(ctx, { level, outline: rect(0, 3), height: mm(2400), material: paint });
    building.ceiling(ctx, { level, outline: rect(3, 7), height: mm(2700) });

    const schedule = building.roomFinishSchedule(ctx, { level });
    const words = (all: readonly { name: string | null; areaM2: number | null }[]) => all.map((f) => `${f.name ?? "not stated"} ${f.areaM2?.toFixed(1) ?? "?"}`).join(", ");
    ctx.report("Room finishes, m²", {
      rooms: schedule.rooms.map((r) => `${r.number} floor ${words(r.floor)} / walls ${words(r.walls)} / ceiling ${words(r.ceiling)}`),
      problems: schedule.rooms.flatMap((r) => r.problems.map((p) => p.message)),
    });

    const sheet = documents.sheet(ctx, { number: params.sheet, name: "ROOM FINISHES", discipline: "architecture", titleBlock: "ansi_b_mutinybim" });
    // Live: painting a wall or drawing a ceiling redraws the sheet.
    documents.placeCalcBlock(ctx, sheet, "architecture.room_finishes", { x: mm(18), y: mm(20) }, { subjectId: level, title: "ROOM FINISHES" });
  },
});
