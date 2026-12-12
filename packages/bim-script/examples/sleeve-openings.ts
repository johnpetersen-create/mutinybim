import { building, defineScript, equipment, parts, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "slab", "part_type", "part", "run_segment"] },
  parameters: {},
  run(ctx) {
    const p = (x: number, y: number) => ({ x: units.ft(300 + x), y: units.ft(y) });
    const level = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
    const wall = building.wall(ctx, { level, from: p(0,0), to: p(10,0), thickness: units.in(8), height: units.ft(10) });
    const floor = building.floor(ctx, { level, points: [p(0,0), p(10,0), p(10,10), p(0,10)], thickness: units.in(8) });
    building.wallOpening(ctx, { wall, along: units.ft(4), sill: units.ft(3), diameter: units.in(6), mark: "SL-01" });
    building.floorOpening(ctx, { floor, center: p(3,4), diameter: units.in(4) });
    building.floorOpening(ctx, { floor, center: p(7,4), width: units.in(8), depth: units.in(6) });
    const sleeve = parts.part("Through-wall sleeve", { type: "5 inch OD", category: "generic" });
    sleeve.cylinder({ axis: "y", diameter: units.in(5), length: units.in(10) }, { z: units.mm(0) });
    sleeve.cylinder({ axis: "y", diameter: units.in(4.5), length: units.in(11) }, { z: units.mm(0), cut: true });
    const type = "example.wall_sleeve";
    ctx.edit({ type: "save_part_types", label: "Define hollow wall sleeve", types: [{ typeId: type, definition: sleeve.build() }] });
    equipment.place(ctx, { level, type, at: p(4, 0), height: units.in(39), mark: "SL-01A" });
    ctx.edit({
      type: "route_run", idPrefix: ctx.id("crossing"), levelId: level, domain: "pipe",
      size: { shape: "pipe", nominalMm: 25.4, material: "copper" }, elevationMm: 991,
      system: { id: ctx.id("water"), kind: "domestic_cold_water", name: "Sleeve demo water" },
      points: [{ x: 92659, y: -450 }, { x: 92659, y: 450 }],
    });
    ctx.report("Sleeve hosts", { wall, floor });
    ctx.note({ publicNote: "Coordinate the service openings in the demonstration wall and slab." });
    ctx.label("Cut a wall opening and two floor openings");
  },
});
