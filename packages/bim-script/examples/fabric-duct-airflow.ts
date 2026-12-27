// SPDX-License-Identifier: Apache-2.0
/**
 * A fabric (textile) duct: how many outlets it needs, what each one delivers,
 * and its airflow and static pressure on the unit that feeds it.
 *
 * A fabric duct is a long air terminal. Air leaves along its length through
 * orifices, nozzles, micro-perforation or the cloth itself. As it leaves, the
 * duct slows down and some velocity pressure returns as static pressure, so
 * the outlets don't all deliver the same airflow. This script:
 *   1. draws one 20 in. x 40 ft duct as an air terminal and runs a unit to it;
 *   2. finds how many 2 in. orifices pass 1,600 CFM at 0.5 in. w.g.
 *      (`mechanical.fabricDuctOutlets`);
 *   3. solves every outlet and puts the result on the placed duct
 *      (`mechanical.fabricDuct`): its airflow goes up the duct run, the static
 *      pressure it needs goes into the unit's external static pressure;
 *   4. lists it on a fabric duct schedule.
 *
 * Nothing is built in for a product. Each coefficient has a source, or says
 * `assumed: true`, and then the result and the schedule name it. The two
 * assumed here are placeholders: get the discharge coefficient and the jet
 * constant from the manufacturer's test report.
 *
 * Run it: `npm run example -- fabric-duct-airflow`.
 */
import { building, defineScript, documents, equipment, mechanical, parts, routes, units } from "@permitzip/bim-script";

const ft = units.ft;
const inch = units.in;
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });

const CFM = 1600;
const DIAMETER = inch(20);
const LENGTH = ft(40);
/** Static pressure the unit can spare at the fabric duct's inlet, in. w.g. */
const STATIC = 0.5;
/** The bottom of the fabric duct above the floor, and its centerline. */
const BOTTOM_FT = 14;
const CENTER_FT = BOTTOM_FT + 10 / 12;

const roughness = { value: ft(0.0004), source: "ASHRAE Handbook—HVAC Applications (2023), ch. 58: coated polyester, no internal frame" } as const;
const dischargeCoefficient = { value: 0.65, assumed: true } as const;

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Lay out a fabric duct's outlets and put its airflow and static pressure on the unit that feeds it." },
  reads: { levels: true, kinds: ["mep_system", "run_segment", "run_fitting", "part", "part_type", "load_point", "service_catalog"], calc: ["mech.fabric_duct_airflow", "mech.fabric_duct_outlets", "mech.pressurization", "mech.duct_system_pressure"] },
  parameters: {},
  run(ctx) {
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: ft(0) });

    // 1. The fabric duct as an air terminal, with a round inlet at one end.
    const sock = parts.part("Fabric duct", { type: "20 in. x 40 ft", category: "air_terminal" });
    sock.cylinder({ diameter: DIAMETER, length: LENGTH, axis: "x" });
    sock.connector("back", { id: "inlet", label: "Inlet", domain: "duct", systemKind: "supply_air", shape: "round", diameter: DIAMETER, flowDirection: "in" });
    ctx.edit({ type: "save_part_types", label: "Fabric duct, 20 in. x 40 ft", types: [{ typeId: "example.fabric-duct-20x40", definition: sock.build() }] });

    const rtu = equipment.place(ctx, { level, type: "builtin:rtu-5-ton@3", at: at(0, 0), height: ft(18), mark: "RTU-1" });
    const duct = equipment.place(ctx, { level, type: "example.fabric-duct-20x40", at: at(40, 0), height: ft(BOTTOM_FT), mark: "FD-1" });
    const run = routes.along(ctx, {
      id: "sa-fabric",
      level,
      domain: "duct",
      size: routes.round(DIAMETER),
      system: { id: "sa-1", kind: "supply_air", name: "Supply Air" },
      height: ft(CENTER_FT),
      from: rtu.connector("supply"),
      to: duct.connector("inlet"),
      points: [],
    });

    // 2. The fewest 2 in. orifices, in rows at 5 and 7 o'clock, that pass the airflow at that static pressure.
    const outlets = mechanical.fabricDuctOutlets(ctx, { diameter: DIAMETER, length: LENGTH, cfm: CFM, roughness, staticPressure: STATIC, clocks: [5, 7], outletDiameter: inch(2), dischargeCoefficient });

    // 3. Every outlet, the pressure along the duct, throw, and the air speed at head height. `part` puts it on FD-1.
    const jet = { constant: { value: 6, assumed: true }, area: "free" } as const;
    const solved = mechanical.fabricDuct(ctx, {
      part: duct,
      diameter: DIAMETER,
      length: LENGTH,
      cfm: CFM,
      staticPressure: STATIC,
      roughness,
      rows: [5, 7].map((clock) => ({ clock, outlet: "orifice" as const, diameter: inch(2), count: outlets.outletsPerRow, dischargeCoefficient, jet })),
      terminalVelocity: units.of("velocity", 50, "ft/min"),
      bottomHeight: ft(BOTTOM_FT),
      speedAtHeight: ft(6),
    });

    // The unit's external static pressure now counts the duct run and what the fabric duct needs.
    const pressure = mechanical.airBalance(ctx, { system: "sa-1" }).pressure;

    // 4. The schedule: airflow, outlets, static pressure, spread, throw, and what is assumed.
    documents.schedule(ctx, { template: "mechanical:schedule_template:fabric_duct_schedule", name: "Fabric duct schedule" });

    ctx.report("fabricDuct", {
      outletsPerRow: outlets.outletsPerRow,
      inletStaticInWc: solved.inletStaticInWc,
      endStaticInWc: solved.endStaticInWc,
      airflow: solved.rows.map((r) => ({ row: r.name, first: r.outlets[0]?.cfm, last: r.outlets[r.outlets.length - 1]?.cfm, spreadPct: r.unevennessPct, throwFt: r.rowThrowFt, headHeightFpm: r.rowSpeedAtHeightFpm })),
      ductRunCfm: solved.placed?.upstream?.cfm,
      unitExternalStaticInWc: pressure?.requiredEspInWc,
      assumed: solved.assumed,
      issues: solved.issues.map((i) => i.message),
      placed: { duct: duct.id, firstSegment: run.segment(1) },
    });
    ctx.label(`FD-1: ${outlets.outletCount} outlets deliver ${CFM} CFM and need ${solved.inletStaticInWc.toFixed(2)} in. w.g. at the inlet`);
  },
});
