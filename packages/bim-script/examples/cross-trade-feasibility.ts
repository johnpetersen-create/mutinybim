// Cross-trade checkpoint feasibility and inherited edit-lock check (#886).
// Routes a supply duct near an electrical panelboard while inheriting a parent
// structural edit lock, verifies that a duct clearing solids but entering the
// panel's NEC 110.26 working space fails naming both element IDs, and shows
// how missing links produce explicit unknown.
import { building, checks, defineScript, equipment, routes, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "route",
  reads: { all: true },
  parameters: {
    enterWorkingSpace: { type: "boolean", label: "Enter working space", default: true, description: "Route the duct through the panel's NEC 110.26 working space (triggers fail citing both IDs)" },
    simulateMissingLink: { type: "boolean", label: "Simulate missing link", default: false, description: "Report an unread linked reference model (produces unknown rather than pass)" },
  },
  run(ctx, p) {
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { id: "L1", name: "Level 1", elevation: units.ft(0) });
    const at = (xFt: number, yFt: number) => ({ x: units.ft(xFt), y: units.ft(yFt) });

    // Place a 208V panelboard whose NEC 110.26 working space extends 36 in. in front of its door (+Y).
    const panel = equipment.place(ctx, {
      id: "lp-feasibility",
      type: "builtin:panelboard-225-mcb@3",
      level,
      at: at(20, 20),
      height: units.in(48),
      mark: "LP-FEAS",
    });

    // Parent study locks existing structure; child scope inherits that lock and requires clearances + hard clashes.
    const parentPolicy = {
      scopeId: "building-coordination",
      editLocks: {
        scopeId: "building-coordination",
        locks: [{ id: "lock-structure", selector: { categories: ["structure"] }, reason: "Existing building structure is fixed" }],
      },
      requiredChecks: ["clearance-intrusion", "clash-hard"],
    };

    // Route a supply duct either through the panel working space (y = 21.5 ft, z = 5 ft — clears panel solid!)
    // or clear of the working space (y = 26 ft, z = 9 ft).
    const ductY = p.enterWorkingSpace ? 21.5 : 26;
    const ductZ = p.enterWorkingSpace ? 5 : 9;
    const run = routes.along(ctx, {
      level,
      domain: "duct",
      size: routes.rect(units.in(12), units.in(8)),
      system: { id: "sys-feas-sa", name: "Feasibility Supply", kind: "supply_air" },
      height: units.ft(ductZ),
      points: [at(16, ductY), at(24, ductY)],
      capEnd: true,
    });

    const report = checks.feasibility(ctx, {
      policy: {
        scopeId: "duct-reroute-trial",
        parent: parentPolicy,
      },
      includeConnectivity: false,
      ...(p.simulateMissingLink ? { missingLinks: ["Arch_Linked.ifc"] } : {}),
    });

    ctx.report("Feasibility checkpoint", {
      verdict: report.verdict,
      summary: report.summary,
      panelId: panel.id,
      ductId: run.segment(1),
      inheritedFrom: report.inheritedFrom,
      introduced: report.findings.introduced.map((f) => ({ rule: f.rule, elementIds: f.elementIds, message: f.message })),
      unknowns: report.unknowns,
    });
    ctx.label(`Cross-trade feasibility: ${report.verdict}`);
  },
});
