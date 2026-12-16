/** Review proposed interfaces alongside an existing Showcase load, without modeling new wiring. */
import { defineScript, electrical, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { ids: ["roof-east-flat", "rtu-1", "power-scenario-sheet"] },
  parameters: {},
  run(ctx) {
    const source = { underlayId: "power-scenario-sheet", digest: "sha256:" + "1".repeat(64), locator: "Draft single line and scenario table" };
    ctx.report("On-site power assumptions and gaps", electrical.powerScenario(ctx, {
      devices: [
        { id: "PV-1", role: "pv_string", ports: [{ id: "out", side: "dc", direction: "output" }], source,
          roof: { id: "roof-east-flat", moduleArea: units.of("area", 16, "m2"), conditions: "Synthetic rooftop assumption", source } },
        { id: "INV-1", role: "inverter", source, ports: [{ id: "dc", side: "dc", direction: "input" }, { id: "ac", side: "ac", direction: "output" }] },
        { id: "RTU-1", role: "load", partId: "rtu-1", source, ports: [{ id: "power", side: "ac", direction: "input", nativeConnector: "power" }] },
      ],
      connections: [
        { id: "pv-inverter", from: { device: "PV-1", port: "out" }, to: { device: "INV-1", port: "dc" }, activeIn: ["normal"], source },
        { id: "inverter-load", from: { device: "INV-1", port: "ac" }, to: { device: "RTU-1", port: "power" }, activeIn: ["normal", "backup"], source },
      ],
      energy: { name: "Synthetic baseline assumptions", year: 2030, source, months: [{ month: 1, production: units.of("energy", 300, "kWh") }] },
    }));
  },
});
