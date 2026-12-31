// SPDX-License-Identifier: Apache-2.0
/** Two display cases on one rack, with the condenser outdoors, in the store, and not placed yet. See Showcase M-310. */
import { defineScript, thermal } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  run(ctx) {
    // Made-up loads. Use the rack selection's own case loads and compressor input at one operating point.
    const rack = { rackId: "RACK-1", source: "Example loads only", interval: "Summer peak", compressorW: 4000, roomId: "store",
      cases: [{ id: "CASE-A", roomId: "store", loadW: 6000 }, { id: "CASE-B", roomId: "store", loadW: 4000 }] };
    ctx.report("Condenser outdoors", thermal.rackHeatBalance({ ...rack, condenserTo: "outdoors" }));
    ctx.report("Condenser in the store", thermal.rackHeatBalance({ ...rack, condenserTo: "store" }));
    ctx.report("Condenser not placed yet", thermal.rackHeatBalance(rack));
  },
});
