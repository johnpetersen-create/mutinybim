/** @jest-environment node */
import { asElementId, asRevision, DEFAULT_SETTINGS, type Command, type ModelState, type Question } from "@permitzip/bim-kernel";
import { SyncClient } from "../src/client";
import { PROTOCOL_FEATURES, serverProtocol } from "../src/protocol-version";

it("sends a decision copied from an RFI only to an authority that checks the answer, including on reconnect", () => {
  const id = asElementId("rfi-1");
  const source: Question = {
    id, kind: "question", type: "question", version: 1, authoredRev: {}, number: "RFI-1", status: "answered",
    text: "Which finish?", askOf: "Design team", answer: "Steel", anchor: { elementIds: [] },
  };
  const model: ModelState = { modelId: "rfi-compat", revision: asRevision(1), elements: { [id]: source }, connections: [], settings: DEFAULT_SETTINGS };
  const current = serverProtocol();
  const old = { ...current, features: current.features.filter(f => f !== PROTOCOL_FEATURES.graphAnswerCheck) };
  const sent: string[] = [];
  const client = new SyncClient({ send: data => sent.push(data), close: () => {} }, { kind: "human", id: "owner", name: "Synthetic" }, {}, 60_000, { meter: null });
  const welcome = (protocol: typeof current) => client.receive(JSON.stringify({ type: "welcome", model, protocol }));
  const commands = () => sent.map(data => JSON.parse(data)).filter(m => m.type === "command");
  const decision: Extract<Command, { type: "record_determination" }> = {
    type: "record_determination", determinationId: "det-x", subject: { kind: "model" }, key: "rfi.rfi_1",
    fromAnswer: { questionId: id, version: source.version }, inputs: [{ key: "question.answer", elementId: id, value: "Steel" }],
    value: "Steel", reasoning: source.text, decidedBy: "Not recorded", confidence: "high",
  };
  try {
    client.opened();
    welcome(old);
    expect(client.submit(decision).ok).toBe(false);
    expect(client.submit({ type: "batch_edits", commands: [decision] }).ok).toBe(false);
    expect(commands()).toHaveLength(0);
    welcome(current);
    expect(client.submit(decision).ok).toBe(true);
    expect(commands()).toHaveLength(1);
    client.closed();
    client.opened();
    welcome(old);
    client.resendPending();
    expect(commands()).toHaveLength(1);
    expect(client.view()?.elements["det-x"]).toBeUndefined();
    expect(client.saveState().unconfirmed).toBe(true);
    welcome(current);
    expect(commands()).toHaveLength(2);
    expect(commands()[1]).toEqual(commands()[0]);
  } finally { client.dispose(); }
});
