/**
 * @jest-environment node
 *
 * #2287: this release advertises `commissioning:results` on both sides, so
 * `record_commissioning_result` works between peers of this release. A writer
 * refuses while any connected peer lacks it, and an older late joiner never
 * sees `commissioningResults` in welcome, deltas or history.
 */
import { createDemoModel } from "@permitzip/bim-pack-mechanical/seed";
import { InMemoryCommitStore, Sequencer, SyncHub, type ServerMessage } from "../src";
import { commandSchema, COMMISSIONING_RESULTS_FEATURE, type Command } from "@permitzip/bim-kernel";
import { CLIENT_FEATURES, PROTOCOL_FEATURES, SERVER_FEATURES, clientProtocol, peerHas, serverProtocol } from "../src/protocol-version";

describe("commissioning results protocol (#2287)", () => {
  it("both sides of this release advertise commissioning results", () => {
    expect(PROTOCOL_FEATURES.commissioningResults).toBe(COMMISSIONING_RESULTS_FEATURE);
    expect(CLIENT_FEATURES).toContain(COMMISSIONING_RESULTS_FEATURE);
    expect(SERVER_FEATURES).toContain(COMMISSIONING_RESULTS_FEATURE);
    expect(peerHas(serverProtocol(), COMMISSIONING_RESULTS_FEATURE)).toBe(true);
    expect(peerHas(clientProtocol(), COMMISSIONING_RESULTS_FEATURE)).toBe(true);
    expect(peerHas(undefined, COMMISSIONING_RESULTS_FEATURE)).toBe(false);
  });

  it("enforces edit access and hides commissioningResults from an older late joiner", async () => {
    const rawBase = createDemoModel("cx-results-sync");
    const partId = "cx-fan-1";
    const existingLevel = Object.values(rawBase.elements).find((e) => e.kind === "level")?.id;
    const levelId = existingLevel ?? "L1";
    const base = {
      ...rawBase,
      elements: {
        ...rawBase.elements,
        ...(existingLevel ? {} : { L1: { id: "L1", kind: "level", version: 0, authoredRev: {}, name: "Level 1", elevationMm: 0 } }),
        "ty.cx-fan": {
          id: "ty.cx-fan",
          kind: "part_type",
          version: 0,
          authoredRev: {},
          definition: {
            familyName: "Test fan",
            typeName: "Sync",
            category: "mechanical_equipment",
            typeParams: [{ name: "airflow", label: "Airflow", kind: "number", unit: "cfm" }],
            typeValues: { airflow: 300 },
            instanceParams: [],
            connectors: [],
            geometry: [{ kind: "box", center: [0, 0, 200], size: [400, 400, 400] }],
            symbol: [{ kind: "rect", center: [0, 0], size: [400, 400] }],
            tagFields: [],
            source: { kind: "builtin", libraryVersion: "test" },
          },
        },
        [partId]: {
          id: partId,
          kind: "part",
          version: 0,
          authoredRev: {},
          typeId: "ty.cx-fan",
          levelId,
          position: { x: 1000, y: 1000 },
          offsetMm: 0,
          rotationDeg: 0,
          mark: "EF-1",
          values: {},
        },
      },
    } as unknown as typeof rawBase;
    const firstPart = { id: partId };
    const store = new InMemoryCommitStore(base);
    const hub = new SyncHub(await Sequencer.start(store));
    const connect = async (id: string, canWrite: boolean, older = false) => {
      const actor = { id, name: id, kind: "human" } as const;
      const messages: ServerMessage[] = [];
      const conn = { id, send: (data: string) => void messages.push(JSON.parse(data) as ServerMessage) };
      hub.join(conn, { actorId: id, canWrite });
      const current = clientProtocol();
      const protocol = older ? { ...current, features: current.features.filter((f) => f !== COMMISSIONING_RESULTS_FEATURE) } : current;
      await hub.handle(conn, JSON.stringify({ type: "hello", actor, lastRevision: -1, protocol }));
      const submit = async (command: Command, idempotencyKey: string) => {
        const request = { actor, baseRevision: (await store.head()).revision, command, idempotencyKey };
        await hub.handle(conn, JSON.stringify({ type: "command", request }));
        const reply = messages.find((m) => m.type === "outcome" && m.idempotencyKey === idempotencyKey);
        if (reply?.type !== "outcome") throw new Error("The hub gave no answer");
        return reply.outcome;
      };
      return { submit, messages, conn };
    };

    const record: Command = {
      type: "record_commissioning_result",
      elementId: firstPart.id,
      templateId: "sync.cx",
      stepKey: "airflow",
      status: "pass",
      measured: 300,
      unit: "cfm",
      tolerance: { percent: 10 },
      recordedBy: "TAB Crew",
      recordedOn: "2026-12-28",
    };

    const viewer = await connect("viewer", false);
    const editor = await connect("editor", true);
    expect(await viewer.submit(record, "viewer-cx")).toMatchObject({ status: "rejected", error: { code: "forbidden" } });
    const saved = await editor.submit(record, "editor-cx");
    if (saved.status !== "committed") throw new Error(saved.error.message);

    const old = await connect("older", true, true);
    const welcome = old.messages.find((m) => m.type === "welcome");
    expect(welcome?.model.elements[firstPart.id]).toBeDefined();
    expect(welcome?.model.elements[firstPart.id]).not.toHaveProperty("commissioningResults");

    await hub.handle(old.conn, JSON.stringify({ type: "undo_history", revision: saved.revision, requestId: "cx-history" }));
    const history = old.messages.find((m) => m.type === "undo_history_result");
    const prior = history?.changesets[0]?.elements.find((el) => el.id === firstPart.id);
    expect(prior).toBeDefined();
    expect(prior).not.toHaveProperty("commissioningResults");

    const undo: Command = { type: "undo", revision: saved.revision };
    expect(await editor.submit(undo, "old-undo")).toMatchObject({ status: "rejected", error: { code: "undo_refused" } });
    expect(await editor.submit({ ...record, status: "fail" }, "old-write")).toMatchObject({ status: "rejected" });

    // Unrelated edits still land and do not leak commissioningResults to the older peer.
    expect(await editor.submit(commandSchema.parse({ type: "set_terminal_cfm", terminalId: "sd-1", cfm: 410 }), "flow-edit")).toMatchObject({ status: "committed" });
    expect((await store.head()).elements[firstPart.id]).toHaveProperty(["commissioningResults", "sync.cx", "airflow", "status"], "pass");

    hub.leave(old.conn);
    expect(await editor.submit({ ...record, status: "fail", measured: 220 }, "new-write")).toMatchObject({ status: "committed" });
  });
});
