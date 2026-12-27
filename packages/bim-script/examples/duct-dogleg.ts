/** Route a VAV inlet around a 45-degree jog into a supply trunk. See Showcase M-101. */
import { building, defineScript, equipment, routes, units } from "@permitzip/bim-script";

const point = (x: number, y: number) => ({ x: units.mm(x - 35000), y: units.mm(y - 30000) });

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["run_segment", "run_fitting", "mep_system", "part", "part_type"] },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Follow the drawn path from the VAV inlet into the side of the supply trunk." });
    const level = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
    const height = units.mm(3200);
    const trunk = routes.along(ctx, {
      level, domain: "duct", size: routes.round(units.in(12)), height,
      system: { id: "sample-air", kind: "supply_air", name: "Sample supply air" },
      points: [point(0, 0), point(6000, 0)], id: "sample-trunk",
    });
    // 152.4 mm duct radius + 400 mm clear + 250 mm half-width of the box.
    const vav = equipment.place(ctx, { level, type: "builtin:vav-8@2", at: point(4000, 802.4), height, mark: "VAV-S", id: "sample-vav" });
    routes.connectInto(ctx, {
      from: [{ elementId: vav.id, port: "inlet" }], into: trunk.segment(1), id: "sample-path",
      points: [point(2950, 802.4), point(2550, 402.4)],
    });
  },
});
