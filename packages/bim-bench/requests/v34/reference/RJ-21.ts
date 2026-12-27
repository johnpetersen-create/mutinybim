import { defineScript, equipment, plumbing, routes, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "route",
  reads: { levels: true, kinds: ["part", "run_segment", "run_fitting", "mep_system"], calc: ["plumbing.gas_system"] },
  parameters: {},
  run(ctx) {
    const main = ctx.model.ofKind("run_segment")
      .filter((run) => run.systemId === "gas-1" && run.levelId === "L1" && Math.abs(run.start.z - run.end.z) < 1)
      .sort((a, b) => Math.abs(b.end.x - b.start.x) - Math.abs(a.end.x - a.start.x))[0];
    if (!main) throw new Error("The benchmark gas main is missing.");
    const range = equipment.place(ctx, { level: "L1", type: "builtin:plumbing-gas-range@1", at: { x: units.ft(12), y: units.ft(4) }, mark: "GR-2" });
    routes.connectInto(ctx, { from: [{ elementId: range.id, port: "g" }], into: main.id });
    plumbing.sizeSystem(ctx, { system: "gas-1", apply: true, allowSmaller: false, fuelGasEdition: "2021" });
    const report = plumbing.gasReport(ctx, "gas-1", { fuelGasEdition: "2021" });
    if (!report.ok || report.findings.some((finding) => finding.severity === "error")) throw new Error("The current benchmark reference leaves a gas calculation error.");
    ctx.report("Connected gas load (MBH)", report.totalMbh);
    ctx.label(`Connect GR-2 and size its gas branch (${report.totalMbh} MBH total connected load)`);
  },
});
