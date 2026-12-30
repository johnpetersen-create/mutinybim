// SPDX-License-Identifier: Apache-2.0
// Run on a model that pins @permitzip/bim-pack-ohdoor (MUTINYBIM_OPT_IN_ADDONS=@permitzip/bim-pack-ohdoor).
// Places three sectional dock doors (standard, high lift, vertical lift) and one rolling coiling door
// along a warehouse wall, routes an overhead sprinkler pipe across the bay, checks clashes + clearance
// intrusions, and reads the overhead door schedule with generic planning clearances and electrical loads.
import { building, checks, defineScript, routes, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "element_type", "run_segment"] },
  parameters: {},
  run(ctx) {
    const level = ctx.model.levels()[0];
    if (!level) throw new Error("This example needs a level.");
    ctx.note({ publicNote: "Place commercial sectional and rolling overhead doors with generic planning clearances and an overhead coordination pipe." });
    const wall = building.wall(ctx, {
      level: level.name,
      from: { x: units.mm(0), y: units.mm(0) },
      to: { x: units.mm(24000), y: units.mm(0) },
      height: units.mm(7200),
      thickness: units.mm(250),
    });
    building.overheadDoor(ctx, {
      kind: "sectional", wall, along: units.mm(3500), width: units.ft(10), height: units.ft(10),
      mark: "OHD-1", liftType: "standard", operator: "trolley", operatorVoltageV: 120, operatorPhase: "1", operatorHp: 0.5,
    });
    building.overheadDoor(ctx, {
      kind: "sectional", wall, along: units.mm(9500), width: units.ft(10), height: units.ft(10),
      mark: "OHD-2", liftType: "high_lift", highLift: units.in(48), trackRadius: units.in(15),
      operator: "jackshaft", operatorSide: "right", operatorVoltageV: 208, operatorPhase: "3", operatorHp: 0.75,
    });
    building.overheadDoor(ctx, {
      kind: "sectional", wall, along: units.mm(15500), width: units.ft(10), height: units.ft(10),
      mark: "OHD-3", liftType: "vertical_lift", operator: "jackshaft", operatorSide: "right",
      operatorVoltageV: 208, operatorPhase: "3", operatorHp: 1,
    });
    building.overheadDoor(ctx, {
      kind: "rolling", wall, along: units.mm(21000), width: units.ft(10), height: units.ft(10),
      mark: "OHD-4", operator: "jackshaft", operatorSide: "right", operatorVoltageV: 208, operatorPhase: "3", operatorHp: 0.75,
    });
    routes.along(ctx, {
      level: level.name,
      domain: "pipe",
      size: routes.pipe(units.in(4), "black_steel"),
      system: { id: "dock-cw-main", kind: "domestic_cold_water", name: "Dock cold water main" },
      height: units.mm(4795),
      points: [{ x: units.mm(1500), y: units.mm(1925) }, { x: units.mm(22500), y: units.mm(1925) }],
    });
    const findings = checks.clashes(ctx, { ruleset: "issue", scope: "touched", maxFindings: 50 });
    ctx.report("Overhead door clearance & clash findings", findings.map((f) => ({ rule: f.rule, severity: f.severity, message: f.message })));
    ctx.report("Overhead door schedule", ctx.read("ohdoor.schedule", {}));
  },
});
