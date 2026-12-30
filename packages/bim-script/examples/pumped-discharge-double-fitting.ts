// SPDX-License-Identifier: Apache-2.0
// Pumped-discharge fixtures on back-to-back double fittings (IPC 706.3; #1193).
//
// A clothes washer (marked with `plumbing.setPumpedDischarge(ctx, washer, true)`)
// and a lavatory drain into the same 2 in. sanitary stack from opposite sides.
// By default, `routes.branch` sees the pumped discharge and picks a long-turn
// `dwv.double_fixture_fitting` instead of a short-pattern `dwv.double_sanitary_tee`.
//
// Set `force_sanitary_tee: true` to force a short-pattern double sanitary tee
// and observe the `common-vent` finding citing IPC 706.3. Set
// `prohibit_pumped: false` to configure `plumbing.configureCodeRules` for a
// jurisdiction that does not apply the pumping-action restriction.
import { building, checks, defineScript, equipment, parts, plumbing, routes, units } from "@permitzip/bim-script";

const { ft } = units;
const inch = units.in;

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["part", "part_type", "run_segment", "run_fitting", "mep_system", "load_point", "service_catalog"] },
  parameters: {
    force_sanitary_tee: { type: "boolean", label: "Force a short-pattern double sanitary tee (triggers IPC 706.3)", default: false },
    prohibit_pumped: { type: "boolean", label: "Enforce IPC 706.3 pumped-discharge rule on double sanitary tees", default: true },
  },
  run(ctx, { force_sanitary_tee, prohibit_pumped }) {
    const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    // Clear of the Showcase campus on its own synthetic systems.
    const X = 218_000;
    const Y = 210_000;
    const pt = (xFt: number, yFt: number) => ({ x: units.mm(X + Math.round(units.in_(ft(xFt), "mm"))), y: units.mm(Y + Math.round(units.in_(ft(yFt), "mm"))) });
    const pvc = (d: number) => routes.pipe(inch(d), "pvc");

    if (prohibit_pumped === false) {
      plumbing.configureCodeRules(ctx, { venting: { doubleSanitaryTeeProhibitPumped: false } });
    }

    // Custom clothes washer part type: generic standpipe discharge, then flagged via plumbing.setPumpedDischarge.
    const washerBody = parts.part("Clothes washer", { type: "Standpipe", category: "plumbing_fixture" });
    washerBody.box({ length: inch(27), width: inch(28), height: inch(38) });
    washerBody.connector("bottom", { id: "w", label: "Waste", domain: "pipe", systemKind: "sanitary", shape: "round", diameter: inch(2), flowDirection: "out", endType: "plumbing_gas.no_hub" });
    const WASHER_TYPE = "example.clothes-washer-standpipe";
    ctx.edit({ type: "save_part_types", label: "Sample clothes washer", types: [{ typeId: WASHER_TYPE, definition: washerBody.build() }] });

    const sanitary = { id: ctx.id("pumped-double-san"), kind: "sanitary" as const, name: "Pumped double fitting sanitary" };
    const vent = { id: ctx.id("pumped-double-vent"), kind: "vent" as const, name: "Pumped double fitting vent" };

    // Vented 2 in. sanitary stack with base cleanout.
    const stack = routes.along(ctx, {
      level, domain: "pipe", system: sanitary, id: "demo-pumped-stack", size: pvc(2), height: ft(-4),
      points: [{ ...pt(0, 0), height: ft(-4) }, { ...pt(0, 0), height: ft(3) }],
    });
    routes.along(ctx, {
      level, domain: "pipe", system: vent, id: "demo-pumped-vtr", size: pvc(2), height: ft(10),
      from: routes.atRunEnd(stack.segment(1), "end"), points: [{ ...pt(0, 0), height: ft(10) }],
    });
    plumbing.placeAccessory(ctx, { segment: stack.segment(1), at: ft(1), kind: "cleanout_tee" });

    // Place clothes washer east and lavatory west of the stack, and mark the washer as pumped discharge.
    // The starter lavatory's waste is 20 mm behind its centre; offset it 20 mm at 180° so both wastes sit on y = Y.
    const washer = equipment.place(ctx, { id: "demo-pumped-cw", level, type: WASHER_TYPE, at: pt(2, 0), mark: "CW-1" });
    plumbing.setPumpedDischarge(ctx, washer, true);
    const lav = equipment.place(ctx, {
      id: "demo-pumped-lav",
      level,
      type: "builtin:plumbing-lavatory@1",
      at: { x: units.mm(X - Math.round(units.in_(ft(2), "mm"))), y: units.mm(Y + 20) },
      rotationDeg: 180,
      mark: "LAV-1",
    });

    const trap = { family: "dwv.fixture_p_trap", params: { seal_mm: 63.5 } };
    routes.branch(ctx, {
      level, domain: "pipe", system: sanitary, id: "demo-pumped-arm-cw",
      trunk: stack.segment(1), size: pvc(2), height: ft(-1),
      points: [pt(0, 0)], to: routes.atConnector(washer.id, "w"),
      fittings: { drain_turn_vh: trap },
    });
    routes.branch(ctx, {
      level, domain: "pipe", system: sanitary, id: "demo-pumped-arm-lav",
      trunk: stack.segment(1), size: pvc(1.5), height: ft(-1),
      points: [pt(0, 0)], to: routes.atConnector(lav.id, "w"),
      fittings: {
        drain_turn_vh: trap,
        ...(force_sanitary_tee ? { drain_branch_hv: { family: "dwv.double_sanitary_tee" } } : {}),
      },
    });

    const double = routes.hostedOn(ctx, stack.segment(1)).find((f) => f.double) ?? null;
    const venting = checks.clashReport(ctx, { onlyRules: ["common-vent", "trap-arm-length"], scope: "touched", detail: "compact", maxFindings: 20 });
    const rules = plumbing.getCodeRules(ctx);
    ctx.report("Pumped discharge on double fitting", {
      fitting: double,
      doubleSanitaryTeeProhibitPumped: rules.venting.doubleSanitaryTeeProhibitPumped,
      common_vent_findings: venting.total,
      messages: (venting.findings ?? []).map((f) => f.message),
    });

    ctx.note({ publicNote: "Connect a pumped-discharge clothes washer opposite a lavatory on one sanitary stack; default routing picks a long-turn double fixture fitting (IPC 706.3)." });
    ctx.label(force_sanitary_tee ? "Pumped discharge on forced double sanitary tee (IPC 706.3 check)" : "Pumped discharge on double fixture fitting (IPC 706.3)");
  },
});
