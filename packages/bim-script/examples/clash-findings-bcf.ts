// SPDX-License-Identifier: Apache-2.0
/**
 * Clashes as a BCF 3.0 file for a coordination tool: one topic per finding
 * from checks.clashes, titled with the finding's message, typed "Clash" (a
 * clearance finding is typed "Clearance"), its severity as the priority and
 * its rule as a label. The elements are selected by the IFC GlobalIds the IFC
 * export gives them; a linked-model element keeps its own file's GlobalId.
 * The viewpoint looks from the south-east, orthographic, at a 3 m box around
 * the clash point (or at the elements' box when the check gave no point).
 * On Showcase, sheet G-984 lists the same topics for the hard clashes on
 * Level 2, read live each time it prints.
 *
 * The topic GUID is made from the finding id, so sending the same clash again
 * updates the same topic in the other tool. An element the model no longer
 * has is named in the topic, never dropped. This read-only script writes
 * the file from the saved model when it runs. If the script also edits
 * the model, preview lists the file and approval saves the edits first.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- clash-findings-bcf --showcase`.
 */
import { checks, defineScript, documents } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const findings = checks.clashes(ctx, { onlyRules: ["clash-hard"], level: "Level 2", maxFindings: 5 });
    if (findings.length === 0) {
      ctx.report("BCF file", "No hard clash on Level 2, so there is nothing to send.");
      return;
    }
    const topics = documents.bcfFindingTopics(ctx, findings);
    ctx.report("BCF topics", topics.map((t) => ({
      topic: t.title,
      type: t.topicType,
      priority: t.priority,
      rule: t.rule,
      elements: t.elementIds,
      missing: t.missingElementIds,
      linked: t.linked.map((l) => `${l.name} (${l.globalId})`),
      viewpoint: t.viewpoint ? `looks at the ${t.viewpoint.aimedAt}` : t.viewpointProblem ?? "none",
    })));
    documents.exportModel(ctx, { format: "bcf", findings, fileName: "level-2-clashes.bcf", label: "Level 2 hard clashes (BCF 3.0)" });
  },
});
