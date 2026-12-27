// SPDX-License-Identifier: Apache-2.0
/**
 * A hollow metal door opening, from its inputs to the steel to cut.
 *
 * Give a wall thickness and a hand. `building.hollowMetalFrame` works out the
 * pressed-steel frame that wraps that wall and returns three things made from
 * the same numbers:
 *
 * - the opening: the frame and a door that swings on its hinges, with the
 *   hinge seats and the strike lined up between the two;
 * - the same frame drawn apart, with its plates and anchors;
 * - every piece of steel flat, with its holes and bend lines, for a cut list.
 *
 * A cut list counts the flats that are laid out, not the doors that are placed.
 * One set is laid out here, for one frame. Lay out a set for each frame to make.
 *
 * Then the wall changes from 124 to 190 mm. The frame is worked again with the
 * same `id`, so the door already placed follows it. The reports give the folded
 * section, the throat, the blank, every hole to cut and the cut list, before
 * and after: the blanks are 66 mm wider, and no hinge or strike has moved.
 * Set `changed_wall` to the same as `wall` to make the frame once.
 *
 * It works on a new blank model. Every size is made up and typical, to check
 * with the shop. Run it: paste it to an assistant connected to the MutinyBIM
 * tool server ("run this script"), or `npm run example -- hollow-metal-opening`.
 * In the editor, walk up to the door or to the frame drawn apart and press E.
 */
import { building, defineScript, documents, equipment, units, type HollowMetalFrameInfo } from "@permitzip/bim-script";

const mm = units.mm;
// Far outside the Showcase campus and the other examples.
const X0 = 1_060_000;
const Y0 = 1_300_000;
const at = (x: number, y: number) => ({ x: mm(X0 + x), y: mm(Y0 + y) });
const MARK = "EX-HM7";
const HANDS = ["LHR", "RHR", "LH", "RH"] as const;
/** Millimeters, to read. */
const size = (m: Parameters<typeof units.in_>[0]) => Math.round(units.in_(m, "mm") * 100) / 100;
const sizes = (f: HollowMetalFrameInfo) => ({ depth: size(f.depth), throat: size(f.throat), blank: size(f.blankWidth), hole: `${size(f.holeWidth)} x ${size(f.holeHeight)}` });
const preps = (f: HollowMetalFrameInfo) => f.preps.map((p) => ({
  prep: p.id, what: p.what, up_from_floor: size(p.fromFloor), height: size(p.height), ...(p.flat ? { across_flat: `${size(p.flat[0])} to ${size(p.flat[1])}` } : {}),
}));

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "part", "part_type"] },
  parameters: {
    hand: {
      type: "choice", label: "Hand", default: "LHR",
      choices: [
        { value: "LHR", label: "LHR: hinges on the left from the pull side" }, { value: "RHR", label: "RHR: hinges on the right from the pull side" },
        { value: "LH", label: "LH: hinges on the right from the pull side" }, { value: "RH", label: "RH: hinges on the left from the pull side" },
      ],
    },
    wall: { type: "quantity", kind: "length", unit: "mm", label: "Wall thickness, boards included", default: mm(124), min: mm(120), max: mm(400) },
    changed_wall: { type: "quantity", kind: "length", unit: "mm", label: "Wall thickness after the change", default: mm(190), min: mm(120), max: mm(400) },
    leaf_width: { type: "quantity", kind: "length", unit: "mm", label: "Door width", default: mm(915), min: mm(700), max: mm(1220) },
    leaf_height: { type: "quantity", kind: "length", unit: "mm", label: "Door height", default: mm(2134), min: mm(1900), max: mm(2438) },
    face: { type: "quantity", kind: "length", unit: "mm", label: "Frame face", default: mm(50), min: mm(40), max: mm(100) },
    steel: { type: "quantity", kind: "length", unit: "mm", label: "Frame steel", default: mm(1.6), min: mm(1), max: mm(2.7) },
  },
  notes: { publicNote: "Make a synthetic hollow metal frame, change its wall once, and list the steel to cut." },
  run(ctx, { hand, wall: firstWall, changed_wall: thickness, leaf_width: leafWidth, leaf_height: leafHeight, face, steel }) {
    const level = building.level(ctx, { name: "Level 1", elevation: mm(0) });
    const inputs = { mark: MARK, hand: HANDS.find((one) => one === hand) ?? "LHR", leafWidth, leafHeight, face, steel };

    const before = building.hollowMetalFrame(ctx, { ...inputs, id: "example-hollow-metal", wall: firstWall });
    equipment.place(ctx, { level, type: before.opening, mark: MARK, at: at(0, 0) });
    equipment.place(ctx, { level, type: before.apart, mark: `${MARK} apart`, at: at(3500, 0) });

    // The one change. The door and the frame placed above follow it.
    const frame = building.hollowMetalFrame(ctx, { ...inputs, id: before.opening, wall: thickness });

    // The wall it wraps, with the hole the frame asks for.
    const y = units.in_(frame.wallCenter, "mm");
    const wall = building.wall(ctx, { level, from: at(-1700, y), to: at(1500, y), thickness, height: mm(Math.max(2700, units.in_(frame.holeHeight, "mm") + 300)) });
    building.wallOpening(ctx, { wall, along: mm(1700), width: frame.holeWidth, height: frame.holeHeight, sill: mm(0) });

    // Every piece flat on the floor: the three members one above another, the small ones in a row beyond them.
    let down = -1500;
    let across = 2600;
    for (const piece of frame.pieces) {
      const [long, wide] = [units.in_(piece.length, "mm"), units.in_(piece.width, "mm")];
      const member = long > 500;
      if (member) down -= wide + 100;
      for (let i = 0; i < piece.qty; i++) equipment.place(ctx, { level, type: piece.type, mark: piece.mark, at: member ? at(0, down) : at(across, -1700 - i * 100) });
      if (!member) across += long + 100;
    }

    // Only this frame's steel, whatever else is in the model.
    const cutList = documents.schedule(ctx, {
      name: `Cut list, one ${MARK} frame`, classes: ["gen.generic_model"], itemize: false, sort: ["type_mark"],
      columns: ["type_mark", "count", "param.hm_piece", "param.hm_steel", "param.hm_width", "param.hm_length", "param.hm_mass"],
      filters: [{ path: "family", op: "equals", value: "Hollow metal piece" }, { path: "type_mark", op: "in", value: frame.pieces.map((piece) => piece.mark) }],
    });

    ctx.report(`One change, a ${size(firstWall)} mm wall to ${size(thickness)} mm`, { before: sizes(before), after: sizes(frame) });
    ctx.report("Profile, face by face in mm", frame.profile.map((p) => `${p.name}: ${size(p.size)}`));
    ctx.report("Preps in mm", preps(frame));
    ctx.report("Preps that moved with the wall", preps(frame).filter((p, i) => JSON.stringify(p) !== JSON.stringify(preps(before)[i])).map((p) => p.prep));
    ctx.report("Cut list, one frame", { view: cutList, pieces: frame.pieces.map((p) => `${p.qty} x ${p.mark}, ${p.name}, ${size(p.width)} x ${size(p.length)} mm`) });
    ctx.report("Check with the shop", frame.notes);
    ctx.label(`Hollow metal frame ${MARK} in a ${size(thickness)} mm wall, with its steel laid out flat`);
  },
});
