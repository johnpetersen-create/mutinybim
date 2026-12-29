// SPDX-License-Identifier: Apache-2.0
import { building, defineScript, equipment, mechanical, routes, units } from "@permitzip/bim-script";

// The open end of the trunk carries 300 CFM up to the tap and 150 CFM beyond.
// This estimates path loss only. Connect a unit before reading fan ESP.
const ft = units.ft;
// Keep the sample clear of the Showcase building when run on the demo.
const at = (x: number, y: number) => ({ x: ft(1800 + x), y: ft(1700 + y) });

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Estimate duct losses to two diffusers while the fan connection is open." },
  reads: { levels: true, kinds: ["mep_system", "run_segment", "run_fitting", "part", "part_type", "load_point"], calc: ["mech.pressurization", "mech.duct_system_pressure"] },
  parameters: {},
  run(ctx) {
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const system = { id: "open-supply", kind: "supply_air", name: "Trial supply" } as const;
    const terminal = (x: number, y: number, mark: string) =>
      equipment.place(ctx, { level, type: "builtin:supply-diffuser-24@1", at: at(x, y), height: ft(8), mark, values: { airflow: 150 } });
    const main = routes.along(ctx, {
      id: "trunk", level, domain: "duct", system, size: routes.rect(units.in(14), units.in(10)), height: ft(10),
      points: [at(0, 0)], to: terminal(25, 0, "SD-A").connector("neck"),
    });
    routes.branch(ctx, {
      id: "branch", trunk: main.segment(1), level, domain: "duct", system, size: routes.round(units.in(8)),
      points: [at(12, 0), at(12, 9)], to: terminal(12, 9, "SD-B").connector("neck"),
    });
    ctx.report("Provisional duct loss", mechanical.airBalance(ctx, { system: system.id }).pressure);
    // A future diffuser can be a run-end load before its product is known.
    // This second duct has one open end and one 400 CFM load. Leave it unlined to compare across projects.
    const trial = { id: "future-supply", kind: "supply_air", name: "Future outlet" } as const;
    const duct = routes.along(ctx, {
      id: "future-leg", level, domain: "duct", system: trial, insulation: null, size: routes.round(units.in(10)), height: ft(10),
      points: [at(0, 25), at(100, 25)],
    });
    ctx.edit({ type: "create_load_point", points: [{ hostId: duct.segment(1), port: "end", mark: "Future S-3", values: { cfm: 400 } }] });
    ctx.report("Loss to a future diffuser", mechanical.airBalance(ctx, { system: trial.id }).pressure);
    ctx.label("Estimate supply loss to diffusers and a run-end load point");
  },
});
