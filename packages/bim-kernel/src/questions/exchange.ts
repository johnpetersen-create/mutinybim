import { z } from "zod";
import { canonicalBytes, CONTENT_DIGEST_RE, payloadDigest } from "../authorship/canonical";
import { documentEvidenceOf } from "../graph/document-evidence";
import type { ModelState } from "../types";
import { questionAt } from "./element";
import { questionThread } from "./thread";

const digest = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const word = z.string().trim().min(1).max(200);
const revision = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const page = z.number().int().min(1).max(10_000);
const sourceDigest = z.string().regex(CONTENT_DIGEST_RE);
const pdfPin = z.object({ sourceDigest, locatorDigest: digest, page }).strict();
const subject = z.object({ id: word, version: revision }).strict();
const questionPin = subject.extend({ modelId: word, status: word });
const envelope = z.object({
  schema: z.literal("mutiny-question-exchange/v1"), question: questionPin, subject, pdf: pdfPin,
  publicTitle: word, publicQuestion: z.string().trim().min(1).max(1000), owner: word, discipline: word,
}).strict();
export const questionExchangePacketSchema = envelope.extend({ digest });
const answer = z.object({
  schema: z.literal("mutiny-question-exchange-response/v1"), packetDigest: digest, question: questionPin,
  claimedResponder: z.string().trim().min(1).max(120), message: z.string().trim().min(1).max(1600),
}).strict();
export const questionExchangeResponseSchema = answer.extend({ digest });
export const questionExchangeReplyInput = z.object({
  expectedPacketDigest: digest, packet: questionExchangePacketSchema, response: questionExchangeResponseSchema,
}).strict();

export type QuestionExchangePacket = z.infer<typeof questionExchangePacketSchema>;
export type QuestionExchangeResponse = z.infer<typeof questionExchangeResponseSchema>;
export type QuestionExchangeReplyInput = z.infer<typeof questionExchangeReplyInput>;
export interface QuestionExchangeSelection {
  readonly questionId: string;
  readonly subjectId: string;
  readonly pdfIndex: number;
  readonly publicTitle: string;
  readonly publicQuestion: string;
  readonly owner: string;
  readonly discipline: string;
}

const seal = (value: object): string => payloadDigest(canonicalBytes(value));
export const EXCHANGE_RESPONSE_PROVIDER = "mutiny.question-exchange-response";
export const EXCHANGE_PACKET_PROVIDER = "mutiny.question-exchange-packet";

function selectedSubject(model: Pick<ModelState, "elements">, id: string) {
  const el = model.elements[id];
  if (!el || ("deleted" in el && el.deleted)) throw new Error("The selected question subject is not available in the saved model.");
  return { id: el.id, version: el.version };
}

function pdfPins(question: NonNullable<ReturnType<typeof questionAt>>) {
  return (question.evidence ?? []).map((raw) => {
    const item = documentEvidenceOf(raw);
    if (item?.locator.kind !== "pdf_page" || item.reading !== "direct" || !sourceDigest.safeParse(item.digest).success) return undefined;
    return { sourceDigest: item.digest, locatorDigest: seal(item), page: item.locator.page };
  });
}

/** Project only selected public words and exact native pins. Never copy a model question or an asset path. */
export function prepareQuestionExchangePacket(model: Pick<ModelState, "modelId" | "elements">, choice: QuestionExchangeSelection): QuestionExchangePacket {
  const q = questionAt(model.elements, choice.questionId);
  if (!q || !q.anchor.elementIds.some((id) => id === choice.subjectId)) throw new Error("Choose a saved question and one of its native subject elements.");
  const pdf = pdfPins(q)[choice.pdfIndex];
  if (!pdf) throw new Error("Choose exact saved PDF page evidence for this question.");
  const body = envelope.parse({
    schema: "mutiny-question-exchange/v1", question: { id: q.id, modelId: model.modelId, version: q.version, status: q.status },
    subject: selectedSubject(model, choice.subjectId), pdf,
    publicTitle: choice.publicTitle, publicQuestion: choice.publicQuestion, owner: choice.owner, discipline: choice.discipline,
  });
  return { ...body, digest: seal(body) };
}

export function readQuestionExchangePacket(input: unknown): QuestionExchangePacket {
  const { digest: observed, ...body } = questionExchangePacketSchema.parse(input);
  if (seal(body) !== observed) throw new Error("The issue packet does not match its saved digest.");
  return { ...body, digest: observed };
}

export function prepareQuestionExchangeResponse(packet: unknown, claimedResponder: string, message: string): QuestionExchangeResponse {
  const original = readQuestionExchangePacket(packet);
  const body = answer.parse({
    schema: "mutiny-question-exchange-response/v1", packetDigest: original.digest, question: original.question, claimedResponder, message,
  });
  return { ...body, digest: seal(body) };
}

/** Check the approved packet, response envelope and current native evidence. It does not authenticate the named responder. */
export function reviewQuestionExchangeReply(
  model: Pick<ModelState, "modelId" | "elements">,
  input: QuestionExchangeReplyInput,
): { readonly status: "duplicate" } | { readonly status: "ready"; readonly text: string } {
  const packet = readQuestionExchangePacket(input.packet);
  const { digest: observed, ...response } = questionExchangeResponseSchema.parse(input.response);
  if (seal(response) !== observed || packet.digest !== input.expectedPacketDigest || response.packetDigest !== packet.digest
    || seal(response.question) !== seal(packet.question)) {
    throw new Error("The response does not match this reviewed packet and exact question.");
  }
  if (model.modelId !== packet.question.modelId) throw new Error("The issue packet belongs to a different model.");
  const q = questionAt(model.elements, packet.question.id);
  if (!q) throw new Error("The original question is not available in this saved model.");
  if (questionThread(model.elements, q.id)?.entries.some((entry) => entry.kind === "reply" &&
    entry.record.reply.externalRefs?.some((ref) => ref.provider === EXCHANGE_RESPONSE_PROVIDER && ref.ref === observed))) return { status: "duplicate" };
  if (q.version !== packet.question.version || q.status !== packet.question.status ||
    !q.anchor.elementIds.some((id) => id === packet.subject.id) ||
    selectedSubject(model, packet.subject.id).version !== packet.subject.version ||
    !pdfPins(q).some((pdf) => pdf?.locatorDigest === packet.pdf.locatorDigest && pdf.sourceDigest === packet.pdf.sourceDigest && pdf.page === packet.pdf.page)) {
    throw new Error("The native question, subject or PDF evidence changed after this packet. Prepare a new packet before attaching the reply.");
  }
  return { status: "ready", text: `External response (name supplied: ${response.claimedResponder})\n\n${response.message}` };
}
