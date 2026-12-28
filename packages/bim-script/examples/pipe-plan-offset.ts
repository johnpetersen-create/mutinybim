/** Recover a level pipe leg that was aimed at 41° by drawing a 0°/45° offset. */
import { building, defineScript, documents, drafting, routes, units } from "@permitzip/bim-script";

const point = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });

export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {
    off_angle: { type: "boolean", label: "Try the invalid direct route", default: false },
    rise: { type: "boolean", label: "Raise the last leg by 127 mm after 100 mm of straight pipe", default: false },
  },
  run(ctx, { off_angle, rise }) {
    const level = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
    const origin = 60_000;
    const run = 6096;
    const heading = 41 * Math.PI / 180;
    const dx = run * Math.cos(heading);
    const dy = run * Math.sin(heading);
    // At 45°, the second leg's X and Y contributions are identical.
    const k = dx - dy;
    const first = point(origin, origin);
    const turn = point(origin + k, origin);
    const last = point(origin + dx, origin + dy);
    ctx.note({ publicNote: "Demonstrate the two-leg plan offset for a 41 degree domestic-water run." });
    const pipe = routes.along(ctx, { id: "offset-demo", level, domain: "pipe", size: routes.pipe(units.in(1), "pex"),
      system: { id: "offset-demo-water", kind: "domestic_cold_water", name: "Offset sample water" },
      // Continuous PEX field bend. Check the tubing instructions, coil direction and straight lengths.
      // At 8 times the 1-1/8 in outside diameter, the 9 in radius takes 9 tan(22.5°) in off each leg.
      // The 100 mm lead before the optional rise fits a jointed elbow but not both the bend and the rise elbow.
      fittings: rise ? undefined : { pipe_elbow_45: { family: "pipe.water.pex_bend_45", params: { r_over_d: 8 } } },
      height: units.ft(9), points: off_angle ? [first, last] : [first, turn, last] });
    if (rise) {
      ctx.edit({ type: "offset_run", segmentId: pipe.segment(2), idPrefix: "offset-rise",
        atMm: 100, offset: { x: 0, y: 0, z: 127 }, style: "90" });
    }

    const detail = drafting.view(ctx, { name: "Pipe plan offset correction", scale: 24, discipline: "plumbing" });
    const a = point(0, 0), b = point(k, 0), c = point(dx, dy);
    drafting.line(ctx, { view: detail, from: a, to: c, lineStyle: "hidden" });
    drafting.line(ctx, { view: detail, from: a, to: b, lineStyle: "wide", colour: "#1d4ed8" });
    drafting.line(ctx, { view: detail, from: b, to: c, lineStyle: "wide", colour: "#1d4ed8" });
    drafting.note(ctx, { view: detail, at: point(0, dy + 700),
      text: rise ? "DASHED DIRECT LEG REFUSED. SOLID PLAN OFFSET WITH A 45 DEGREE ELBOW."
        : "DASHED DIRECT LEG REFUSED. SOLID TANGENTS TO A 45 DEGREE PEX FIELD BEND, 9 IN RADIUS." });
    if (rise) drafting.note(ctx, { view: detail, at: point(0, dy + 950),
      text: "127 MM RISE 100 MM AFTER THE TURN. CHECK THE SPACE TAKEN BY BOTH ELBOWS." });
    drafting.fitCrop(ctx, detail);
    const sheet = documents.sheet(ctx, { number: "P-904", name: "Pipe plan offset", discipline: "plumbing" });
    documents.place(ctx, sheet, detail, point(240, 150));
  },
});
