// SPDX-License-Identifier: Apache-2.0
/**
 * Export the saved model's civil grading TIN surfaces, alignments, and civil
 * pipe networks as a downloadable LandXML 1.2 `.xml` file.
 *
 * Unlike `civil.exportLandXml` (which returns XML text inside the script),
 * `civil.exportLandXmlFile` queues the `"landxml"` writer on
 * `EXPORT_TARGET_POINT`. The host writes the file from the saved revision so
 * large sites never overflow `ctx.report` or depend on the script's `reads`.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- export-landxml --showcase`.
 */
import { civil, defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  run(ctx) {
    civil.exportLandXmlFile(ctx, {
      linearUnit: "foot",
      includeSurfaces: true,
      includeAlignments: true,
      fileName: "site-export.xml",
    });
  },
});
