// SPDX-License-Identifier: Apache-2.0
import { BCF_TOPIC_PROVIDER, formScheduleSupport, questionsIn, questionThread, type FormScheduleDef, type FormTemplate } from "@permitzip/bim-kernel";

/**
 * The questions that came in from BCF files, one row per question, drawn from
 * the questions each time the sheet prints (#2273). A question an import made
 * keeps its topic GUID (`externalRefs`, provider `bcf-topic`), so the next
 * file from the coordination tool finds it again and only adds what is new.
 * The row lists its replies and its subjects, naming any the model lost.
 */

const template: FormTemplate = {
  name: "Questions from BCF", title: "Questions from BCF files", header: { columns: 1, fields: [] },
  notes: [
    { mark: "1", text: "A topic matches a question by GUID: stored here, or the one the bcf export gave it. Otherwise it is a new question." },
    { mark: "2", text: "Comments become replies, once each. A status the file changed is reported, never applied." },
    { mark: "3", text: "IFC GlobalIds this model lacks are named in the question's text, never dropped." },
  ],
  body: { layout: "rows", columns: [
    { heading: "QUESTION", value: "{question}", widthMm: 58 },
    { heading: "BCF TOPIC", value: "{topic}", widthMm: 66 },
    { heading: "STATUS", value: "{status}", widthMm: 16 },
    { heading: "REPLIES", value: "{replies}", widthMm: 14, align: "right" },
    { heading: "SUBJECTS", value: "{subjects}", widthMm: 36 },
  ] },
};

const firstLine = (text: string): string => {
  const line = text.split(/\r?\n/).find((l) => l.trim() !== "")?.trim() ?? "";
  return line.length > 70 ? `${line.slice(0, 69).trimEnd()}…` : line;
};

export const BCF_IMPORTED_FORM: FormScheduleDef = {
  kind: "architecture.bcf_imported", label: template.name, template,
  readOnlyHint: "Import a BCF file (documents.applyBcfImport) or reply to a question to change this list.",
  evaluate(model, def) {
    const linked = questionsIn(model.elements)
      .map((q) => ({ q, topics: (q.externalRefs ?? []).filter((r) => r.provider === BCF_TOPIC_PROVIDER).map((r) => r.ref) }))
      .filter((x) => x.topics.length > 0)
      .sort((a, b) => a.q.number.localeCompare(b.q.number, "en", { numeric: true }) || a.q.id.localeCompare(b.q.id));
    if (linked.length === 0) return formScheduleSupport.empty(def, "QUESTIONS FROM BCF FILES", "No question here came from a BCF file yet. documents.previewBcfImport shows what one would bring.");
    const rows = linked.map(({ q, topics }) => {
      const kept = q.anchor.elementIds.filter((id) => {
        const el = model.elements[id];
        return el !== undefined && Reflect.get(el, "deleted") !== true;
      });
      const lost = q.anchor.elementIds.filter((id) => !kept.includes(id));
      const cells: Readonly<Record<string, string>> = {
        question: `${q.number} ${firstLine(q.text)}`.trim(),
        topic: topics.join(", "),
        status: q.status.replace(/_/g, " "),
        replies: String(questionThread(model.elements, q.id)?.entries.length ?? 0),
        subjects: [kept.join(", ") || "none", ...(lost.length ? [`missing: ${lost.join(", ")}`] : [])].join("; "),
      };
      return { ids: [q.id, ...kept], value: (key: string) => cells[key] ?? "" };
    });
    const form = formScheduleSupport.listForm(model, def, rows);
    return { ...form, title: `${form.title} — ${rows.length} question${rows.length === 1 ? "" : "s"}`, footer: "Preview a file: documents.previewBcfImport(ctx, file). Apply it: documents.applyBcfImport(ctx, file)." };
  },
};
