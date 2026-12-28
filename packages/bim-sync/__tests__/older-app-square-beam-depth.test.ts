/**
 * @jest-environment node
 *
 * An app from before `beams:depth_square` would draw a sloped beam whose depth is square to it too shallow, on screen
 * and in print. It is asked to update instead of being sent one. A model whose square-depth beams are all level looks
 * the same either way, so it keeps working there, and its edits never drop the field.
 */
import { BEAMS_DEPTH_SQUARE_FEATURE, DEFAULT_SETTINGS, type Actor, type Command, type ModelState } from "@permitzip/bim-kernel";
import { InMemoryCommitStore, Sequencer, SyncClient, SyncHub } from "../src";
import { CLIENT_FEATURES, PROTOCOL_FEATURES, SERVER_FEATURES } from "../src/protocol-version";

const avery: Actor = { id: "user-avery", name: "Avery", kind: "human" };
const settle = async () => { for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r)); };
const line = { kind: "line", start: { x: 0, y: 0 }, end: { x: 3000, y: 0 } } as const;
const placement = (rise: number) => ({ ...line, levelId: "L1", startOffsetMm: 0, endOffsetMm: rise, lateral: "center", vertical: "top" }) as const;

/** An app on this hub; an older one doesn't know the feature. */
function attach(hub: SyncHub, id: string, older: boolean) {
  const received: { readonly type?: string; readonly reason?: string; readonly model?: ModelState }[] = [];
  const conn = { id, send: (data: string) => { received.push(JSON.parse(data)); client.receive(data); } };
  const toServer = (data: string) => {
    const msg = JSON.parse(data);
    if (older && msg.type === "hello") msg.protocol.features = msg.protocol.features.filter((f: string) => f !== BEAMS_DEPTH_SQUARE_FEATURE);
    return JSON.stringify(msg);
  };
  const client: SyncClient = new SyncClient({ send: (data) => void hub.handle(conn, toServer(data)), close: () => hub.leave(conn) }, avery, {}, 60_000, { clientSessionId: `${id}-session`, meter: null });
  hub.join(conn, { actorId: avery.id, canWrite: true });
  client.opened();
  return { client, received };
}

async function open(rise: number) {
  const start: ModelState = { modelId: `older-square-${rise}`, revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const store = new InMemoryCommitStore(start);
  const sequencer = await Sequencer.start(store);
  sequencer.setUpgradePolicy(() => true);
  let n = 0;
  const submit = async (command: Command) => {
    n += 1;
    expect(await sequencer.submit({ idempotencyKey: `square-setup-${n}`, baseRevision: (await store.head()).revision, actor: avery, command })).toMatchObject({ status: "committed" });
  };
  await submit({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  await submit({ type: "create_element", elementId: "r", levelId: "L1", kind: "beam", placement: line, size: { widthMm: 38.1, depthMm: 285.75 }, endOffsetMm: rise, depthMeasured: "square" });
  const hub = new SyncHub(sequencer);
  return { hub, store };
}

it("both sides of this release read it", () => {
  expect(PROTOCOL_FEATURES.beamsDepthSquare).toBe(BEAMS_DEPTH_SQUARE_FEATURE);
  expect(CLIENT_FEATURES).toContain(BEAMS_DEPTH_SQUARE_FEATURE);
  expect(SERVER_FEATURES).toContain(BEAMS_DEPTH_SQUARE_FEATURE);
});

it("tells an older app to reload rather than draw a sloped one too shallow", async () => {
  const { hub } = await open(1000);
  const old = attach(hub, "old", true);
  const current = attach(hub, "current", false);
  await settle();
  expect(old.received.map((m) => m.type)).toEqual(["denied"]);
  expect(old.received[0]?.reason).toMatch(/sloped beam whose depth is measured square to it\. Reload the page/);
  expect(current.received.find((m) => m.type === "welcome")?.model?.elements["r"]).toMatchObject({ depthMeasured: "square" });
});

it("lets an older app work beside a level one, keeps the field through its edits, and asks it to reload once the beam slopes", async () => {
  const { hub, store } = await open(0);
  const old = attach(hub, "old", true);
  await settle();
  expect(old.received[0]?.type).toBe("welcome");
  old.client.submit({ type: "move_elements", ids: ["r"], delta: { x: 0, y: 500 } } as Command);
  await settle();
  expect((await store.head()).elements["r"]).toMatchObject({ start: { x: 0, y: 500 }, depthMeasured: "square" });
  old.client.submit({ type: "set_element_placement", elementId: "r", placement: placement(500) } as Command);
  await settle();
  expect((await store.head()).elements["r"]).toMatchObject({ placement: { endOffsetMm: 500 }, depthMeasured: "square" });
  expect(old.received.at(-1)).toMatchObject({ type: "denied" });
});
