// SPDX-License-Identifier: Apache-2.0
import { bcfTopicPlans, formScheduleSupport, type BcfTopicPlan, type FormScheduleDef, type FormTemplate } from "@permitzip/bim-kernel";

/**
 * The questions a BCF 3.0 file of this model would carry, one row per topic,
 * drawn from the questions each time the sheet prints (#2273). It reads the
 * same plan the `bcf` export writes (`bcfTopicPlans`), so the sheet and the
 * file can't disagree: private notes are counted, never shown; a subject the
 * model lost and a saved view that gives no camera are named, never dropped.
 * The IFC GlobalIds are the file's (they need the IFC export); the sheet names
 * the MutinyBIM ids they come from.
 */

const template: FormTemplate = {
  name: "BCF topics", title: "BCF 3.0 topics", header: { columns: 1, fields: [] },
  notes: [
    { mark: "1", text: "One topic per question. Answers and replies become comments, oldest first." },
    { mark: "2", text: "Private notes stay in the model; the count shows how many each topic leaves out." },
    { mark: "3", text: "A viewpoint needs a saved 3D view named on the question. Without one, the subjects' IFC GlobalIds go in the description." },
  ],
  body: { layout: "rows", columns: [
    { heading: "TOPIC", value: "{topic}", widthMm: 46 },
    { heading: "STATUS", value: "{status}", widthMm: 18 },
    { heading: "COMMENTS", value: "{comments}", widthMm: 22, align: "right" },
    { heading: "SUBJECTS", value: "{subjects}", widthMm: 40 },
    { heading: "VIEWPOINT", value: "{viewpoint}", widthMm: 40 },
    { heading: "PRIVATE NOTES LEFT OUT", value: "{private}", widthMm: 22, align: "right" },
  ] },
};

function viewpointText(t: BcfTopicPlan): string {
  if (t.viewpoint) return `${t.viewpoint.viewName} (${t.viewpoint.camera.kind})`;
  return t.viewpointProblem ? `None: ${t.viewpointProblem}` : "None: no saved 3D view named";
}

function subjectsText(t: BcfTopicPlan): string {
  const parts = [t.elementIds.length ? t.elementIds.join(", ") : "none"];
  if (t.missingElementIds.length) parts.push(`missing: ${t.missingElementIds.join(", ")}`);
  return parts.join("; ");
}

export const BCF_TOPICS_FORM: FormScheduleDef = {
  kind: "architecture.bcf_topics", label: template.name, template,
  readOnlyHint: "Ask, answer or reply to a question, or change the 3D view it names, to change its topic.",
  evaluate(model, def) {
    const problem = (reason: string) => formScheduleSupport.empty(def, "BCF 3.0 TOPICS", reason);
    let topics: readonly BcfTopicPlan[];
    try {
      topics = bcfTopicPlans(model);
    } catch (err) {
      return problem(err instanceof Error ? err.message : String(err));
    }
    if (topics.length === 0) return problem("This model has no questions yet, so a BCF file would have no topics.");
    const rows = topics.map((t) => {
      const cells: Readonly<Record<string, string>> = {
        topic: t.title, status: `${t.topicType} / ${t.topicStatus}`, comments: String(t.comments.length),
        subjects: subjectsText(t), viewpoint: viewpointText(t), private: String(t.privateNotesLeftOut),
      };
      return { ids: [t.questionId, ...t.elementIds], value: (key: string) => cells[key] ?? "" };
    });
    const problems = topics.flatMap((t) => t.problems.map((p) => `${t.number}: ${p}`));
    const form = formScheduleSupport.listForm(model, def, rows);
    return {
      ...form,
      title: `${form.title} — ${topics.length} topic${topics.length === 1 ? "" : "s"}`,
      footer: problems.length ? `Check before sending: ${problems.join(" ")}` : "Export: documents.exportModel(ctx, { format: \"bcf\" }).",
    };
  },
};
