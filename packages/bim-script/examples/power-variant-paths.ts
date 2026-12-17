// SPDX-License-Identifier: Apache-2.0
import { defineScript, electrical, type PowerVariantComparisonSpec } from "@permitzip/bim-script";

const source = { underlayId: "power-scenario-sheet", digest: "sha256:" + "1".repeat(64), locator: "Synthetic operating-mode table" };
const grid = { device: "grid", port: "out" };
const backup = { device: "backup", port: "out" };
const load = { device: "load", port: "power" };
const input = { device: "transfer", port: "in" };
const output = { device: "transfer", port: "out" };

export default defineScript({
  kind: "layout",
  reads: { ids: ["rtu-1", "power-scenario-sheet"] },
  parameters: {},
  run(ctx) {
    const spec: PowerVariantComparisonSpec = {
      devices: [
        { id: "grid", role: "grid", source, ports: [{ id: "out", direction: "output", side: "ac" }] },
        { id: "backup", role: "generator", source, ports: [{ id: "out", direction: "output", side: "ac" }] },
        { id: "transfer", role: "transfer", source, ports: [{ id: "in", direction: "input", side: "ac" }, { id: "out", direction: "output", side: "ac" }] },
        { id: "load", role: "load", source, partId: "rtu-1", ports: [{ id: "power", direction: "input", side: "ac", nativeConnector: "power" }] },
      ],
      sources: [{ id: "grid-source", at: grid }, { id: "backup-source", at: backup }],
      loads: [{ id: "selected-load", at: load }],
      variants: [
        { id: "grid-basis", mode: "normal", loads: [{ loadId: "selected-load", permittedSourceIds: ["grid-source"] }],
          connections: [{ id: "grid-feed", from: grid, to: input, activeIn: ["normal"], source },
            { id: "load-feed", from: output, to: load, activeIn: ["normal"], source }],
          transfers: [{ id: "documented-transfer", device: "transfer", inputPort: "in", outputPort: "out", source }] },
        { id: "island-alternative", mode: "island", loads: [{ loadId: "selected-load", permittedSourceIds: ["backup-source"] }],
          connections: [{ id: "backup-feed", from: backup, to: input, activeIn: ["island"], source },
            { id: "retained-grid-feed", from: grid, to: input, activeIn: ["island"], source },
            { id: "load-feed", from: output, to: load, activeIn: ["island"], source }],
          transfers: [{ id: "documented-transfer", device: "transfer", inputPort: "in", outputPort: "out", source }] },
      ],
    };
    ctx.report("Declared source paths to saved load", electrical.comparePowerVariants(ctx, spec));
  },
});
