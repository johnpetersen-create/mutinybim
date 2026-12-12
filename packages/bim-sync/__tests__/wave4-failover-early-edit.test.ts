/**
 * @jest-environment node
 *
 * Wave 4 (E) Issue #825:
 * After a group-commit failover where the client saw a non-durable revision
 * (Rev 1) before the old authority died and the new authority booted at durable
 * Rev 0, an edit submitted after `opened()` and BEFORE `welcome` arrives must be
 * held in the pending queue instead of transmitted early with pre-failover
 * `baseRevision: 1`. Once `welcome` clamps `baseRevision` to `0`, the edit is
 * transmitted once and commits cleanly with zero `stale_base` refusals and zero
 * `onModelReset` page reloads.
 */
import { type Actor, type CommandRequest } from "@permitzip/bim-kernel";
import { createDemoModel } from "@permitzip/bim-pack-mechanical/seed";
import {
  DurableLog,
  GroupCommitMemoryStore,
  Sequencer,
  SyncClient,
  SyncHub,
  type CommitOutcome,
  type HubConnection,
} from "../src";

const FT = 304.8;
const HUMAN: Actor = { id: "user-1", name: "User One", kind: "human" };

describe("Wave 4 (E) Issue #825: failover early-edit held until welcome", () => {
  it("queues an edit submitted between opened() and welcome after group-commit failover and commits it without stale_base or onModelReset", async () => {
    const initial = createDemoModel();
    const taps = Object.values(initial.elements).filter((el) => el.kind === "tap");
    const [tapA, tapB] = taps;
    if (!tapA || !tapB) throw new Error("demo model needs at least two taps");

    // Authority 1: group-commit with a slow durable write so Rev 1 is broadcast
    // before durability, then crashes before the batch reaches the durable log.
    const log1 = new DurableLog(initial, 50);
    const seq1 = await Sequencer.start(new GroupCommitMemoryStore(log1));
    const hub1 = new SyncHub(seq1);

    // Authority 2: fresh owner booted from the durable snapshot at Rev 0.
    const log2 = new DurableLog(initial, 0);
    const seq2 = await Sequencer.start(new GroupCommitMemoryStore(log2));
    const hub2 = new SyncHub(seq2);

    const sentToActive: Array<{ type: string; request?: CommandRequest }> = [];
    const outcomes: Array<{ req: CommandRequest; outcome: CommitOutcome }> = [];
    const resets: Array<{ fromRevision: number; toRevision: number; droppedEdits: number }> = [];

    let activeHub = hub1;
    let holdWelcome = false;
    let heldWelcomeRaw: string | null = null;
    const inflight: Promise<unknown>[] = [];

    const conn: HubConnection = {
      id: "client-1",
      send: (raw: string) => {
        const parsed = JSON.parse(raw) as { type: string };
        if (holdWelcome && parsed.type === "welcome") {
          heldWelcomeRaw = raw;
          return;
        }
        client.receive(raw);
      },
    };

    const client = new SyncClient(
      {
        send: (raw: string) => {
          const parsed = JSON.parse(raw) as { type: string; request?: CommandRequest };
          sentToActive.push(parsed);
          inflight.push(activeHub.handle(conn, raw));
        },
        close: () => activeHub.leave(conn),
      },
      HUMAN,
      {
        onOutcome: (req, outcome) => outcomes.push({ req, outcome }),
        onModelReset: (info) => resets.push(info),
      },
      60_000,
    );

    const settle = async () => {
      while (inflight.length > 0) {
        const batch = inflight.splice(0);
        await Promise.all(batch);
      }
    };

    // 1. Connect to Authority 1 at Rev 0.
    hub1.join(conn);
    client.opened();
    await settle();
    expect(client.confirmedRevision()).toBe(0);

    // 2. Another client submits an edit that Authority 1 broadcasts optimistically
    //    at non-durable Rev 1 (durableRevision stays 0).
    const otherConn: HubConnection = { id: "other", send: () => {} };
    hub1.join(otherConn);
    const undurable = hub1.handle(
      otherConn,
      JSON.stringify({
        type: "command",
        request: {
          idempotencyKey: "edit-0001",
          baseRevision: 0,
          actor: { id: "other", name: "Other", kind: "human" },
          command: { type: "slide_branch", tapId: tapA.id, s: 4 * FT },
        },
      }),
    );
    await new Promise((r) => setTimeout(r, 10));
    expect(client.confirmedRevision()).toBe(1);

    // 3. Authority 1 crashes; client disconnects and reconnects to Authority 2 (Rev 0),
    //    while `welcome` is still in flight.
    hub1.leave(conn);
    client.closed();
    activeHub = hub2;
    sentToActive.length = 0;
    holdWelcome = true;
    hub2.join(conn);
    client.opened();
    await settle();
    expect(heldWelcomeRaw).not.toBeNull();

    // 4. User submits an edit BEFORE welcome arrives.
    const tapBNextS = tapB.s > 300 ? tapB.s - 150 : tapB.s + 150;
    const early = client.submit(
      { type: "slide_branch", tapId: tapB.id, s: tapBNextS },
      { idempotencyKey: "edit-0002" },
    );
    expect(early.ok).toBe(true);
    // Optimistic preview updates locally, but NOTHING is transmitted on the wire yet.
    expect((client.view()?.elements[tapB.id] as { s: number }).s).toBeCloseTo(tapBNextS, 6);
    expect(sentToActive.filter((m) => m.type === "command")).toHaveLength(0);

    // 5. Welcome arrives from Authority 2 (Rev 0). Client clamps baseRevision to 0
    //    and sends the edit ONCE with baseRevision: 0.
    holdWelcome = false;
    const welcome = heldWelcomeRaw!;
    heldWelcomeRaw = null;
    client.receive(welcome);
    await settle();

    const commandsSent = sentToActive.filter((m) => m.type === "command");
    expect(commandsSent).toHaveLength(1);
    expect(commandsSent[0]?.request?.idempotencyKey).toBe("edit-0002");
    expect(commandsSent[0]?.request?.baseRevision).toBe(0);

    // 6. Edit commits cleanly at Rev 1 with zero stale_base refusals and zero resets.
    expect(resets).toEqual([]);
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]?.outcome).toMatchObject({ status: "committed", revision: 1 });
    expect(client.confirmedRevision()).toBe(1);
    expect((client.confirmedModel()?.elements[tapB.id] as { s: number }).s).toBeCloseTo(tapBNextS, 6);
    expect((await seq2.head()).revision).toBe(1);

    client.dispose();
    await undurable;
  });

  it("holds edits submitted while offline and flushes them once welcome arrives after reconnect", async () => {
    const initial = createDemoModel();
    const tap = Object.values(initial.elements).find((el) => el.kind === "tap");
    if (!tap) throw new Error("demo model needs a tap");

    const log = new DurableLog(initial, 0);
    const sequencer = await Sequencer.start(new GroupCommitMemoryStore(log));
    const hub = new SyncHub(sequencer);
    const sent: Array<{ type: string }> = [];
    const inflight: Promise<unknown>[] = [];

    const conn: HubConnection = { id: "c1", send: (raw) => client.receive(raw) };
    const client = new SyncClient(
      {
        send: (raw) => {
          sent.push(JSON.parse(raw) as { type: string });
          inflight.push(hub.handle(conn, raw));
        },
        close: () => hub.leave(conn),
      },
      HUMAN,
      {},
      60_000,
    );
    const settle = async () => {
      while (inflight.length > 0) await Promise.all(inflight.splice(0));
    };

    hub.join(conn);
    client.opened();
    await settle();

    // Go offline and submit an edit.
    hub.leave(conn);
    client.closed();
    sent.length = 0;

    const offlineEdit = client.submit(
      { type: "slide_branch", tapId: tap.id, s: 6 * FT },
      { idempotencyKey: "offline-queued-edit" },
    );
    expect(offlineEdit.ok).toBe(true);
    expect(sent).toHaveLength(0);

    // Reconnect: hello -> welcome -> flush queued edit -> committed at Rev 1.
    hub.join(conn);
    client.opened();
    await settle();

    expect(client.confirmedRevision()).toBe(1);
    expect((client.confirmedModel()?.elements[tap.id] as { s: number }).s).toBeCloseTo(6 * FT, 6);
    client.dispose();
  });
});
