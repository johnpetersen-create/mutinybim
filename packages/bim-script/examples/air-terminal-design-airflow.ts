// SPDX-License-Identifier: Apache-2.0
/**
 * Air terminal design airflow: bath exhaust grilles on an ERV exhaust run.
 *
 * The grilles are a library part drawn without an `airflow` parameter (a
 * plain 6x6 ceiling grille: a face and a neck). `mechanical.connectDiffusers`
 * gives each one a design airflow (`cfm`) and connects it into the exhaust
 * run in one step. A part whose type has no `airflow` parameter keeps the
 * value as `mechanical.airflow`, the same key the Mechanical add-on's own
 * terminals keep, and its neck carries it up the run: the run upstream of
 * all three grilles carries 150 CFM, and `mechanical.sizeDucts` sizes it
 * from that flow without being told a CFM.
 *
 * 50 CFM per bath is a common intermittent bath exhaust rate; check the code
 * and the project's engineer for the rate that applies.
 *
 * Run it: `npm run example -- air-terminal-design-airflow`.
 */
import { building, defineScript, equipment, mechanical, parts, routes, units } from "@permitzip/bim-script";

const ft = units.ft;
const inch = units.in;
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });

/** Design exhaust per bath. */
const BATH_CFM = 50;

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Give bath exhaust grilles a design airflow and connect them into the ERV exhaust run." },
  reads: { levels: true, kinds: ["mep_system", "run_segment", "run_fitting", "part", "part_type"] },
  parameters: {},
  run(ctx) {
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: ft(0) });

    // 1. A 6x6 ceiling exhaust grille with a 4 in. neck and no airflow parameter.
    const grille = parts.part("Exhaust grille, ceiling", { type: "6x6, 4 in. neck", category: "air_terminal" });
    grille.box({ length: inch(6), width: inch(6), height: inch(2) });
    grille.connector("top", { id: "neck", label: "Neck", domain: "duct", systemKind: "exhaust_air", shape: "round", diameter: inch(4) });
    ctx.edit({ type: "save_part_types", label: "Exhaust grille, 6x6", types: [{ typeId: "example.exhaust-grille-6x6", definition: grille.build() }] });

    // 2. The ERV's exhaust run above the ceiling, 6 in. round at 10 ft.
    const ea = routes.along(ctx, {
      id: "ea-baths",
      level,
      domain: "duct",
      size: routes.round(inch(6)),
      system: { id: "ea-erv", kind: "exhaust_air", name: "ERV exhaust" },
      height: ft(10),
      points: [at(0, 0), at(36, 0)],
    });

    // 3. One grille per bath in the ceiling at 9 ft.
    const grilles = [8, 18, 28].map((x, i) =>
      equipment.place(ctx, { level, type: "example.exhaust-grille-6x6", at: at(x, 4), height: ft(9), mark: `EG-${i + 1}` }),
    );

    // 4. Design airflow on each grille and connected into the run, in one step.
    const connected = mechanical.connectDiffusers(ctx, { from: grilles.map((part) => ({ part, cfm: BATH_CFM })), into: ea.segment(1) });

    // 5. Size the run from the flow the grilles put on it (no cfm given).
    const sized = mechanical.sizeDucts(ctx, { segments: [ea.segment(1)], shape: "round" });

    ctx.report("airflow", {
      grilles: connected.terminals.map((t) => ({ id: t.elementId, cfm: t.cfm })),
      runCfm: sized.segments[0]?.cfm,
      suggested: sized.segments[0]?.suggested,
    });
    ctx.label(`${grilles.length} bath exhaust grilles at ${BATH_CFM} CFM each on the ERV exhaust run`);
  },
});
