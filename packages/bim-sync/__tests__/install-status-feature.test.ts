/**
 * @jest-environment node
 *
 * #2291: this release advertises `construction:install_status` on both sides,
 * so `set_install_status` works between peers of this release. A writer
 * refuses while any peer lacks it, so an older peer is never sent the field.
 */
import { createDemoModel } from "@permitzip/bim-pack-mechanical/seed";
import { InMemoryCommitStore, Sequencer, SyncHub, type ServerMessage } from "../src";
import { commandSchema, INSTALL_STATUS_FEATURE, type Command } from "@permitzip/bim-kernel";
import { CLIENT_FEATURES, PROTOCOL_FEATURES, SERVER_FEATURES, clientProtocol, peerHas, serverProtocol } from "../src/protocol-version";

describe("installed status protocol", () => {
  it("both sides of this release advertise installed status", () => {
    expect(PROTOCOL_FEATURES.constructionInstallStatus).toBe(INSTALL_STATUS_FEATURE);
    expect(CLIENT_FEATURES).toContain(INSTALL_STATUS_FEATURE);
    expect(SERVER_FEATURES).toContain(INSTALL_STATUS_FEATURE);
    expect(peerHas(serverProtocol(), INSTALL_STATUS_FEATURE)).toBe(true);
    expect(peerHas(clientProtocol(), INSTALL_STATUS_FEATURE)).toBe(true);
    expect(peerHas(undefined, INSTALL_STATUS_FEATURE)).toBe(false);
  });
});

it("enforces edit access and keeps an older late joiner from reading or undoing the field", async () => {
  const store = new InMemoryCommitStore(createDemoModel("install-sync"));
  const hub = new SyncHub(await Sequencer.start(store));
  const connect = async (id: string, canWrite: boolean, older = false) => {
    const actor = { id, name: id, kind: "human" } as const;
    const messages: ServerMessage[] = [];
    const conn = { id, send: (data: string) => void messages.push(JSON.parse(data) as ServerMessage) };
    hub.join(conn, { actorId: id, canWrite });
    const current = clientProtocol();
    const protocol = older ? { ...current, features: current.features.filter(f => f !== INSTALL_STATUS_FEATURE) } : current;
    await hub.handle(conn, JSON.stringify({ type: "hello", actor, lastRevision: -1, protocol }));
    const submit = async (command: Command, idempotencyKey: string) => {
      const request = { actor, baseRevision: (await store.head()).revision, command, idempotencyKey };
      await hub.handle(conn, JSON.stringify({ type: "command", request }));
      const reply = messages.find(m => m.type === "outcome" && m.idempotencyKey === idempotencyKey);
      if (reply?.type !== "outcome") throw new Error("The hub gave no answer");
      return reply.outcome;
    };
    return { submit, messages, conn };
  };
  const record = { type: "set_install_status", elementIds: ["sd-1"], status: "installed", on: "2027-01-10" } satisfies Command;
  const viewer = await connect("viewer", false);
  const editor = await connect("editor", true);
  expect(await viewer.submit(record, "viewer-install")).toMatchObject({ status: "rejected", error: { code: "forbidden" } });
  const saved = await editor.submit(record, "editor-install");
  if (saved.status !== "committed") throw new Error(saved.error.message);
  const old = await connect("older", true, true);
  const welcome = old.messages.find(m => m.type === "welcome");
  expect(welcome?.model.elements["sd-1"]).toBeDefined();
  expect(welcome?.model.elements["sd-1"]).not.toHaveProperty("installStatus");
  await hub.handle(old.conn, JSON.stringify({ type: "undo_history", revision: saved.revision, requestId: "install-history" }));
  const history = old.messages.find(m => m.type === "undo_history_result");
  const prior = history?.changesets[0]?.elements.find(el => el.id === "sd-1");
  expect(prior).toBeDefined();
  expect(prior).not.toHaveProperty("installStatus");
  const undo = { type: "undo", revision: saved.revision } satisfies Command;
  expect(await editor.submit(undo, "old-undo")).toMatchObject({ status: "rejected", error: { code: "undo_refused" } });
  expect(await editor.submit({ ...record, status: "inspected" }, "old-inspection")).toMatchObject({ status: "rejected" });
  expect(await editor.submit(commandSchema.parse({ type: "set_terminal_cfm", terminalId: "sd-1", cfm: 410 }), "flow-edit")).toMatchObject({ status: "committed" });
  const delta = old.messages.find(m => m.type === "changeset")?.changeset;
  expect(delta?.elements.find(el => el.id === "sd-1")).toBeDefined();
  expect(delta?.elements.find(el => el.id === "sd-1")).not.toHaveProperty("installStatus");
  expect(delta?.before?.["sd-1"]).not.toHaveProperty("installStatus");
  expect((await store.head()).elements["sd-1"]).toHaveProperty("installStatus.installed.on", "2027-01-10");
  hub.leave(old.conn);
  expect(await editor.submit({ ...record, status: "inspected" }, "new-inspection")).toMatchObject({ status: "committed" });
});
