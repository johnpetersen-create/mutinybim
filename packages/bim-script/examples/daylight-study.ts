// SPDX-License-Identifier: Apache-2.0
/**
 * A daylight study of five rooms in a row, typed (`building.daylight`).
 *
 * A 26 m by 5 m block split into five 5 m deep rooms:
 * - DL-1 Office: a 2.4 m exterior window in its south wall.
 * - DL-2 Alcove: no exterior windows, connected to the Office by an open cased doorway (borrowed light).
 * - DL-3 Studio: no exterior windows, under a sloped shed roof with a curb-mounted skylight stating visible transmittance.
 * - DL-4 Store: closed walls and roof, no glazing or open doorway (`not_checked: no_glazing`).
 * - DL-5 Court: walls with no roof (`not_checked: open_to_sky`).
 *
 * Under a CIE overcast sky each checked room gets mean and minimum daylight
 * factor, source classification, and share of workplane at or above a 2 %
 * threshold supplied by the caller (none is built in). A sunny sky then places
 * the sun from the site's location at noon on 21 March 2027; a blank model gets
 * a sample site first.
 *
 * A study, not a certification. Electric light is off. Changes nothing but the
 * sample rooms (and a site location when the model had none).
 *
 * Run it: `npm run example -- daylight-study`, or paste it to an assistant
 * connected to the MutinyBIM tool server.
 */
import { building, defineScript, equipment, parts, units } from "@permitzip/bim-script";

const mm = units.mm;
const at = (x: number, y: number) => ({ x: mm(x), y: mm(y) });

