/**
 * A 3 in. sanitary drain at 1/8 in. per ft, the least IPC Table 704.1 allows for 3 to 6 in. pipe.
 *
 * The run is refused where the project asks for more: its own `minSlopes`
 * (`plumbing.configureCodeRules`), a code basis naming the UPC (708.1: 1/4 at 3 in.), or a grease
 * waste system (IPC 704.1: 1/4 at any size). With no `slope`, a 3 in. drain is drawn at 1/4.
 */
import { building, defineScript, plumbing, routes, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "route",
  reads: { levels: true, kinds: ["run_segment", "service_catalog"] },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Two 3 in. drains side by side: one at the 1/8 in. per ft minimum, one at the usual 1/4." });
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
    const rules = plumbing.getCodeRules(ctx);
    const drain = (y: number, slope?: { rise: ReturnType<typeof units.in>; per: ReturnType<typeof units.ft> }) =>
      routes.along(ctx, {
        level, domain: "pipe", size: routes.pipe(units.in(3), "pvc"),
        system: { id: "least-slope-demo", kind: "sanitary", name: "Least slope demo" },
        points: [{ x: units.ft(700), y: units.ft(y) }, { x: units.ft(712), y: units.ft(y) }],
        height: units.ft(-1), flow: "with_points", ...(slope ? { slope } : {}),
      });
    const flat = drain(720, { rise: units.in(0.125), per: units.ft(1) });
    const usual = drain(724);
    ctx.report("Drain slopes", { codeBasis: rules.codeBasis, minSlopes: rules.drainage.minSlopes, atMinimum: flat.segment(1), atUsualSlope: usual.segment(1) });
  },
});
