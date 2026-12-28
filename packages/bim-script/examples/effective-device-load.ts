/** Read the load shown under Needs after choosing a connection type on Showcase R-01. */
import { defineScript, electrical, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["part", "part_type", "service_link", "service_catalog"] },
  parameters: {},
  run(ctx) {
    const device = ctx.model.find("rec-105");
    if (device?.kind !== "part") {
      ctx.report("Device load", "Open Showcase to check R-01 on E-001.");
      return;
    }
    const panel = ctx.read<{ links: { linkId: string; members: { elementId: string; va: number }[] }[] }>("electrical.loads", { panel: "lp-1" });
    const circuit = panel.links.find((l) => l.members.some((m) => m.elementId === device.id));
    const member = circuit?.members.find((m) => m.elementId === device.id);
    const load = electrical.deviceLoadVa(ctx, device.id);
    ctx.report("R-01 load", {
      device: device.id,
      needsVa: load === null ? null : units.in_(load, "VA"),
      circuitId: circuit?.linkId ?? null,
      memberVa: member?.va ?? null,
    });
  },
});
