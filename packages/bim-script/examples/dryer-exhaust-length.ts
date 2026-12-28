// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- dryer-exhaust-length
 * Checks one dryer exhaust duct against two length rules. The limits and allowances here are example inputs: take the real
 * ones from the dryer's installation instructions, the code your jurisdiction adopted, or the power ventilator's instructions.
 */
import { building, defineScript, equipment, mechanical, parts, routes, units, type DryerExhaustSpec } from "@permitzip/bim-script";

const { ft } = units;
const inch = units.in;
const ductHeight = ft(8);

const bases: readonly DryerExhaustSpec["basis"][] = [
  {
    kind: "dryer_manufacturer", source: "Example only: installation instructions, exhaust length table", maxLength: ft(40), ductDiameter: inch(4), transitionCounts: false, maxTransition: ft(8),
    fittingSource: "Example only: the same table", fittings: [{ angleDeg: 90, construction: "smooth", allowance: ft(4) }],
  },
  {
    kind: "adopted_code", source: "Example only: a shorter adopted length", maxLength: ft(20), ductDiameter: inch(4), transitionCounts: false, maxTransition: ft(8),
    fittingSource: "Example only: a table by radius", fittings: [{ angleDeg: 90, construction: "smooth", radius: inch(6), allowance: ft(2) }],
  },
];

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Duct a clothes dryer to a wall cap and check the duct's length." },
  reads: { levels: true, kinds: ["wall", "opening", "mep_system", "run_segment", "run_fitting", "part", "part_type"], calc: ["mech.dryer_exhaust_length"] },
  parameters: {},
  run(ctx) {
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const wall = building.wall(ctx, { level, from: { x: ft(0), y: ft(0) }, to: { x: ft(20), y: ft(0) }, thickness: inch(6), height: ft(10) });
    building.wallOpening(ctx, { wall, along: ft(4), diameter: inch(4.5), sill: units.mm(8 * 304.8 - 2.25 * 25.4), mark: "WO-1" });

    const drawn = parts.part("Clothes dryer", { type: "Example, 4 in. exhaust", category: "mechanical_equipment" });
    drawn.box({ length: inch(27), width: inch(28), height: inch(36) });
    drawn.connector("top", { id: "exhaust", label: "Exhaust", domain: "duct", systemKind: "exhaust_air", shape: "round", diameter: inch(4), flowDirection: "out" });
    ctx.edit({ type: "save_part_types", label: "Clothes dryer", types: [{ typeId: "example.clothes-dryer", definition: drawn.build() }] });
    const dryer = equipment.place(ctx, { level, type: "example.clothes-dryer", at: { x: ft(14), y: ft(4) }, mark: "CD-1" });
    // The cap's collar is half its 7 in. hood above its height, and its sleeve runs 8 in. back through the wall.
    const cap = equipment.place(ctx, { level, type: "builtin:dryer-wall-cap-4@1", onWall: { wall, along: ft(4), side: -1 }, height: units.mm(8 * 304.8 - 3.5 * 25.4), mark: "WC-1", values: { room: "Laundry" } });
    routes.along(ctx, {
      level, domain: "duct", size: routes.round(inch(4)), system: { id: ctx.id("dryer-exhaust"), kind: "exhaust_air", name: "Dryer exhaust" }, height: ductHeight,
      from: routes.atConnector(dryer.id, "exhaust"), points: [{ x: ft(4), y: ft(4) }], to: routes.atConnector(cap.id, "inlet"),
      fittings: { elbow_round: { family: "duct.elbow.round_smooth", params: { r_over_w: 1.5 } } },
    });

    const route = { start: dryer.id, terminal: cap.id, terminalDuct: inch(8) };
    const check = (label: string, spec: DryerExhaustSpec) => {
      const answer = mechanical.dryerExhaustLength(ctx, spec);
      if (!answer.ok) throw new Error(answer.reason);
      ctx.report(label, { ...Object.fromEntries(answer.run.values.map((v) => [v.key, v.value])), issues: answer.run.issues.map((i) => i.message) });
    };
    const [maker, code] = bases;
    if (!maker || !code) return;
    check("Dryer maker's length", { basis: maker, route, transitionDuct: ft(5) });
    check("Adopted length", { basis: code, route, transitionDuct: ft(5) });
    // Nobody has said whether there is a transition duct.
    check("Transition duct not stated", { basis: maker, route });
    ctx.label("Dryer exhaust duct");
  },
});
