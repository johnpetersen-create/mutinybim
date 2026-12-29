// SPDX-License-Identifier: Apache-2.0
// Run npm run example -- compressed-air-loop. All dimensions, K values and loads are synthetic.
// Give each span the sum of its fittings' and devices' K values at that span's velocity.
import { building, defineScript, plumbing, routes, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["mep_system", "run_segment", "run_fitting", "part", "load_point"] },
  parameters: {},
  run(ctx) {
    const { mm, of } = units;
    // On Showcase, measure the actual P-146 runs. In a blank model, draw the example.
    const network = () => {
      if (ctx.model.find("p146-air")) {
        const existing = (name: string) => ({ segment: (n: number) => `p146-${name}-s${n}` });
        return { system: "p146-air", ring: existing("ring"), feed: existing("feed"), west: existing("west"), east: existing("east") };
      }
      const level = building.level(ctx, { name: "Air ring", elevation: mm(0) });
      const system = { id: "demo-ca", kind: "compressed_air", name: "Shop air" } as const;
      const run = { level, domain: "pipe", size: routes.pipe(units.in(1), "copper"), system, insulation: null } as const;
      const at = (x: number, y: number) => ({ x: mm(x), y: mm(y) });
      const ring = routes.along(ctx, { ...run, id: "ca-ring", height: mm(2800),
        points: [at(0, 0), at(10000, 0), at(10000, 8000), at(0, 8000), at(0, 500)] });
      routes.trimExtend(ctx, { mode: "corner", primaryId: ring.segment(1), targetIds: [ring.segment(4)] });
      const feed = routes.branch(ctx, { ...run, id: "ca-feed", trunk: ring.segment(1), points: [at(5000, 0), at(5000, -2000)] });
      const west = routes.branch(ctx, { ...run, id: "ca-west", trunk: ring.segment(3), points: [at(2500, 8000), at(2500, 10000)] });
      const east = routes.branch(ctx, { ...run, id: "ca-east", trunk: ring.segment(3), points: [at(7500, 8000), at(7500, 10000)] });
      return { system: system.id, ring, feed, west, east };
    };
    const { system, ring, feed, west, east } = network();
    const pipe = (segment: string, localK: number[]) => ({ segment, bore: mm(25), roughness: mm(0.002), localK });
    const psi = (n: number) => of("pressure", n, "psi");
    const load = (segment: string, scfm: number) => ({ segment, end: "end" as const, standardFlow: of("flow_air", scfm, "cfm"), minimumGauge: psi(95) });
    const solve = (eastScfm: number) => plumbing.compressedAirLoop(ctx, {
      system, source: { segment: feed.segment(1), end: "end", pressure: psi(100), reference: "gauge" },
      temperature: of("temperature", 25, "degC"), atmosphericPressure: of("pressure", 101325, "Pa"),
      standardTemperature: of("temperature", 20, "degC"), standardPressure: of("pressure", 101325, "Pa"),
      loads: [load(west.segment(1), 20), load(east.segment(1), eastScfm)],
      pipes: [pipe(ring.segment(1), [0.4, 0.4]), pipe(ring.segment(2), [1.2]), pipe(ring.segment(3), [0.4, 0.2, 0.4]),
        pipe(ring.segment(4), [1.2]), pipe(feed.segment(1), [1]), pipe(west.segment(1), [1]), pipe(east.segment(1), [1])],
    });
    const report = solve(35);
    ctx.report("Total SCFM", units.in_(report.totalStandardFlow, "cfm"));
    ctx.report("Maximum drop in psi", units.in_(report.maximumDrop, "psi"));
    ctx.report("Outlet pressures", report.outlets);
    ctx.report("Pipe spans", report.spans);
    ctx.report("Basis", report.basis);
    ctx.report("Warnings", report.warnings);
    ctx.report("Outlet pressures with east idle", solve(0).outlets);
  },
});
