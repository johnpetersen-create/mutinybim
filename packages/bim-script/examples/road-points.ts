// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- road-points
 * Plants trees along a street's verge by station, leaves out the ones a junction has no verge for, then checks the
 * corner's clear-vision triangle and takes out the trees that stand in it.
 *
 * The strips, spacing, triangle and height band are made up. Use the ones your street authority gives.
 */
import { building, civil, defineScript, units, type RoadStripSpec } from "@permitzip/bim-script";

const ft = units.ft, inch = units.in;

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Plant sample street trees at set stations along a road, clear of its junction." });
    const level = building.level(ctx, { name: "Street trees", elevation: ft(0) });
    const elm = civil.alignment(ctx, { name: "Elm Street", level, points: [{ x: ft(0), y: ft(0) }, { x: ft(300), y: ft(0) }] });
    const oak = civil.alignment(ctx, { name: "Oak Lane", level, points: [{ x: ft(150), y: ft(-120) }, { x: ft(150), y: ft(0) }] });
    const strips: RoadStripSpec[] = [
      { use: "lane", width: ft(12), depth: inch(8), material: "civil.asphalt_paving" },
      { use: "curb", width: inch(6), step: inch(6), depth: inch(18), material: "civil.concrete_sidewalk" },
      { use: "verge", width: ft(4), depth: inch(6), material: "civil.turf_lawn" },
    ];
    const through = civil.road(ctx, { alignment: elm, name: "Elm Street", both: strips });
    const side = civil.road(ctx, { alignment: oak, name: "Oak Lane", both: strips });
    civil.junction(ctx, { name: "Elm at Oak", through, side, radius: { left: ft(15), right: ft(15) } });

    // The right-hand verge, where Oak Lane comes in. Offsets are + left of travel.
    const spots = civil.roadPoints(ctx, { road: through, along: { offset: ft(-14.5), every: ft(30), from: ft(30), to: ft(270) } }).points;
    const plant = (id: string, x: number, y: number) => {
      civil.plant(ctx, { id, species: "royal_palm", level, at: { x: units.mm(x), y: units.mm(y) } });
      ctx.edit({ type: "set_element_class", elementIds: [id], classId: "civil.plant" });
      ctx.edit({ type: "set_element_values", elementIds: [id], values: { "civil.plant_height_ft": 25, "civil.plant_spread_ft": 10 } });
    };
    const planted = spots.filter((p) => p.status === "on_strip" && p.use === "verge");
    for (const p of planted) if (p.x !== null && p.y !== null) plant(`tree-${Math.round(p.stationMm / 304.8)}`, p.x, p.y);
    ctx.report("Trees", { planted: planted.map((p) => p.station), leftOut: spots.filter((p) => !planted.includes(p)).map((p) => ({ station: p.station, why: p.status })) });

    // The triangle runs back along each street's lane edge from where the two edges cross.
    const [near] = civil.roadPoints(ctx, { road: through, at: [{ station: ft(76), offset: ft(-12) }] }).points;
    const [up] = civil.roadPoints(ctx, { road: side, at: [{ station: ft(78), offset: ft(12) }] }).points;
    if (!near || !up || near.x === null || near.y === null || up.x === null || up.y === null) throw new Error("Both ends of the triangle must be on their roads.");
    const at = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });
    const look = () => civil.clearVision(ctx, {
      corner: at(up.x ?? 0, near.y ?? 0), ends: [at(near.x ?? 0, near.y ?? 0), at(up.x ?? 0, up.y ?? 0)],
      band: { bottom: inch(30), top: ft(8) }, above: { elevation: ft(0) }, basis: "Sample triangle and band for this example, not a rule",
    }).findings.map((f) => ({ id: f.id, status: f.status }));
    const before = look();
    for (const { id } of before) ctx.edit({ type: "delete_elements", ids: [id], policy: "disconnect" });
    ctx.report("Clear vision", { before, after: look() });
    ctx.label("Plant street trees by station");
  },
});
