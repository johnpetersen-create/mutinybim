// SPDX-License-Identifier: Apache-2.0
import { DEFAULT_SETTINGS, executeCommand, gatedRecordFeatures, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { runScript, sliceModel } from "@permitzip/bim-script";
import civilSite from "../../bim-script/examples/civil-site";

/**
 * Multi-Sheet Synthetic Commercial Site Plan Showcase (`BIM_DEV_MODEL=civil-site`):
 * Runs the `civil-site` BIMScript ("Sample Commerce Park", 1.500-acre synthetic
 * commercial pad-site) to produce the full 11-sheet Arch D permit set (`C-001`
 * through `C-401`) with live site statistics, zoning/parking/ADA compliance,
 * parametric civil standard details & narratives, existing/proposed grading TINs,
 * earthwork balance, water/fire/sanitary/storm utilities, phased E&SC,
 * differential-scale utility & storm profiles, 19-col pipe capacity & 17-col
 * HEC-22 HGL schedules, inlet curve chart, TR-55 detention, landscaping,
 * exterior site photometrics, and 40' fire-apparatus swept path.
 *
 * Run with: `npm run demo:civil`
 */
export async function createCivilSiteDemoModel(modelId = "civil-site-demo"): Promise<ModelState> {
  installFirstPartyAddOns();
  const features = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];
  const reads = new Set<string>(features);
  let m: ModelState = {
    modelId,
    revision: 0 as Revision,
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
  const out = await runScript(civilSite, {
    slice: sliceModel(m, civilSite.manifest.reads, [], features),
    values: {},
    scriptHash: "civil-site-demo",
  });
  if (out.kind !== "edits") {
    throw new Error(`[bim-devserver] civil-site returned ${out.kind}`);
  }
  for (const batch of out.batches) {
    const r = withUpgradePolicy(
      (f) => reads.has(f),
      () => executeCommand(m, batch),
    );
    if (!r.ok) throw new Error(`[bim-devserver] civil-site model: ${batch.type}: ${r.error.message}`);
    m = { ...r.model, revision: (m.revision + 1) as Revision };
  }
  return m;
}
