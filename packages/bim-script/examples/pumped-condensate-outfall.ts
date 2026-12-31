// SPDX-License-Identifier: Apache-2.0
// Pumped condensate drain to a storm outfall terminal across levels (#1122).
// Run with `bim_run_script` or `npm run example -- pumped-condensate-outfall`.
import { building, checks, defineScript, equipment, parts, routes, units } from "@permitzip/bim-script";

const { ft } = units;
const inch = units.in;
const at = (x: number, y: number) => ({ x: ft(640 + x), y: ft(690 + y) });
const AHU_TYPE = "example.ahu-condensate-1122";
const SMALL_PUMP_TYPE = "example.condensate-pump-quarter-in";

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Route an upper-level AHU primary condensate drain into a pump, across levels into a stack, and out to a storm outfall terminal." },
  reads: { levels: true, kinds: ["part", "part_type", "mep_system", "run_segment", "run_fitting"] },
  parameters: {},
  run(ctx) {
    const L1 = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const L2 = building.level(ctx, { name: "Level 2", elevation: ft(12) });

    // Synthetic AHU (3/4" gravity primary drain) and condensate pump (1/4" gravity inlet, 3/4" pumped discharge).
    const ahuDef = parts.part("Air handling unit", { category: "mechanical_equipment", type: "Condensate demo" });
    ahuDef.box({ length: inch(40), width: inch(20), height: inch(24) });
    ahuDef.connector("front", { id: "condensate", label: "Primary condensate", domain: "pipe", systemKind: "condensate", shape: "round", diameter: inch(0.75), flowDirection: "out" });

    const pumpDef = parts.part("Condensate pump", { category: "pipe_accessory", type: "1/4 in. inlet demo" });
    pumpDef.box({ length: inch(10), width: inch(6), height: inch(6) });
    pumpDef.connector("back", { id: "in", label: "Pump inlet", domain: "pipe", systemKind: "condensate", shape: "round", diameter: inch(0.25), flowDirection: "in" });
    pumpDef.connector("top", { id: "out", label: "Pumped discharge", domain: "pipe", systemKind: "condensate", shape: "round", diameter: inch(0.75), flowDirection: "out" });

    ctx.edit({
      type: "save_part_types",
      label: "Condensate demo parts",
      types: [
        { typeId: AHU_TYPE, definition: ahuDef.build() },
        { typeId: SMALL_PUMP_TYPE, definition: pumpDef.build() },
      ],
    });

    const system = { id: "cd-outfall-demo", kind: "condensate", name: "Condensate Drain" } as const;
    const slope = { rise: inch(0.25), per: ft(1) };
    const pipe34 = routes.pipe(inch(0.75), "pvc");
    const pipe15 = routes.pipe(inch(1.5), "pvc");

    // 1. Outfall terminal on Level 1 (to storm), fed by a main and a multi-story stack hosted on Level 1.
    const outfall = equipment.place(ctx, {
      level: L1,
      type: "builtin:plumbing-drain-outfall@1",
      at: at(30, 6),
      height: ft(2),
      mark: "POC-1",
      values: { outfall_destination: "to_storm", outfall_label: "EX. STORM" },
    });
    const stack = routes.along(ctx, {
      id: "cd-stack",
      level: L1,
      domain: "pipe",
      size: pipe15,
      system,
      height: ft(18),
      slope,
      points: [at(14, 6), { ...at(14, 6), height: ft(2) }, at(26, 6)],
      to: routes.atConnector(outfall.id, "in"),
    });
    // Cap the open top of the condensate stack.
    routes.capEnd(ctx, { at: routes.atRunEnd(stack.segment(1), "start") });

    // 2. AHU (outlet at 2'-6") and 1/4"-inlet condensate pump (inlet at 1'-3") on Level 2.
    const ahu = equipment.place(ctx, { level: L2, type: AHU_TYPE, at: at(0, 0), height: ft(1.5), mark: "AHU-2" });
    const pump = equipment.place(ctx, { level: L2, type: SMALL_PUMP_TYPE, at: at(6, 0), height: ft(1), mark: "CP-2" });

    // 3/4" gravity primary drain into the pump's 1/4" inlet (allowed: indirect/pump inlet).
    const primary = routes.along(ctx, {
      id: "cd-primary",
      level: L2,
      domain: "pipe",
      size: pipe34,
      system,
      slope,
      from: routes.atConnector(ahu.id, "condensate"),
      to: routes.atConnector(pump.id, "in"),
      points: [{ ...at(4, 0), height: inch(15) }],
    });

    // 3. Pumped discharge on Level 2 connected across levels into the Level 1 stack.
    const liftId = routes.connectInto(ctx, {
      id: "cd-lift",
      from: [{ elementId: pump.id, port: "out" }],
      into: stack.segment(1),
    });

    // 4. Sloped gravity branch off the stack (Level 1 portion, 12 ft down to 2 ft): RouteHandle reports exact resolved heights.
    const transfer = routes.branch(ctx, {
      id: "cd-transfer",
      trunk: stack.segment(2),
      level: L1,
      domain: "pipe",
      size: pipe15,
      system,
      height: ft(9),
      slope,
      flow: "against_points",
      capEnd: true,
      points: [at(14, 6), at(14, -6)],
    });

    const open = checks.openEnds(ctx, { domains: ["pipe"] });
    ctx.report("pumped-condensate-outfall", {
      outfall: outfall.id,
      liftId,
      primaryStartIn: primary.startHeight ? Math.round(units.in_(primary.startHeight, "in") * 100) / 100 : null,
      primaryEndIn: primary.endHeight ? Math.round(units.in_(primary.endHeight, "in") * 100) / 100 : null,
      transferStartIn: transfer.startHeight ? Math.round(units.in_(transfer.startHeight, "in") * 100) / 100 : null,
      transferEndIn: transfer.endHeight ? Math.round(units.in_(transfer.endHeight, "in") * 100) / 100 : null,
      openPipeEnds: open.total,
    });
    ctx.label("Pumped condensate routed across levels to storm outfall POC-1");
  },
});
