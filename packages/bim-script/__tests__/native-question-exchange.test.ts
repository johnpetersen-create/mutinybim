/** @jest-environment node */
import {
  DEFAULT_SETTINGS, asRevision, payloadDigest, planCommit, questionAt, questionRepliesIn, withUpgradePolicy,
  type Actor, type Command, type DocumentEvidenceAnchor, type ModelState, type QuestionExchangePacket,
} from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES, serverProtocol } from "@permitzip/bim-sync";
import { defineScript, documents, runScript, sliceModel, type ScriptContext } from "../src";

const actor: Actor = { id: "local-user", name: "Local Reviewer", kind: "human" };
const empty: ModelState = { modelId: "native-question-example", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const now = () => "2026-12-05T00:00:00.000Z";
const policy = () => true;
const commit = (model: ModelState, command: Command) => withUpgradePolicy(policy, () =>
  planCommit(model, [], { actor, command, baseRevision: model.revision, idempotencyKey: `exchange-${model.revision}` }, now));
function save(model: ModelState, command: Command): ModelState {
  const result = commit(model, command);
  if (!result.ok) throw new Error(result.error.message);
  return result.model;
}

function preview(model: ModelState, run: (ctx: ScriptContext) => void, threadKinds = ["question_answer", "question_reply"]) {
  // Leave q-other out so complete thread reads can succeed on a partial model.
  const reads = { levels: true, ids: ["q-wall"], kinds: ["wall", ...threadKinds] };
  const script = defineScript({ kind: "layout", reads, parameters: {}, run });
  const features = [...new Set([...Object.values(PROTOCOL_FEATURES), ...serverProtocol().features])];
  return runScript(script, { values: {}, slice: sliceModel(model, script.manifest.reads, [], features), scriptHash: "sha256:native-question-exchange" });
}

function savedQuestion() {
  const pdf: DocumentEvidenceAnchor = {
    assetRef: "internal-DoNotPublish.pdf", digest: payloadDigest(new TextEncoder().encode("synthetic-original-pdf-bytes")),
    reading: "direct", locator: { kind: "pdf_page", page: 2 },
  };
  const saved = ([
    { type: "create_level", levelId: "L1", name: "Ground", elevationMm: 0 },
    { type: "create_element", kind: "wall", elementId: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 3000, y: 0 } }, size: { thicknessMm: 150, heightMm: 3000 } },
    { type: "add_question", questions: [{ questionId: "q-wall", text: "PRIVATE MODEL QUESTION", askOf: "Structure", anchor: { elementIds: ["wall"] } },
      { questionId: "q-other", text: "An unrelated thread", askOf: "Structure", anchor: { elementIds: ["wall"] } }] },
    { type: "set_record_notes", recordId: "q-wall", privateNote: { partyId: "local-firm", text: "PRIVATE PRICE 5311" } },
    { type: "attach_record_evidence", recordId: "q-wall", evidence: pdf },
  ] satisfies Command[]).reduce(save, empty);
  return { saved, pdf };
}

async function preparePacket(saved: ModelState) {
  const packetPreview = await preview(saved, (ctx) => {
    ctx.report("Issue", documents.prepareQuestionExchange(ctx, {
      questionId: "q-wall", subjectId: "wall", pdfIndex: 0, publicTitle: "Wall sleeve", publicQuestion: "Confirm the sleeve position.",
      owner: "Structure", discipline: "structure",
    }));
  }, []);
  if (packetPreview.kind !== "edits") throw new Error("Missing packet output.");
  expect(packetPreview.batches).toEqual([]);
  return packetPreview.report?.[0]?.value as QuestionExchangePacket;
}

