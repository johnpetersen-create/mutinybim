// SPDX-License-Identifier: Apache-2.0
/**
 * Questions as a BCF 3.0 file for a coordination tool: one topic per
 * question, with its answers and replies as comments (oldest first), its
 * subject elements as the IFC GlobalIds the IFC export gives them, and the
 * camera of the saved 3D view it names as the viewpoint. On Showcase, sheet
 * G-980 lists the same topics; RFI-104 opens on its orthographic view of D104.
 *
 * Only what an outside reader may see goes in: private notes are left out (a
 * script never reads them; sheet G-980 counts them). A subject the model
 * lost, or one the IFC file can't hold, is named in the topic, never dropped.
 * Name questions by id or number to send some of them; leave the list out to
 * send every question. The file is written from the saved model when the
 * person approves the export.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- questions-bcf --showcase`.
 */
import { defineScript, documents } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const topics = documents.bcfTopics(ctx);
    ctx.report("BCF topics", topics.map((t) => ({
      topic: t.title,
      status: t.topicStatus,
      comments: t.comments.length,
      subjects: t.elementIds,
      missing: t.missingElementIds,
      viewpoint: t.viewpoint ? `${t.viewpoint.viewName} (${t.viewpoint.camera.kind})` : t.viewpointProblem ?? "none",
      privateNotesLeftOut: t.privateNotesLeftOut,
    })));
    if (topics.length === 0) {
      ctx.report("BCF file", "This model has no questions yet, so there is nothing to send.");
      return;
    }
    documents.exportModel(ctx, { format: "bcf", questions: topics.map((t) => t.questionId), fileName: "questions.bcf", label: "Questions (BCF 3.0)" });
  },
});
