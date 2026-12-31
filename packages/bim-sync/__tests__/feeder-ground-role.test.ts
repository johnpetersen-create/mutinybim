/** @jest-environment node */
import type { Command } from "@permitzip/bim-kernel";
import { referenceDistribution } from "../../bim-kernel/__tests__/fixtures/electrical-building";
import { InMemoryCommitStore, Sequencer, SyncClient, SyncHub, type ServerMessage } from "../src";
import { clientProtocol, serverProtocol, type Protocol } from "../src/protocol-version";

const actor = { id: "editor", name: "Editor", kind: "human" } as const;
const feature = "links:ground_role";
const older = (peer: Protocol) => ({ ...peer, features: peer.features.filter(f => f !== feature) });
const wire = { sets: 1, phaseSize: "4/0", neutralSize: "1", groundSize: "2", material: "cu" as const };
const jumper = { ...wire, groundRole: "ssbj" as const };
const save = (conductors: typeof wire): Command => ({ type: "save_catalog_entry", entry: {
  type: "feeder_type", mark: "F225", poles: 3, ratingA: 225, description: "Example", insulation: "THHN",
  conduit: null, conduitBelowGrade: null, conductors,
} });
const link: Command = { type: "edit_service_link", linkId: "f-h1", electrical: { conductors: jumper } };

it("does not send a ground role to a server that would strip it or reject the link", () => {
  const sent: string[] = [];
  const model = referenceDistribution().head;
  const client = new SyncClient({ send: data => sent.push(data), close: () => {} }, actor, {}, 60_000, { modelId: model.modelId, meter: null });
  const welcome = (protocol: Protocol) => client.receive(JSON.stringify({ type: "welcome", protocol, model }));
  const commands = () => sent.filter(data => data.includes('"type":"command"'));
  try {
    client.opened();
    welcome(older(serverProtocol()));
    for (const command of [save(jumper), link]) {
      expect(client.submit(command)).toMatchObject({ ok: false, error: { message: expect.stringMatching(/ground role/i) } });
    }
    expect(commands()).toHaveLength(0);
    welcome(serverProtocol());
    expect(client.submit(save(jumper)).ok).toBe(true);
    expect(commands()).toHaveLength(1);
    client.closed();
    client.opened();
    client.resendPending();
    welcome(older(serverProtocol()));
    expect(commands()).toHaveLength(1);
    expect(client.saveState()).toMatchObject({ pending: 1, unconfirmed: true, message: expect.stringMatching(/ground role/i) });
    welcome(serverProtocol());
    expect(commands().slice(1)).toEqual(commands().slice(0, 1));
  } finally {
    client.dispose();
  }
});

it("refuses a legacy catalog rewrite that would lose a jumper and still accepts a legacy feeder", async () => {
  const store = new InMemoryCommitStore(referenceDistribution().head);
  const hub = new SyncHub(await Sequencer.start(store));
  const replies: ServerMessage[] = [];
  const conn = { id: "page", send: (data: string) => void replies.push(JSON.parse(data) as ServerMessage) };
  const connect = async (protocol: Protocol) => {
    hub.join(conn, { actorId: actor.id, canWrite: true });
    await hub.handle(conn, JSON.stringify({ type: "hello", actor, protocol, lastRevision: -1 }));
  };
  const write = async (command: Command, idempotencyKey: string) => {
    const request = { actor, command, idempotencyKey, baseRevision: (await store.head()).revision };
    await hub.handle(conn, JSON.stringify({ type: "command", request }));
    const reply = replies.find(m => m.type === "outcome" && m.idempotencyKey === idempotencyKey);
    if (reply?.type !== "outcome") throw new Error("No reply from server");
    return reply.outcome;
  };
  try {
    await connect(older(clientProtocol()));
    expect(await write(save(wire), "legacy-feeder")).toMatchObject({ status: "committed" });
    hub.leave(conn);
    await connect(clientProtocol());
    expect(await write(save(jumper), "explicit-jumper")).toMatchObject({ status: "committed" });
    const before = await store.head();
    hub.leave(conn);
    await connect(older(clientProtocol()));
    expect(await write(save(wire), "blind-rewrite")).toMatchObject({ status: "rejected", error: { message: expect.stringMatching(/ground role/i) } });
    expect((await store.head()).revision).toBe(before.revision);
    hub.leave(conn);
    await connect(clientProtocol());
    expect(await write(link, "explicit-link")).toMatchObject({ status: "committed" });
  } finally {
    hub.leave(conn);
  }
});
