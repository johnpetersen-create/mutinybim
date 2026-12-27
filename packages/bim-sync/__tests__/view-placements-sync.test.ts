/**
 * @jest-environment node
 *
 * One chart on several sheets while pages from two builds are open (#2505).
 * A page from before `views:placements` stops a second placement being made.
 * It still opens a model that already holds one, and its edits still save.
 */
import { DEFAULT_SETTINGS, commandSchema, documentIndex, executeCommand, withUpgradePolicy, type Actor, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { InMemoryCommitStore, PROTOCOL_FEATURES, Sequencer, SyncClient, SyncHub, type CommitOutcome } from "../src";

const avery: Actor = { id: "user-avery", name: "Avery", kind: "human" };
const priya: Actor = { id: "user-priya", name: "Priya", kind: "human" };
const chart = { v: 1, space: "xy", sources: [{ id: "t", source: "table", params: { columns: [{ id: "a", label: "A" }, { id: "b", label: "B" }], rows: [["x", 1], ["y", 2]] } }], layers: [{ id: "l", source: "t", mark: "bar", fields: { x: "a", y: "b" } }] };
const place = (sheet: number): Command => ({ type: "place_viewport", viewportId: `vp-${sheet}`, sheetId: `s${sheet}`, viewId: "chart", center: { x: 200, y: 200 } });

async function settle(): Promise<void> {
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
}

function seed(): ModelState {
  const commands = [
    ...[1, 2, 3].map((n) => ({ type: "create_sheet", sheetId: `s${n}`, number: `G-10${n}`, name: `Sheet ${n}` })),
    { type: "create_view", viewId: "chart", name: "Loads", viewType: "chart", props: { chart } },
    place(1),
  ];
  return withUpgradePolicy(() => true, () => commands.reduce<ModelState>((m, raw) => {
    const done = executeCommand(m, commandSchema.parse(raw));
    if (!done.ok) throw new Error(done.error.message);
    return { ...done.model, revision: (m.revision + 1) as Revision };
  }, { modelId: "placements-sync", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }));
}

/** A page on the hub. `without` leaves one feature out of its hello, as an older build would. */
function open(hub: SyncHub, actor: Actor, id: string, without?: string) {
  const outcomes: CommitOutcome[] = [];
  const conn = { id, send: (data: string) => client.receive(data) };
  const hello = (data: string): string => {
    const msg = JSON.parse(data) as { type?: string; protocol?: { features: string[] } };
    return without && msg.type === "hello" && msg.protocol ? JSON.stringify({ ...msg, protocol: { ...msg.protocol, features: msg.protocol.features.filter((f) => f !== without) } }) : data;
  };
  const client: SyncClient = new SyncClient(
    { send: (data) => void hub.handle(conn, hello(data)), close: () => hub.leave(conn) },
    actor,
    { onOutcome: (_req, outcome) => outcomes.push(outcome) },
    60_000,
    { clientSessionId: `${id}-session`, meter: null },
  );
  hub.join(conn, { actorId: actor.id, canWrite: true });
  client.opened();
  return { client, outcomes, close: () => hub.leave(conn) };
}

describe("a chart on several sheets, with an older page open", () => {
  it("waits for the older page, and that page still opens and edits a model that has one", async () => {
    const seq = await Sequencer.start(new InMemoryCommitStore(seed()));
    const hub = new SyncHub(seq);
    const sheets = async () => (documentIndex(await seq.head()).placementsByView.get("chart") ?? []).map((vp) => vp.sheetId);
    const fresh = open(hub, avery, "fresh");
    await settle();

    const early = open(hub, priya, "older-1", PROTOCOL_FEATURES.viewPlacements);
    await settle();
    fresh.client.submit(place(2));
    await settle();
    const refused = fresh.outcomes[0];
    expect(refused?.status === "rejected" && refused.error.message).toMatch(/already on sheet G-101, and it can't go on a second sheet yet: .*older version/);
    expect(await sheets()).toEqual(["s1"]);
    early.close();
    await settle();

    fresh.client.submit(place(2));
    await settle();
    expect(fresh.outcomes[1]?.status).toBe("committed");
    expect(await sheets()).toEqual(["s1", "s2"]);

    const late = open(hub, priya, "older-2", PROTOCOL_FEATURES.viewPlacements);
    await settle();
    late.client.submit({ type: "move_viewport", viewportId: "vp-2", center: { x: 260, y: 220 } });
    await settle();
    expect(late.outcomes[0]?.status).toBe("committed");
    expect((await seq.head()).elements["vp-2"]).toMatchObject({ center: { x: 260, y: 220 } });
    expect(await sheets()).toEqual(["s1", "s2"]);
    late.close();
    fresh.close();
  });

  it("won't undo a removal into a second placement the older page can't read", async () => {
    const seq = await Sequencer.start(new InMemoryCommitStore(seed()));
    const hub = new SyncHub(seq);
    const sheets = async () => (documentIndex(await seq.head()).placementsByView.get("chart") ?? []).map((vp) => vp.sheetId);
    const fresh = open(hub, avery, "fresh");
    await settle();
    fresh.client.submit(place(2));
    await settle();
    fresh.client.submit({ type: "remove_viewport", viewportId: "vp-2" });
    await settle();
    const removal = fresh.outcomes[1];
    if (removal?.status !== "committed") throw new Error("The removal wasn't saved");
    expect(await sheets()).toEqual(["s1"]);

    const older = open(hub, priya, "older", PROTOCOL_FEATURES.viewPlacements);
    await settle();
    fresh.client.submit({ type: "undo", revision: removal.revision });
    await settle();
    const refused = fresh.outcomes[2];
    expect(refused?.status === "rejected" && refused.error.message).toMatch(/can't go on a second sheet yet: .*older version/);
    expect(await sheets()).toEqual(["s1"]);

    older.close();
    await settle();
    fresh.client.submit({ type: "undo", revision: removal.revision });
    await settle();
    expect(fresh.outcomes[3]?.status).toBe("committed");
    expect(await sheets()).toEqual(["s1", "s2"]);
    fresh.close();
  });

  it("still undoes moving a chart to another sheet while an older page is open, since it stays on one", async () => {
    const seq = await Sequencer.start(new InMemoryCommitStore(seed()));
    const hub = new SyncHub(seq);
    const sheets = async () => (documentIndex(await seq.head()).placementsByView.get("chart") ?? []).map((vp) => vp.sheetId);
    const fresh = open(hub, avery, "fresh");
    const older = open(hub, priya, "older", PROTOCOL_FEATURES.viewPlacements);
    await settle();
    fresh.client.submit({ type: "batch_documents", label: "Move to G-102", commands: [{ type: "remove_viewport", viewportId: "vp-1" }, place(2)] } as Command);
    await settle();
    expect(fresh.outcomes[0]).toMatchObject({ status: "committed" });
    expect(await sheets()).toEqual(["s2"]);
    fresh.client.submit({ type: "undo", revision: fresh.outcomes[0]?.status === "committed" ? fresh.outcomes[0].revision : -1 });
    await settle();
    expect(fresh.outcomes[1]).toMatchObject({ status: "committed" });
    expect(await sheets()).toEqual(["s1"]);
    older.close();
    fresh.close();
  });
});
