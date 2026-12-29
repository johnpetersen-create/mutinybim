// SPDX-License-Identifier: Apache-2.0
// Separate office building screen before demand, NEC 2020 220.14(I) and (K).
// Count each ordinary duplex yoke once. Verify applicability and adopted rates.
import { defineScript, electrical, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  run(ctx) {
    const area = units.of("area", 1000, "ft2");
    ctx.report("Four duplex yokes", electrical.officeReceptacleMinimum2020(area, 4));
    ctx.report("Eight duplex yokes", electrical.officeReceptacleMinimum2020(area, 8));
  },
});
