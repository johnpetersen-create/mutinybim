// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { asElementId, asRevision, DEFAULT_SETTINGS, type Actor, type Command, type ModelState } from "@permitzip/bim-kernel";
import { clientProtocol, InMemoryCommitStore, PROTOCOL_FEATURES, Sequencer, SyncHub } from "../src";

it.each(["record", "value"])("keeps a restored %s basis behind the same peer gate as a write", async scope => {
  const actor: Actor = { id: "surveyor", name: "Surveyor", kind: "human" };
  const model: ModelState = {
    modelId: "basis-sync", revision: asRevision(0), connections: [], settings: DEFAULT_SETTINGS,
    elements: {
      l1: { id: asElementId("l1"), version: 1, authoredRev: {}, kind: "level", name: "Level 1", elevationMm: 0 },
      w1: {
        id: asElementId("w1"), version: 1, authoredRev: {}, partition: { level: "Level 1", zone: "Z1", discipline: "architecture" },
        kind: "wall", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 }, thickness: 200, height: 3000, wallType: "Exterior",
      },
    },
  };
  const seq = await Sequencer.start(new InMemoryCommitStore(model));
  const hub = new SyncHub(seq);
  const feature = PROTOCOL_FEATURES.valuesBasis;
  const older = async (id: string) => {
    const conn = { id, send: jest.fn() };
    const page = clientProtocol();
    hub.join(conn, { actorId: actor.id, canWrite: false });
    await hub.handle(conn, JSON.stringify({
      type: "hello", actor, lastRevision: -1, token: "test", modelId: model.modelId,
      protocol: { ...page, features: page.features.filter(f => f !== feature) },
    }));
    expect(conn.send).toHaveBeenCalledWith(expect.stringContaining('"welcome"'));
    expect(hub.everyoneReads(feature)).toBe(false);
    return () => hub.leave(conn);
  };
  let n = 0;
  const submit = async (command: Command) => seq.submit({ command, actor, baseRevision: (await seq.head()).revision, idempotencyKey: "basis-" + ++n });
  const write = { type: "set_element_basis", elementId: "w1", ...(scope === "value" ? { key: "height" } : {}), basis: { maturity: "measured" } } as const;
  const leave = await older("older");
  expect(await submit(write)).toMatchObject({ status: "rejected" });
  leave();
  expect(hub.everyoneReads(feature)).toBe(true);
  expect(await submit(write)).toMatchObject({ status: "committed" });
  const before = (await seq.head()).elements.w1;
  expect(await submit({ ...write, basis: null })).toMatchObject({ status: "committed" });
  const cleared = await seq.head();
  const undo = { type: "undo", revision: cleared.revision } as const;
  const disconnect = await older("again");
  try {
    expect(await submit(undo)).toMatchObject({ status: "rejected", error: { code: "undo_refused" } });
    expect((await seq.head()).revision).toBe(cleared.revision);
  } finally { disconnect(); }
  expect(await submit(undo)).toMatchObject({ status: "committed" });
  const expected = scope === "value" ? { valueBasis: { height: write.basis } } : { provenance: { basis: write.basis } };
  expect(before).toMatchObject(expected);
  expect((await seq.head()).elements.w1).toMatchObject({ ...expected, height: 3000 });
});
