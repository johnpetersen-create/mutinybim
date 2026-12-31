// SPDX-License-Identifier: Apache-2.0
/**
 * Mount a device on a wall's narrow end face (`side: "end"` / `"start"`) and on
 * the outer face stretch past a joined corner (`along < 0` or `> length`).
 * Run with: npm run example -- wall-end-and-corner
 */
import { building, defineScript, equipment, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const { mm, m } = units;
    ctx.note({ publicNote: "Place a device on a wall's free end and another on the outer face past a joined corner, then lengthen the wall." });
    const level = building.level(ctx, { name: "Wall end level", elevation: m(0) });
    // Two 150 mm walls joining at an L-corner at (0, 0). The outer (right, side -1)
    // face of the east-running wall extends to -75 mm past its centreline start.
    const eastWall = building.wall(ctx, {
      level,
      from: { x: m(0), y: m(0) },
      to: { x: m(4), y: m(0) },
      thickness: mm(150),
      height: m(3),
    });
    building.wall(ctx, {
      level,
      from: { x: m(0), y: m(0) },
      to: { x: m(0), y: m(3) },
      thickness: mm(150),
      height: m(3),
    });

    // Switch centred on the free east end face of eastWall (follows the end as the wall lengthens).
    const endSwitch = equipment.place(ctx, {
      level,
      type: "builtin:switch-single-pole@1",
      onWall: { wall: eastWall, side: "end" },
      height: mm(1200),
      mark: "S-END",
    });

    // Device on eastWall's outer long face (side -1) on the joined corner stretch at -40 mm.
    const cornerDevice = equipment.place(ctx, {
      level,
      type: "builtin:duplex-receptacle@1",
      onWall: { wall: eastWall, along: mm(-40), side: -1 },
      height: mm(450),
      mark: "R-CORNER",
    });

    // Lengthen eastWall from 4 m to 5 m: S-END moves automatically from x = 4000 to x = 5000.
    ctx.edit({
      type: "set_element_placement",
      elementId: eastWall,
      placement: {
        kind: "line",
        levelId: level,
        start: { x: 0, y: 0 },
        end: { x: 5000, y: 0 },
        startOffsetMm: 0,
        endOffsetMm: 0,
        lateral: "center",
        vertical: "bottom",
      },
    });

    const review = building.hostReview(ctx, { parts: [endSwitch.id, cornerDevice.id] });
    ctx.report("Wall end and corner mounts", {
      counts: review.counts,
      soundIds: review.soundIds,
      items: review.items,
    });
    ctx.label("Mount devices on wall end and joined outer corner");
  },
});
