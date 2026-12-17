/**
 * @jest-environment node
 *
 * Mixed-version SyncHub + SyncClient test for `documents:viewport_title`:
 * a fresh peer saves `set_viewport_title` with `title`, while an older peer
 * without the feature blocks `title` writes cleanly while still accepting title moves.
 */
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Actor, type Command, type ModelState, type Revision, type Viewport } from "@permitzip/bim-kernel";
import { InMemoryCommitStore, PROTOCOL_FEATURES, Sequencer, SyncClient, SyncHub, queryElements, type CommitOutcome } from "../src";

const avery: Actor = { id: "user-avery", name: "Avery", kind: "human" };
const priya: Actor = { id: "user-priya", name: "Priya", kind: "human" };

async function settle(): Promise<void> {
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
}

function seedModel(): ModelState {
  return withUpgradePolicy(
    () => true,
    () => {
      let m: ModelState = { modelId: "vp-title-sync", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
      const cmds: Command[] = [
        { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
        { type: "create_view", viewId: "v-1", name: "Level 1 Plan", viewType: "floor_plan", props: { level: "Level 1", scale: 48 } },
        { type: "create_sheet", sheetId: "sh-1", number: "A-101", name: "Floor Plan" },
        { type: "place_viewport", viewportId: "vp-1", sheetId: "sh-1", viewId: "v-1", center: { x: 300, y: 250 } },
      ];
      for (const cmd of cmds) {
        const r = executeCommand(m, cmd);
        if (!r.ok) throw new Error(r.error.message);
        m = { ...r.model, revision: (m.revision + 1) as Revision };
      }
      return m;
    },
  );
}

function attach(hub: SyncHub, actor: Actor, id: string, stripFeature?: string) {
  const outcomes: CommitOutcome[] = [];
  const conn = {
    id,
    send: (data: string) => client.receive(data),
  };
  const toServer = (data: string) => {
    if (!stripFeature) return data;
    const msg = JSON.parse(data) as { type?: string; protocol?: { version: number; features: string[] } };
    if (msg.type === "hello" && msg.protocol) {
      return JSON.stringify({
        ...msg,
        protocol: { ...msg.protocol, features: msg.protocol.features.filter((f) => f !== stripFeature) },
      });
    }
    return data;
  };
  const client: SyncClient = new SyncClient(
    { send: (data) => void hub.handle(conn, toServer(data)), close: () => hub.leave(conn) },
    actor,
    { onOutcome: (_req, outcome) => outcomes.push(outcome) },
    60_000,
    { clientSessionId: `${id}-session`, meter: null },
  );
  hub.join(conn, { actorId: actor.id, canWrite: true });
  client.opened();
  return { client, outcomes, close: () => hub.leave(conn) };
}

describe("viewport title sync feature gate", () => {
  it("commits title changes when every peer reads documents:viewport_title and refuses when an older peer is connected", async () => {
    const seq = await Sequencer.start(new InMemoryCommitStore(seedModel()));
    const hub = new SyncHub(seq);

    const fresh = attach(hub, avery, "fresh");
    await settle();

    fresh.client.submit({ type: "set_viewport_title", viewportId: "vp-1", title: "none" });
    await settle();
    expect(fresh.outcomes[0]?.status).toBe("committed");
    expect(((await seq.head()).elements["vp-1"] as Viewport).title).toBe("none");

    // An older peer without documents:viewport_title joins: title changes are refused, title moves still work.
    const older = attach(hub, priya, "older", PROTOCOL_FEATURES.viewportTitle);
    await settle();

    fresh.client.submit({ type: "set_viewport_title", viewportId: "vp-1", title: "no_line" });
    await settle();
    const rejected = fresh.outcomes[1];
    expect(rejected?.status).toBe("rejected");
    if (rejected?.status === "rejected") expect(rejected.error.message).toMatch(/Viewport titles/);

    fresh.client.submit({ type: "set_viewport_title", viewportId: "vp-1", titleOffsetMm: { x: 8, y: 6 } });
    await settle();
    expect(fresh.outcomes[2]?.status).toBe("committed");
    expect(((await seq.head()).elements["vp-1"] as Viewport).titleOffsetMm).toEqual({ x: 8, y: 6 });

    older.close();
    fresh.close();
  });

  it("reports viewport sheet, view, scale, and title mode in queryElements facts", () => {
    const m0 = seedModel();
    const res = withUpgradePolicy(() => true, () => executeCommand(m0, { type: "set_viewport_title", viewportId: "vp-1", title: "no_line" }));
    if (!res.ok) throw new Error(res.error.message);
    const queried = queryElements(res.model, { kinds: ["viewport"] });
    expect(queried.total).toBe(1);
    expect(queried.rows[0]?.facts).toMatchObject({
      sheet: "A-101 (sh-1)",
      view: "Level 1 Plan (v-1)",
      title: "no_line",
      scale: '1/4" = 1\'-0"',
    });
    const metric: ModelState = { ...res.model, settings: { ...res.model.settings, unitSystem: "metric" } };
    expect(queryElements(metric, { kinds: ["viewport"] }).rows[0]?.facts.scale).toBe("1:48");
  });
});
