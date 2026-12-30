// SPDX-License-Identifier: Apache-2.0
/**
 * Export the saved model as a downloadable LBNL Radiance scene `.zip` archive
 * containing `sky.rad`, `materials.rad`, `geometry.rad`, `luminaires.rad`,
 * `sensors.pts`, `commands.txt`, and `ies/*.ies`.
 *
 * Extract the ZIP and run the commands in `commands.txt` (`oconv` and
 * `rtrace`) directly without rebuilding the `ies/` layout by hand. Unlike
 * `electrical.exportRadiance` (which returns scene text inside the script),
 * `electrical.exportRadianceFile` queues the `"radiance"` writer on
 * `EXPORT_TARGET_POINT` so large models never overflow `ctx.report`.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- export-radiance --showcase`.
 */
import { defineScript, electrical, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  run(ctx) {
    electrical.exportRadianceFile(ctx, {
      skyModel: "cie_clear",
      sunAzimuthDeg: 180,
      sunElevationDeg: 45,
      includeLuminaires: true,
      gridSpacing: units.ft(2),
      workplaneHeight: units.in(30),
      fileName: "lighting-radiance.zip",
    });
  },
});
