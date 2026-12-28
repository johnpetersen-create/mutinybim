// SPDX-License-Identifier: Apache-2.0
/**
 * A daylight study of three rooms in a row, typed (`building.daylight`).
 *
 * A 16 m by 5 m block split into three 5 m deep rooms. The office has a
 * 2.4 m window in its south wall; the store next to it has no glazing; the
 * court at the end has walls but no roof. Under a CIE overcast sky the office
 * gets a mean and minimum daylight factor and the share of its workplane at or
 * above 2 %, a threshold this script supplies: none is built in. The store is
 * listed as not checked (no glazing) and the court as not checked (open to the
 * sky), each with its reason. A sunny sky then places the sun from the site's
 * location at noon on 21 March 2027; a blank model gets a sample site first.
 *
 * A study, not a certification. Electric light is off. Changes nothing but the
 * sample rooms (and a site location when the model had none).
 *
 * Run it: `npm run example -- daylight-study`, or paste it to an assistant
 * connected to the MutinyBIM tool server.
 */
import { building, defineScript, units } from "@permitzip/bim-script";

const mm = units.mm;
const at = (x: number, y: number) => ({ x: mm(x), y: mm(y) });

export default defineScript({
  kind: "layout",
  // Light comes in through every wall, window and roof around a room: the study reads the whole model.
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.label("Daylight study of three rooms");
    ctx.note({ publicNote: "Build three sample rooms and study their daylight under an overcast and a sunny sky." });
    // High above anything else, so nothing nearby shades the sample.
    const level = building.level(ctx, { name: "Daylight study", elevation: units.m(200) });
    const walls = building.walls(ctx, { level, points: [at(0, 0), at(16000, 0), at(16000, 5000), at(0, 5000)], closed: true, thickness: mm(200), height: mm(3000) });
    building.wall(ctx, { level, from: at(6000, 0), to: at(6000, 5000), thickness: mm(150), height: mm(3000) });
    building.wall(ctx, { level, from: at(12000, 0), to: at(12000, 5000), thickness: mm(150), height: mm(3000) });
    // The office's window, in the south wall (element 1, from the south-west corner).
    building.window(ctx, { wall: walls.element(1), along: mm(3000), width: mm(2400), height: mm(1500), sill: mm(900), mark: "DL-W1" });
    // A roof over the office and the store only.
    building.roof(ctx, { level, points: [at(0, 0), at(12000, 0), at(12000, 5000), at(0, 5000)], form: "flat", baseOffset: mm(3000) });
    const office = building.spaceInWalls(ctx, { level, inside: at(3000, 2500), number: "DL-1", name: "Office" });
    const store = building.spaceInWalls(ctx, { level, inside: at(9000, 2500), number: "DL-2", name: "Store" });
    const court = building.spaceInWalls(ctx, { level, inside: at(14000, 2500), number: "DL-3", name: "Court" });

    const overcast = building.daylight(ctx, { rooms: [office, store, court], threshold: { daylightFactor: 0.02 } });
    const [o, s, c] = overcast.rooms;
    if (o?.state !== "checked" || s?.reasons[0]?.code !== "no_glazing" || c?.reasons[0]?.code !== "open_to_sky") {
      throw new Error(`The rooms read differently from the example: ${JSON.stringify(overcast.rooms.map((r) => [r.number, r.state, r.reasons.map((x) => x.code)]))}`);
    }
    const pct = (f: number | null) => (f === null ? "-" : `${(f * 100).toFixed(2)} %`);
    const lux = (m: { value: number } | null) => (m ? `${Math.round(m.value)} lx` : "-");
    ctx.report("Overcast sky, 2 % threshold", overcast.rooms.map((r) => ({
      room: `${r.number} ${r.name}`, state: r.state, why: r.reasons.map((x) => x.message).join(" "),
      meanDf: pct(r.meanDf), minDf: pct(r.minDf), mean: lux(r.meanIlluminance), at2pct: r.shareAboveThreshold, points: r.grid.points.length,
    })));

    // The sun from the site: a blank model gets a sample site (Richmond, VA) first.
    if (!building.siteLocation(ctx).location) {
      building.setSiteLocation(ctx, { location: { latitudeDeg: 37.5407, longitudeDeg: -77.436, timeZoneOffsetHours: -5, label: "Sample site" } });
    }
    const sunny = building.daylight(ctx, { rooms: [office], sky: { kind: "sunny", at: "2027-03-21T12:00" }, threshold: { illuminance: units.of("illuminance", 2000, "lx") } });
    const sun = sunny.sky.sun;
    ctx.report("Sunny sky, noon 21 March 2027", {
      used: sunny.sky.used, notes: sunny.notes.map((n) => n.message),
      sunAltitudeDeg: sun ? Math.round(units.in_(sun.altitude, "deg") * 10) / 10 : null,
      sunAzimuthDeg: sun ? Math.round(units.in_(sun.azimuth, "deg") * 10) / 10 : null,
      office: { mean: lux(sunny.rooms[0]?.meanIlluminance ?? null), at2000lx: sunny.rooms[0]?.shareAboveThreshold ?? null },
    });
  },
});
