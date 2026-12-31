/**
 * @jest-environment node
 *
 * A schedule split into sections through the live service: it waits for pages that can't read sections, undoes and
 * redoes in one step, and comes back the same after the model is saved and opened again.
 */
import { DEFAULT_SETTINGS, buildSheetSceneFor, commandSchema, executeCommand, exampleFloorDrain, scheduleSectionPlan, withUpgradePolicy, type Actor, type Command, type ModelState, type Revision, type ViewElement } from "@permitzip/bim-kernel";
import { InMemoryCommitStore, PROTOCOL_FEATURES, Sequencer, SyncClient, SyncHub, type CommitOutcome } from "../src";

const avery: Actor = { id: "user-avery", name: "Avery", kind: "human" };
const priya: Actor = { id: "user-priya", name: "Priya", kind: "human" };
const marks = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `FD-${String(from + i).padStart(3, "0")}`);
const split: Command = {
  type: "batch_documents", label: "Split the schedule",
  commands: [
    { type: "add_schedule_section", viewportId: "a", viewId: "v", sheetId: "s1", topLeft: { x: 20, y: 20 }, maxHeightMm: 100 },
    { type: "add_schedule_section", viewportId: "b", viewId: "v", sheetId: "s1", topLeft: { x: 260, y: 20 }, maxHeightMm: 60 },
    { type: "add_schedule_section", viewportId: "c", viewId: "v", sheetId: "s2", topLeft: { x: 20, y: 20 } },
  ],
};

async function settle(): Promise<void> {
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
}

function seed(): ModelState {
  const commands = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    ...marks(1, 40).map((mark, i) => ({ type: "place_part", partId: `d${i}`, typeId: "test.drain", ...(i === 0 ? { partType: exampleFloorDrain() } : {}), levelId: "L1", discipline: "plumbing", position: { x: i * 1000, y: 0 }, mark })),
    { type: "create_view", viewId: "v", name: "Floor drains", viewType: "schedule", props: { schedule: { category: "plumbing_fixture", columns: [{ field: "mark" }] } } },
    ...[1, 2].map((n) => ({ type: "create_sheet", sheetId: `s${n}`, number: `P-60${n}`, name: "Schedules" })),
  ];
  return withUpgradePolicy(() => true, () => commands.reduce<ModelState>((m, raw) => {
    const done = executeCommand(m, commandSchema.parse(raw));
    if (!done.ok) throw new Error(done.error.message);
    return { ...done.model, revision: (m.revision + 1) as Revision };
  }, { modelId: "sections-sync", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }));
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
  const send = async (command: Command): Promise<CommitOutcome | undefined> => {
    client.submit(command);
    await settle();
    return outcomes.at(-1);
  };
  return { send, close: () => hub.leave(conn) };
}

/** The marks each sheet prints, and what each viewport of the schedule stores. */
function state(m: ModelState) {
  const printed = (sheetId: string) => buildSheetSceneFor(m, sheetId, { projectName: "P" }).primitives.flatMap((p) => (p.kind === "text" && /^FD-\d+$/.test(p.text) ? [p.text] : []));
  const stored = ["a", "b", "c"].map((id) => {
    const vp = m.elements[id];
    return vp?.kind === "viewport" && !vp.deleted ? { center: vp.center, size: vp.size, section: vp.scheduleSection } : null;
  });
  return { rows: [...printed("s1"), ...printed("s2")], stored };
}
const revisionOf = (outcome: CommitOutcome | undefined): number => {
  if (outcome?.status !== "committed") throw new Error(`not saved: ${JSON.stringify(outcome)}`);
  return outcome.revision;
};

describe("a split schedule on the live service", () => {
  it("waits for an older page to update before splitting", async () => {
    const hub = new SyncHub(await Sequencer.start(new InMemoryCommitStore(seed())));
    const fresh = open(hub, avery, "fresh");
    const older = open(hub, priya, "older", PROTOCOL_FEATURES.scheduleSections);
    await settle();
    const refused = await fresh.send(split);
    expect(refused?.status === "rejected" && refused.error.message).toMatch(/can't be split yet: .*older version/);
    older.close();
    await settle();
    expect((await fresh.send(split))?.status).toBe("committed");
    fresh.close();
  });

  it("undoes and redoes in one step", async () => {
    const seq = await Sequencer.start(new InMemoryCommitStore(seed()));
    const page = open(new SyncHub(seq), avery, "page");
    await settle();
    const first = revisionOf(await page.send(split));
    const done = state(await seq.head());
    expect(done.rows).toEqual(marks(1, 40));

    const taller = revisionOf(await page.send({ type: "set_schedule_section", viewportId: "a", maxHeightMm: 160 }));
    const after = state(await seq.head());
    expect(after.rows).toEqual(marks(1, 40));
    expect(after.stored).not.toEqual(done.stored);

    // Undo the height, redo it, then undo that and the split.
    const undone = revisionOf(await page.send({ type: "undo", revision: taller }));
    expect(state(await seq.head())).toEqual(done);
    const redone = revisionOf(await page.send({ type: "undo", revision: undone }));
    expect(state(await seq.head())).toEqual(after);

    revisionOf(await page.send({ type: "undo", revision: redone }));
    revisionOf(await page.send({ type: "undo", revision: first }));
    expect(state(await seq.head()).stored).toEqual([null, null, null]);
    page.close();
  });

  it("opens again as it was saved", async () => {
    const store = new InMemoryCommitStore(seed());
    const seq = await Sequencer.start(store);
    const page = open(new SyncHub(seq), avery, "page");
    await settle();
    revisionOf(await page.send(split));
    const saved = await seq.head();
    page.close();
    const reopened = await (await Sequencer.start(store)).head();
    expect(reopened.revision).toBe(saved.revision);
    expect(state(reopened)).toEqual(state(saved));
    expect(state(reopened).rows).toEqual(marks(1, 40));
    // And from a saved file.
    const file = JSON.parse(JSON.stringify(reopened)) as ModelState;
    expect(scheduleSectionPlan(file, file.elements.v as ViewElement)?.sections).toHaveLength(3);
    expect(state(file)).toEqual(state(saved));
  });

  it("keeps an undone deletion of a section where it was", async () => {
    const seq = await Sequencer.start(new InMemoryCommitStore(seed()));
    const page = open(new SyncHub(seq), avery, "page");
    await settle();
    await page.send(split);
    const before = state(await seq.head());
    const removed = revisionOf(await page.send({ type: "remove_viewport", viewportId: "b" }));
    expect(state(await seq.head()).rows).toEqual(marks(1, 40));
    revisionOf(await page.send({ type: "undo", revision: removed }));
    expect(state(await seq.head())).toEqual(before);
    page.close();
  });
});
