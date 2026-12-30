/**
 * @jest-environment node
 *
 * An agent's session in the model server's own process takes a whole model as
 * records. It must read, edit and be refused exactly as over a socket.
 */
import { createDemoModel } from "@permitzip/bim-pack-mechanical/seed";
import { onTimedWork, type BimElement } from "@permitzip/bim-kernel";
import { AgentSession, agentActor, InMemoryCommitStore, Sequencer, SyncHub, type AgentSocketFactory, type HubConnection } from "../src";

const NOTE = "Hold pricing until the review";
const determination = { id: "note-1", kind: "determination", name: "Note", determination: { publicNote: "Agreed", privateNote: NOTE } } as unknown as BimElement;

async function setup() {
  const demo = createDemoModel();
  const sequencer = await Sequencer.start(new InMemoryCommitStore({ ...demo, elements: { ...demo.elements, [determination.id]: determination } }));
  const hub = new SyncHub(sequencer);
  const text: string[] = [];
  let next = 0;
  const open = (over: "records" | "text", notes = true) => {
    const socketFactory: AgentSocketFactory = (_url, handlers) => {
      const conn: HubConnection = {
        id: `s-${++next}`,
        send: (data) => { text.push(data); setImmediate(() => handlers.onMessage(data)); },
        ...(over === "records" ? { inProcess: { privateNotes: () => notes, receive: (welcome) => setImmediate(() => handlers.onWelcome?.(welcome)) } } : {}),
      };
      hub.join(conn);
      setImmediate(() => handlers.onOpen());
      return { send: (data) => setImmediate(() => void hub.handle(conn, data)), close: () => hub.leave(conn) };
    };
    return AgentSession.open({ url: "mem://", token: "t", modelId: "demo", actor: agentActor("avery", `run-${next}`, "Agent"), socketFactory });
  };
  return { sequencer, text, open };
}

test("no model is written out as text, and the session holds the same one", async () => {
  const { open, text } = await setup();
  const pieces: string[] = [];
  const stop = onTimedWork(({ what }) => pieces.push(what));
  const records = await open("records").finally(stop);
  expect(pieces).toContain("hand over a whole model");
  expect(pieces).not.toContain("write a whole model");
  expect(text.some((data) => data.includes('"elements"'))).toBe(false);
  const parsed = await open("text");
  expect(records.model()).toStrictEqual(parsed.model());
  records.close();
  parsed.close();
});

test("a session that tries to change what it was given changes nobody's model", async () => {
  const { open, sequencer } = await setup();
  const before = JSON.stringify(await sequencer.head());
  const [one, other] = [await open("records"), await open("records")];
  const terminal = one.model().elements["sd-1"] as unknown as { name: string; [field: string]: unknown };
  expect(() => { terminal.name = "Mine now"; }).toThrow(TypeError);
  expect(() => { delete (one.model().elements["sd-1"] as { kind?: string }).kind; }).toThrow(TypeError);
  delete (one.model().elements as Record<string, BimElement>)["sd-2"];
  expect(other.model().elements["sd-2"]).toBeDefined();
  expect(JSON.stringify(await sequencer.head())).toBe(before);
  one.close();
  other.close();
});

test("private notes reach only a session that may read them, whoever asked first", async () => {
  const { open, sequencer } = await setup();
  for (const notes of [true, false, true, false]) {
    const s = await open("records", notes);
    expect(JSON.stringify(s.model()).includes(NOTE)).toBe(notes);
    expect(s.model().elements[determination.id]).toMatchObject({ determination: { publicNote: "Agreed" } });
    s.close();
  }
  expect(JSON.stringify(await sequencer.head())).toContain(NOTE);
});

test("a session edits from the records it holds, sees others' edits, and the next one starts from them", async () => {
  const { open } = await setup();
  const [one, other] = [await open("records"), await open("text")];
  expect(await one.edit({ type: "set_terminal_cfm", terminalId: "sd-2", cfm: 400 }, { idempotencyKey: "in-process-1" })).toMatchObject({ status: "saved", revision: 1 });
  expect(await other.edit({ type: "set_terminal_cfm", terminalId: "sd-1", cfm: 300 }, { idempotencyKey: "in-process-2" })).toMatchObject({ status: "saved", revision: 2 });
  const [records, parsed] = [await open("records"), await open("text")];
  expect(records.revision()).toBe(2);
  expect(records.model()).toStrictEqual(parsed.model());
  for (let i = 0; i < 200 && one.revision() < 2; i++) await new Promise((r) => setTimeout(r, 5));
  expect(JSON.stringify(one.model())).toBe(JSON.stringify(records.model()));
  for (const s of [one, other, records, parsed]) s.close();
});
