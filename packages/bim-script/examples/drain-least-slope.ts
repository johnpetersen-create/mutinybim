/**
 * Sanitary drains at the least fall IPC Table 704.1 allows: 1/8 in. per ft for 3 to 6 in. pipe, 1/16 from 8 in. up.
 *
 * The run is refused where the project asks for more: its own `minSlopes`
 * (`plumbing.configureCodeRules`), a code basis naming the UPC (708.1: 1/4 at 3 in., 1/8 at 8 in.), or a
 * grease waste system (IPC 704.1: 1/4 at any size). Storm and condensate drains stay at 1/8 or steeper.
 * With no `slope`, a 3 in. drain is drawn at 1/4 and an 8 in. one at 1/8. The model check
 * `large-drain-flat-slope` notes an 8 in. or larger drain laid flatter than 1/8: check the local code.
 */
import { building, defineScript, plumbing, routes, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "route",
  reads: { levels: true, kinds: ["run_segment", "service_catalog"] },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Two 3 in. drains: one at the 1/8 in. per ft minimum, one at the usual 1/4. Two 8 in. drains: one at the 1/16 minimum, one at the usual 1/8. Check that the local code allows 1/16." });
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
    const rules = plumbing.getCodeRules(ctx);
    const drain = (inches: number, y: number, slope?: { rise: ReturnType<typeof units.in>; per: ReturnType<typeof units.ft> }) =>
      routes.along(ctx, {
        level, domain: "pipe", size: routes.pipe(units.in(inches), "pvc"),
        system: { id: "least-slope-demo", kind: "sanitary", name: "Least slope demo" },
        points: [{ x: units.ft(700), y: units.ft(y) }, { x: units.ft(712), y: units.ft(y) }],
        height: units.ft(-1), flow: "with_points", ...(slope ? { slope } : {}),
      });
    const flat = drain(3, 720, { rise: units.in(0.125), per: units.ft(1) });
    const usual = drain(3, 724);
    const largeFlat = drain(8, 730, { rise: units.in(0.0625), per: units.ft(1) });
    const largeUsual = drain(8, 736);
    ctx.report("Drain slopes", { codeBasis: rules.codeBasis, minSlopes: rules.drainage.minSlopes, atMinimum: flat.segment(1), atUsualSlope: usual.segment(1), largeAtMinimum: largeFlat.segment(1), largeAtUsualSlope: largeUsual.segment(1) });
  },
});
