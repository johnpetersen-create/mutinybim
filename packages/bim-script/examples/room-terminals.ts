// SPDX-License-Identifier: Apache-2.0
import { defineScript, thermal } from "@permitzip/bim-script";

// The Showcase example exposes unsupported contacts. Review them before assigning a boundary.
export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: { spaceId: { type: "text", label: "Space ID", default: "sp-104" } },
  run(ctx, { spaceId }) {
    if (ctx.model.find(spaceId)?.kind !== "space") {
      ctx.report("Input", "Select the room containing the ceiling terminals.");
      return;
    }
    ctx.report("Check AHUs, VAVs, terminal faces, flow balance and effective openings", thermal.roomTerminals(ctx, { spaceId }));
  },
});