it("replays exact selected native and PDF evidence into the original thread once without authenticating a claimed name", async () => {
  const { saved, pdf } = savedQuestion();
  const packet = await preparePacket(saved);
  expect(packet).toMatchObject({ question: { id: "q-wall", modelId: saved.modelId }, subject: { id: "wall" }, pdf: { page: 2, sourceDigest: pdf.digest } });
  expect(JSON.stringify(packet)).not.toMatch(/PRIVATE|DoNotPublish|local-firm/);
  const response = documents.prepareQuestionExchangeResponse(packet, "Remote Reviewer", "Please relocate the sleeve 40 mm.");
  const exchange = { packet, response, expectedPacketDigest: packet.digest };
  const attach = (model: ModelState) => preview(model, (ctx) => { ctx.report("Status", documents.attachQuestionExchangeResponse(ctx, exchange)); });
  const planned = await attach(saved);
  if (planned.kind !== "edits") throw new Error("Missing planned reply.");
  expect(planned.batches).toHaveLength(1);
  expect(questionRepliesIn(saved.elements)).toHaveLength(0);
  const command = planned.batches[0]?.commands[0];
  if (command?.type !== "reply_question") throw new Error("Expected a native question reply.");
  const applied = save(saved, planned.batches[0]!);
  expect(questionAt(applied.elements, "q-wall")?.status).toBe("open");
  expect(questionRepliesIn(applied.elements)).toMatchObject([{ reply: { questionId: "q-wall",
    author: { displayName: "Local Reviewer" }, text: expect.stringContaining("name supplied: Remote Reviewer"),
    externalRefs: [{ ref: packet.digest }, { ref: response.digest }],
  } }]);
  const replay = await attach(applied);
  if (replay.kind !== "edits") throw new Error("Missing duplicate result.");
  expect(replay.batches).toEqual([]);
  expect(replay.report?.[0]?.value).toBe("duplicate");
  expect(commit(applied, command)).toMatchObject({ ok: false, error: { message: expect.stringContaining("already attached") } });

  const onlyUnrelated = save(saved, { type: "create_level", levelId: "L2", name: "Upper", elevationMm: 3200 });
  expect(commit(onlyUnrelated, command).ok).toBe(true);
  const moved = save(saved, { type: "set_element_thickness", elementIds: ["wall"], thicknessMm: 250 });
  const replaced = save(saved, { type: "attach_record_evidence", recordId: "q-wall", evidence: { ...pdf, locator: { kind: "pdf_page", page: 8 } } });
  const revisedFile = save(saved, { type: "attach_record_evidence", recordId: "q-wall",
    evidence: { ...pdf, digest: payloadDigest(new TextEncoder().encode("synthetic-revised-pdf-bytes")) } });
  for (const stale of [moved, replaced, revisedFile]) {
    expect(commit(stale, command)).toMatchObject({ ok: false, error: { message: expect.stringContaining("changed after this packet") } });
    expect(questionRepliesIn(stale.elements)).toHaveLength(0);
  }
  expect(commit(saved, { ...command, questionId: "q-other" }).ok).toBe(false);
  expect(commit(saved, { ...command, exchange: { ...exchange, expectedPacketDigest: pdf.digest } }).ok).toBe(false);
  expect(commit(saved, { ...command, exchange: { ...exchange, response: { ...response, message: "TAMPERED" } } }).ok).toBe(false);
});

it("counts a saved answer when previewing the next reply and refuses incomplete thread reads", async () => {
  const { saved } = savedQuestion();
  const answered = save(saved, { type: "answer_question", questionId: "q-wall", answer: "Use the marked location." });
  const packet = await preparePacket(answered);
  const response = documents.prepareQuestionExchangeResponse(packet, "Remote Reviewer", "Location confirmed.");
  const exchange = { packet, response, expectedPacketDigest: packet.digest };
  const attach = (ctx: ScriptContext) => ctx.report("Status", documents.attachQuestionExchangeResponse(ctx, exchange));
  const attachAndRead = (ctx: ScriptContext) => {
    attach(ctx);
    ctx.report("Replies", ctx.model.ofKind("question_reply").map((reply) => reply.id));
  };

  await expect(preview(answered, attach, ["question_reply"])).rejects.toThrow(/question_answer/);
  const planned = await preview(answered, attachAndRead);
  if (planned.kind !== "edits" || !planned.batches[0]) throw new Error("Missing planned reply.");
  expect(planned.report?.[0]?.value).toBe("queued");
  expect(planned.report?.[1]?.value).toEqual(["q-wall.reply.2"]);
  const applied = save(answered, planned.batches[0]);
  expect(questionRepliesIn(applied.elements).map((reply) => reply.id)).toEqual(planned.report?.[1]?.value);
  expect(questionAt(applied.elements, "q-wall")?.status).toBe("answered");

  await expect(preview(applied, attach, ["question_answer"])).rejects.toThrow(/question_reply/);
  const replay = await preview(applied, attachAndRead);
  if (replay.kind !== "edits") throw new Error("Missing duplicate result.");
  expect(replay.batches).toEqual([]);
  expect(replay.report?.[0]?.value).toBe("duplicate");
  expect(replay.report?.[1]?.value).toEqual(["q-wall.reply.2"]);
});
