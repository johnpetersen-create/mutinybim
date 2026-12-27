// SPDX-License-Identifier: Apache-2.0
/**
 * Wood wall framing for a small room: four 2x6 walls with a door and a
 * window, framed from the sizes an engineer states, with the cut list and
 * the header geometry struct.wood_beam needs.
 *
 * structural.frameWall stores only the settings: stud size and spacing, top
 * plates, the bearing classification, the header size and jack studs, and
 * any per-opening overrides. The studs, plates, kings, jacks, headers, sills
 * and cripples are worked out from each wall every time the model is read, so
 * moving the window moves its framing. They stay derived (drawn, scheduled
 * and checked against services, but not stored) until a person saves them as
 * parts with structural.saveWallFraming. This script saves nothing.
 *
 * Nothing here sizes a member or checks strength. The sizes are the
 * engineer's; the header inputs below still need loads, design values and
 * deflection limits before struct.wood_beam can check them. Compare the
 * header spans and sizes with the framing plans before using those inputs.
 *
 * Run it: `npm run example -- wood-wall-framing`.
 */
import { building, defineScript, structural, units } from "@permitzip/bim-script";

const { ft, in: inch } = units;

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "component", "part"] },
  parameters: {},
  notes: { publicNote: "Frame a 16 ft x 12 ft room's 2x6 walls with a door and a window, and report the cut list and header inputs. Geometry only; nothing is sized." },
  run(ctx) {
    // Away from anything else, so it also runs on a model that already has a building (the Showcase).
    const X = 900, Y = -300;
    const at = (x: number, y: number) => ({ x: ft(X + x), y: ft(Y + y) });
    const level = building.level(ctx, { name: "WF Level 1", elevation: ft(0) });
    const wall = (from: [number, number], to: [number, number]) =>
      building.wall(ctx, { level, from: at(...from), to: at(...to), thickness: inch(5.5), height: ft(9) });
    const south = wall([0, 0], [16, 0]);
    const east = wall([16, 0], [16, 12]);
    const north = wall([16, 12], [0, 12]);
    const west = wall([0, 12], [0, 0]);
    building.wallOpening(ctx, { wall: south, along: ft(4), sill: ft(0), width: ft(3), height: inch(82), mark: "D1" });
    const window = building.wallOpening(ctx, { wall: north, along: ft(8), sill: inch(36), width: ft(5), height: ft(4), mark: "W1" });

    // The engineer's sizes. The window's wider opening gets a deeper header and doubled jacks.
    const settings = { studSize: "2x6", studSpacing: inch(16), topPlates: 2, bearing: "bearing", headerSize: "2-2x10", jacksPerSide: 1 } as const;
    for (const w of [south, east, west]) structural.frameWall(ctx, { wall: w, ...settings });
    structural.frameWall(ctx, { wall: north, ...settings, openings: { [window]: { headerSize: "2-2x12", jacksPerSide: 2 } } });

    for (const [name, w] of [["South", south], ["East", east], ["North", north], ["West", west]] as const) {
      const framing = structural.wallFraming(ctx, w);
      ctx.report(`${name} wall framing`, {
        complete: framing.complete,
        members: framing.members.length,
        cutList: framing.cutList.map((r) => `${r.count} x ${r.size} ${r.role.replace(/_/g, " ")} @ ${Math.round(units.in_(r.length, "mm"))} mm`),
        headers: framing.headers.map((h) => ({ opening: h.mark, size: h.size, woodBeamInputs: h.woodBeamInputs })),
        findings: framing.findings.map((f) => `${f.severity}: ${f.message}`),
      });
    }
    ctx.label("Wood wall framing: a 16 ft x 12 ft room, derived and not saved");
  },
});
