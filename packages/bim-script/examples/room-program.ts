// SPDX-License-Identifier: Apache-2.0
/**
 * Compare rooms with a brief's counts and areas.
 *
 * By default it draws four sample rooms on their own level (two offices, a
 * meeting room and a room with no use set) and compares them with a made-up
 * brief that asks for three offices of 18 m² and one meeting room of 15 m².
 * The room with no use can't be counted, so each count stays null rather
 * than looking complete. The report gives each room's area against its target.
 *
 * With `showcase` on, it edits nothing and compares the Level 1 rooms on the
 * Showcase with the brief on sheet A-1165.
 *
 * Run: npm run example -- room-program
 */
import { building, defineScript, units } from "@permitzip/bim-script";

const uses = (useId: string) => ({ libraryId: "builtin:space-uses", useId });

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["space"] },
  parameters: { showcase: { type: "boolean", label: "Compare the Showcase Level 1 rooms (A-1165) and edit nothing", default: false } },
  run(ctx, { showcase }) {
    if (showcase) {
      ctx.report("Level 1 program (A-1165)", building.roomProgramComparison(ctx, {
        name: "Level 1 brief (made up)",
        targets: [
          { use: uses("office_space"), requiredCount: 3, targetAreaPerSpace: units.of("area", 40, "m2") },
          { use: uses("toilet_public"), requiredCount: 2, targetAreaPerSpace: units.of("area", 12, "m2") },
          { use: uses("storage"), requiredCount: 1, targetAreaPerSpace: units.of("area", 30, "m2") },
        ],
        actualSpaceIds: ["sp-101", "sp-102", "sp-103", "sp-104", "sp-105"],
      }));
      return;
    }
    ctx.note({ publicNote: "Draw four sample rooms on their own level to compare them with a made-up brief." });
    const level = building.level(ctx, { name: "Program sample", elevation: units.m(0) });
    // Clear of anything else in the model.
    const p = (x: number, y: number) => ({ x: units.m(950 + x), y: units.m(950 + y) });
    const rect = (x0: number, x1: number, y1: number) => [p(x0, 0), p(x1, 0), p(x1, y1), p(x0, y1)];
    const spaces = [
      building.space(ctx, { level, number: "P1", name: "Office", use: "office_space", outline: rect(0, 5, 4) }),
      building.space(ctx, { level, number: "P2", name: "Office", use: "office_space", outline: rect(5, 9, 4) }),
      building.space(ctx, { level, number: "P3", name: "Meeting", use: "conference_meeting", outline: rect(9, 13, 3) }),
      building.space(ctx, { level, number: "P4", name: "Office?", outline: rect(13, 17, 3) }),
    ];
    ctx.label("Draw four sample rooms and compare them with a brief");
    ctx.report("Sample program", building.roomProgramComparison(ctx, {
      name: "Sample brief (made up)",
      targets: [
        { use: uses("office_space"), requiredCount: 3, targetAreaPerSpace: units.of("area", 18, "m2") },
        { use: uses("conference_meeting"), requiredCount: 1, targetAreaPerSpace: units.of("area", 15, "m2") },
      ],
      actualSpaceIds: spaces,
    }));
  },
});
