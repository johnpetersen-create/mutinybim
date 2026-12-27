/**
 * A site storm drain that falls at the slope the script gives it: 12 in. pipe,
 * two reaches round a bend, 0.5% from the first point down. The first point
 * holds the height, so its centreline runs from -6.00 ft to -6.50 ft over 100 ft,
 * and the site utility read (`civil.siteUtilities`) gives the same slope.
 *
 * The site services (`civil.storm`, `civil.sanitary`) have no minimum slope of
 * their own. With no `slope` they are drawn level, and a `flow` on its own is
 * refused. Site water and gas run as drawn, so they refuse a slope.
 *
 * Run: npm run example -- site-drain-slope
 */
import { building, civil, defineScript, routes, units } from "@permitzip/bim-script";

const ft = units.ft;
const at = (x: number, y: number) => ({ x: ft(800 + x), y: ft(800 + y) });

export default defineScript({
  kind: "route",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Draw a synthetic site storm drain at 0.5% and read its fall back." });
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Site datum", elevation: ft(0) });
    const drain = routes.along(ctx, {
      id: "demo-site-drain", level, domain: "pipe", size: routes.pipe(units.in(12), "pvc"),
      system: { id: "demo-site-storm", kind: "civil.storm", name: "Demo site storm" },
      height: ft(-6), slope: { rise: ft(0.5), per: ft(100) }, flow: "with_points",
      points: [at(0, 0), at(60, 0), at(60, 40)],
    });
    const read = civil.siteUtilities(ctx) as { pipes: { segmentId: string; slope_pct: number }[] };
    ctx.report("Site drain fall", [1, 2].map((n) => {
      const pipe = ctx.model.get(drain.segment(n));
      if (pipe.kind !== "run_segment") throw new Error(`${pipe.id} is not a pipe`);
      const slopePct = read.pipes.find((row) => row.segmentId === pipe.id)?.slope_pct;
      return { id: pipe.id, upstreamFt: pipe.start.z / 304.8, downstreamFt: pipe.end.z / 304.8, slopePct };
    }));
    ctx.label("Site storm drain at 0.5%");
  },
});
