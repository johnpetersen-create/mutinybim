// SPDX-License-Identifier: Apache-2.0
import { canonicalJson } from "../canonical";
import type { EditBatchCommand } from "../commands";
import { documentEvidenceOf, type DocumentEvidenceAnchor } from "../graph/document-evidence";
import type { BimElement } from "../types";
import { isQuestion } from "./element";
import { QUESTION_LIMITS, type Question, type QuestionStatus } from "./types";

/** Each mark is a non-blocking review question. The file stays with its authorized host. */
const provider = "mutiny.pdf-markup.v1";
export type PdfMarkupStyle = "rect" | "highlight" | "arrow";
type PdfLocator = Extract<DocumentEvidenceAnchor["locator"], { kind: "pdf_page" }>;
export type PdfMarkupEvidence = DocumentEvidenceAnchor & { locator: Required<PdfLocator> };

export interface PdfMarkupSpec {
  readonly note: string;
  readonly style: PdfMarkupStyle;
  readonly elementIds: readonly string[];
  readonly evidence: DocumentEvidenceAnchor;
}
export interface PdfMarkup extends PdfMarkupSpec {
  readonly id: string;
  readonly version: number;
  readonly status: QuestionStatus;
  readonly evidence: PdfMarkupEvidence;
}

function styleOf(style: unknown): PdfMarkupStyle | undefined {
  return style === "rect" || style === "highlight" || style === "arrow" ? style : undefined;
}

function pdfRegion(raw: unknown): PdfMarkupEvidence | null {
  const anchor = documentEvidenceOf(raw);
  if (!anchor || anchor.locator.kind !== "pdf_page" || !anchor.locator.region) return null;
  return { ...anchor, locator: { ...anchor.locator, region: anchor.locator.region } };
}

/** Ignore other questions, ambiguous pins and newer tools this reader cannot edit safely. */
export function pdfMarkupOf(el: BimElement | undefined): PdfMarkup | null {
  if (!isQuestion(el) || el.type !== "question") return null;
  // Check untrusted arrays without widening the declared readonly element types.
  const refs = el.externalRefs;
  const subjects = el.anchor?.elementIds;
  if (!Array.isArray(refs) || !el.externalRefs || !Array.isArray(subjects)) return null;
  const tags = el.externalRefs.filter(r => r?.provider === provider);
  const style = tags.length === 1 ? styleOf(tags[0]?.ref) : undefined;
  if (!style || !Array.isArray(el.evidence) || el.evidence.length !== 1 ||
      !el.anchor.elementIds.length || el.anchor.elementIds.some(id => typeof id !== "string" || !id.trim())) return null;
  const evidence = pdfRegion(el.evidence[0]);
  return evidence ? { id: el.id, version: el.version, status: el.status, elementIds: [...el.anchor.elementIds], note: el.text, evidence, style } : null;
}

/** Send together as one normal model edit. The host still checks access and the live element anchors.
 * Units are fractions from the displayed page's top left. An arrow runs toward the lower right. */
export function pdfMarkupCommands(id: string, spec: PdfMarkupSpec, previous?: Question): EditBatchCommand["commands"] {
  const old = pdfMarkupOf(previous);
  if (previous && (!old || old.id !== id)) throw new Error("Choose one current PDF markup to change.");
  const evidence = pdfRegion(spec?.evidence);
  if (!evidence) throw new Error("Choose an exact PDF asset and digest, a one-based page and a nonempty region within it.");
  const style = styleOf(spec.style);
  if (!style) throw new Error("Choose rect, highlight or arrow for the PDF markup.");
  if (typeof spec.note !== "string" || !spec.note.trim() || spec.note.trim().length > QUESTION_LIMITS.text)
    throw new Error(`Enter a review note of 1 to ${QUESTION_LIMITS.text} characters.`);
  if (!Array.isArray(spec.elementIds) || !spec.elementIds.length || spec.elementIds.length > QUESTION_LIMITS.subjects ||
      spec.elementIds.some(key => typeof key !== "string" || !key.trim())) throw new Error("Select the elements this markup refers to.");
  const elementIds = [...new Set<string>(spec.elementIds)];
  const text = spec.note.trim();
  const tag = { provider, ref: style };
  const commands: EditBatchCommand["commands"] = [];
  if (old && previous) {
    const repin = canonicalJson(elementIds) !== canonicalJson(old.elementIds);
    if (old.note !== text || old.style !== style || repin) {
      commands.push({ type: "edit_question", questionId: id, text,
        ...(repin ? { anchor: { elementIds, ...(previous.anchor.point ? { point: previous.anchor.point } : {}) } } : {}),
        ...(old.style !== style ? { externalRefs: previous.externalRefs?.map(r => r.provider === provider ? tag : r) } : {}),
      });
    }
    if (canonicalJson(old.evidence) === canonicalJson(evidence)) return commands;
    commands.push({ type: "attach_record_evidence", recordId: id, evidence: old.evidence, remove: true });
  } else {
    commands.push({ type: "add_question", questions: [{ questionId: id, type: "question", askOf: "internal",
      text, anchor: { elementIds }, externalRefs: [tag], blocksIssue: false }] });
  }
  commands.push({ type: "attach_record_evidence", recordId: id, evidence });
  return commands;
}