export default defineScript({
  kind: "layout",
  // Light comes in through every wall, window, doorway and roof around a room: the study reads the whole model.
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.label("Daylight study: windows, borrowed light and sloped roof skylight");
    ctx.note({ publicNote: "Build five sample rooms and study their daylight under an overcast and a sunny sky." });
    // High above anything else, so nothing nearby shades the sample.
    const level = building.level(ctx, { name: "Daylight study", elevation: units.m(200) });
    const walls = building.walls(ctx, { level, points: [at(0, 0), at(26000, 0), at(26000, 5000), at(0, 5000)], closed: true, thickness: mm(200), height: mm(4800) });
    const div1 = building.wall(ctx, { level, from: at(6000, 0), to: at(6000, 5000), thickness: mm(150), height: mm(3000) });
    building.wall(ctx, { level, from: at(11000, 0), to: at(11000, 5000), thickness: mm(150), height: mm(4800) });
    building.wall(ctx, { level, from: at(17000, 0), to: at(17000, 5000), thickness: mm(150), height: mm(4800) });
    building.wall(ctx, { level, from: at(22000, 0), to: at(22000, 5000), thickness: mm(150), height: mm(3000) });

    // DL-1 Office: exterior window in the south wall.
    building.window(ctx, { wall: walls.element(1), along: mm(3000), width: mm(2400), height: mm(1500), sill: mm(900), mark: "DL-W1" });
    // DL-2 Alcove: open cased doorway into the Office for borrowed daylight.
    building.opening(ctx, { wall: div1, along: mm(2500), width: mm(1800), height: mm(2200), mark: "DL-CO1" });

    // Flat roof over Office, Alcove and Store; sloped shed roof (4:12 rising north) with a glazed skylight over Studio.
    building.roof(ctx, { level, points: [at(0, 0), at(11000, 0), at(11000, 5000), at(0, 5000)], form: "flat", baseOffset: mm(3000) });
    const slopedRoof = building.roof(ctx, {
      level,
      points: [at(11000, 0), at(17000, 0), at(17000, 5000), at(11000, 5000)],
      form: "shed",
      slopeRise: 1 / 3,
      slopeDirectionDeg: 90,
      baseOffset: mm(3000),
      thickness: mm(200),
    });
    building.roofOpening(ctx, { roof: slopedRoof, center: at(14000, 2500), width: mm(1600), depth: mm(1600) });
    const skDef = parts.part("Curb-mounted skylight", { type: "1600 x 1600 mm", category: "generic" });
    skDef.box({ length: mm(1700), width: mm(1700), height: mm(300) });
    skDef.param("visible_transmittance", { label: "Visible light transmittance (VLT)", value: 0.68 });
    const skTypeId = "example.daylight_skylight@1";
    ctx.edit({ type: "save_part_types", label: "Define skylight with VLT", types: [{ typeId: skTypeId, definition: skDef.build() }] });
    equipment.place(ctx, { level, type: skTypeId, at: at(14000, 2500), height: mm(3000 + 2500 / 3), mark: "DL-SK1" });
    building.roof(ctx, { level, points: [at(17000, 0), at(22000, 0), at(22000, 5000), at(17000, 5000)], form: "flat", baseOffset: mm(3000) });

    const office = building.spaceInWalls(ctx, { level, inside: at(3000, 2500), number: "DL-1", name: "Office" });
    const alcove = building.spaceInWalls(ctx, { level, inside: at(8500, 2500), number: "DL-2", name: "Alcove" });
    const studio = building.spaceInWalls(ctx, { level, inside: at(14000, 2500), number: "DL-3", name: "Studio" });
    const store = building.spaceInWalls(ctx, { level, inside: at(19500, 2500), number: "DL-4", name: "Store" });
    const court = building.spaceInWalls(ctx, { level, inside: at(24000, 2500), number: "DL-5", name: "Court" });

    const overcast = building.daylight(ctx, { rooms: [office, alcove, studio, store, court], threshold: { daylightFactor: 0.02 } });
    const [o, a, st, s, c] = overcast.rooms;
    if (
      o?.state !== "checked" ||
      a?.state !== "checked" || a.borrowedApertureCount < 1 ||
      st?.state !== "checked" || !st.roofLight ||
      s?.reasons[0]?.code !== "no_glazing" ||
      c?.reasons[0]?.code !== "open_to_sky"
    ) {
      throw new Error(`The rooms read differently from the example: ${JSON.stringify(overcast.rooms.map((r) => [r.number, r.state, r.sources, r.reasons.map((x) => x.code)]))}`);
    }
    const pct = (f: number | null) => (f === null ? "-" : `${(f * 100).toFixed(2)} %`);
    const lux = (m: { value: number } | null) => (m ? `${Math.round(m.value)} lx` : "-");
    ctx.report("Overcast sky, 2 % threshold", overcast.rooms.map((r) => ({
      room: `${r.number} ${r.name}`, state: r.state, sources: r.sources,
      why: r.reasons.map((x) => x.message).join(" "),
      meanDf: pct(r.meanDf), minDf: pct(r.minDf), mean: lux(r.meanIlluminance), at2pct: r.shareAboveThreshold, points: r.grid.points.length,
    })));

    // The sun from the site: a blank model gets a sample site (Richmond, VA) first.
    if (!building.siteLocation(ctx).location) {
      building.setSiteLocation(ctx, { location: { latitudeDeg: 37.5407, longitudeDeg: -77.436, timeZoneOffsetHours: -5, label: "Sample site" } });
    }
    const sunny = building.daylight(ctx, { rooms: [office, studio], sky: { kind: "sunny", at: "2027-03-21T12:00" }, threshold: { illuminance: units.of("illuminance", 2000, "lx") } });
    const sun = sunny.sky.sun;
    ctx.report("Sunny sky, noon 21 March 2027", {
      used: sunny.sky.used, notes: sunny.notes.map((n) => n.message),
      sunAltitudeDeg: sun ? Math.round(units.in_(sun.altitude, "deg") * 10) / 10 : null,
      sunAzimuthDeg: sun ? Math.round(units.in_(sun.azimuth, "deg") * 10) / 10 : null,
      office: { mean: lux(sunny.rooms[0]?.meanIlluminance ?? null), at2000lx: sunny.rooms[0]?.shareAboveThreshold ?? null },
      studio: { mean: lux(sunny.rooms[1]?.meanIlluminance ?? null), at2000lx: sunny.rooms[1]?.shareAboveThreshold ?? null },
    });
  },
});
