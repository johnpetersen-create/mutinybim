/** @jest-environment node */
import { asRevision, DEFAULT_SETTINGS, organizationOf, type ModelState } from "@permitzip/bim-kernel";
import { InMemoryCommitStore, Sequencer, SyncClient, SyncHub, type ServerMessage } from "../src";
import { clientProtocol, serverProtocol, type Protocol } from "../src/protocol-version";

const actor = { id: "editor", name: "Editor", kind: "human" } as const;
const empty: ModelState = { modelId: "print-settings", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const optOut = { type: "set_print_capitals", capitals: false } as const;
const black = { type: "set_print_black_only", blackOnly: true } as const;
const optOutFeature = "documents:print_capitals_opt_out";
const older = (peer: Protocol) => ({ ...peer, features: peer.features.filter(feature => feature !== optOutFeature) });

it("keeps the existing lettering capability distinct from preserving an opt-out", () => {
  for (const peer of [clientProtocol(), serverProtocol()]) {
    expect(older(peer).features).toContain("documents:print_capitals");
    expect(peer.features).toContain(optOutFeature);
  }
});

it("refuses a legacy settings writer, then saves black-only without erasing the opt-out", async () => {
  const store = new InMemoryCommitStore(empty);
  const hub = new SyncHub(await Sequencer.start(store));
  const replies: ServerMessage[] = [];
  const conn = { id: "page", send: (data: string) => void replies.push(JSON.parse(data) as ServerMessage) };
  const connect = async (protocol: Protocol) => {
    hub.join(conn, { actorId: actor.id, canWrite: true });
    await hub.handle(conn, JSON.stringify({ type: "hello", actor, protocol, lastRevision: -1 }));
  };
  const save = async (command: typeof optOut | typeof black, idempotencyKey: string) => {
    const request = { actor, command, idempotencyKey, baseRevision: (await store.head()).revision };
    await hub.handle(conn, JSON.stringify({ type: "command", request }));
    const reply = replies.find(m => m.type === "outcome" && m.idempotencyKey === idempotencyKey);
    if (reply?.type !== "outcome") throw new Error("No reply from server");
    return reply.outcome;
  };
  await connect(clientProtocol());
  expect(await save(optOut, "lettering-off")).toMatchObject({ status: "committed" });
  hub.leave(conn);
  await connect(older(clientProtocol()));
  expect(await save(black, "black-old")).toMatchObject({ status: "rejected", error: { message: expect.stringMatching(/lettering/) } });
  expect(organizationOf(await store.head())).toMatchObject({ printCapitals: false, printBlackOnly: false });
  hub.leave(conn);
  await connect(clientProtocol());
  expect(await save(black, "black-new")).toMatchObject({ status: "committed" });
  hub.leave(conn);
  const reopened = JSON.parse(JSON.stringify(await store.head())) as ModelState;
  expect(organizationOf(reopened)).toMatchObject({ printCapitals: false, printBlackOnly: true });
});

it("never sends an opt-out or a rewrite of it to a server that would drop it, including retries", () => {
  const sent: string[] = [];
  const client = new SyncClient({ send: data => sent.push(data), close: () => {} }, actor, {}, 60_000, { modelId: empty.modelId, meter: null });
  const welcome = (protocol: Protocol, model = empty) => client.receive(JSON.stringify({ type: "welcome", protocol, model }));
  const commands = () => sent.filter(data => data.includes('"type":"command"'));
  try {
    client.opened();
    welcome(older(serverProtocol()));
    expect(client.submit(optOut)).toMatchObject({ ok: false, error: { message: expect.stringMatching(/server/) } });
    expect(commands()).toHaveLength(0);
    welcome(serverProtocol());
    expect(client.submit(optOut).ok).toBe(true);
    const off = client.view();
    if (!off) throw new Error("No predicted model");
    expect(organizationOf(off).printCapitals).toBe(false);
    expect(client.submit(black).ok).toBe(true);
    expect(commands()).toHaveLength(2);
    client.closed();
    client.opened();
    client.resendPending();
    welcome(older(serverProtocol()), off);
    expect(client.submit(black).ok).toBe(false);
    expect(commands()).toHaveLength(2);
    expect(client.saveState()).toMatchObject({ pending: 2, unconfirmed: true, message: expect.stringMatching(/lettering/) });
    welcome(serverProtocol(), off);
    expect(commands().slice(2)).toEqual(commands().slice(0, 2));
  } finally {
    client.dispose();
  }
});
