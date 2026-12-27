/** @jest-environment node */
// A travel check answers "clear" only when the host has read its list of linked models and it is empty.
// The whole path runs: the host's reader, the script tool, the local runner and checks.move.
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, analyticalSourceValues, independentFork, linkedElementKey, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import type { IfcReference } from "@permitzip/bim-script/model-files";
import { LOCAL_SCHEMAS, createBimToolServer, type BimToolHost } from "../src";
import { hostedSurfaces } from "../src/linked-ifc";
import { cliLinkedSurfaces, createLocalHost, parseArgs, startInMemoryModelServer, type CliOptions } from "../src/local";

type LinkedSurfaces = BimToolHost["linkedSurfaces"];
const SOURCE = `import { checks, defineScript, units } from "@permitzip/bim-script";
export default defineScript({ kind: "layout", reads: { all: true }, parameters: {}, async run(ctx) {
  const answer = await checks.move(ctx, { partId: "cart", kind: "slide", localAxis: [1, 0, 0], from: units.mm(0), to: units.mm(4000) });
  ctx.report("cart", { state: answer.state, unresolved: answer.unresolved, clearBeforeMm: answer.clearBeforeMm });
} });`;

const rec = (id: string, kind: string, data: Record<string, unknown>) => ({ id, kind, version: 1, authoredRev: {}, ...data }) as unknown as BimElement;
/** A cart with 4 m of open floor and a post beside it, and records that say nothing about where they are. */
const room = (modelId: string, level: Record<string, unknown> = {}, more: readonly BimElement[] = []): ModelState => {
  const box = (id: string, x: number, y: number) => [
    rec(`${id}-type`, "part_type", { definition: { familyName: id, typeName: id, category: "generic", typeParams: [], typeValues: {}, instanceParams: [],
      geometry: [{ kind: "box", center: [0, 0, 500], size: [600, 600, 1000] }], symbol: [], connectors: [], tagFields: [], source: { kind: "builtin", libraryVersion: "1" } } }),
    rec(id, "part", { typeId: `${id}-type`, levelId: "L1", position: { x, y }, offsetMm: 0, rotationDeg: 0, mark: id, values: {} }),
  ];
  const all = [rec("L1", "level", { name: "Level 1", elevationMm: 0, ...level }), ...box("cart", 0, 0), ...box("post", 2000, 2000),
    rec("point", "mechanical.control_point", {}), rec("result", "analysis_result", {}), ...more];
  return { modelId, revision: 0 as ModelState["revision"], elements: Object.fromEntries(all.map(e => [e.id, e])), connections: [], settings: DEFAULT_SETTINGS };
};

/** One tool server over these models. `linked` is asked each time a script runs. */
async function session(models: readonly ModelState[], linked: LinkedSurfaces) {
  const store = startInMemoryModelServer();
  for (const model of models) await store.seed(model);
  const host = createLocalHost({ server: store, repoRoot: resolve(__dirname, "../../.."), ...(linked ? { linkedSurfaces: linked } : {}) });
  const server = createBimToolServer({ host, schemas: LOCAL_SCHEMAS });
  const client = new Client({ name: "no-linked-models", version: "1" });
  const [there, here] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(there), client.connect(here)]);
  return {
    async cart(modelId: string): Promise<unknown> {
      const answer = await client.callTool({ name: "bim_run_script", arguments: { model_id: modelId, script: { source: SOURCE, reads: { all: true } } } });
      const text = (answer.content as { text: string }[])[0]?.text ?? "";
      if (answer.isError) throw new Error(text);
      const result = JSON.parse(text) as { status?: string; report?: { value: unknown }[] };
      return result.status === "refused" ? result : result.report?.[0]?.value;
    },
    async close() {
      await client.close();
      await server.close();
      host.dispose();
      await store.close();
    },
  };
}

const link: IfcReference = { id: "arch", label: "Architecture", currentVersionId: "v1", disciplines: ["architecture"], contributor: null,
  adjustment: { x: 0, y: 0, z: 0, rotationDeg: 0 }, adjustedAt: null,
  versions: [{ id: "v1", number: 1, bytes: 1, fragBytes: 2, fileId: "f", originalFileName: "a.ifc", createdAt: "now", suppliedBy: { name: "T", organization: null } }] };
/** The reader the hosted app and the dev server use, over a list of links. */
const reader = (list: () => Promise<readonly IfcReference[]>, elements: "none" | "unread" = "none"): LinkedSurfaces => {
  const load = hostedSurfaces(list, async () => { if (elements === "unread") throw new Error("still loading"); return { elements: [], skipped: 0 }; });
  return (_extra, _project, modelId) => load(modelId ?? "", async () => true);
};
const inMemory = cliLinkedSurfaces(parseArgs([]) as CliOptions);

/** Records that name the linked model "arch", or say they were made from one. None is in the cart's way. */
const stamp = { linkId: "arch", globalId: "W1", version: "v1", fingerprint: "f" };
const outline = [{ x: 0, y: 3000 }, { x: 1000, y: 3000 }, { x: 1000, y: 4000 }];
const space = (origin: Record<string, unknown>) => rec("other", "space", { number: "1", name: "Room", bounds: { kind: "outline", outline }, origin });
const sensor = (data: Record<string, unknown>) => rec("other", "part", { typeId: "post-type", levelId: "L1", position: { x: 2000, y: 4000 }, offsetMm: 0, rotationDeg: 0, mark: "S", values: {}, ...data });
const NAMES_A_LINK: Record<string, BimElement> = {
  view: rec("other", "view", { name: "Plan", viewType: "floor_plan", props: { references: { arch: { visible: true } } } }),
  "view template": rec("other", "view_template", { name: "Plans", locks: [], props: { references: { arch: { visible: true } } } }),
  "part on a linked wall": sensor({ host: { kind: "linked_wall_face", linkedModelId: "arch", globalId: "W1", start: { x: 0, y: 4000 }, end: { x: 4000, y: 4000 }, stationMm: 2000, side: 1 } }),
  "part on a linked slab": sensor({ host: { kind: "linked", referenceId: "arch", name: "Slab", topMm: 0 } }),
  "copy of a linked element": sensor({ provenance: { linkedCopy: stamp } }),
  "record imported from a link": rec("other", "ifc_set", { provenance: { ifcGlobalId: "S1", ifcReferenceId: "arch", source: "a" } }),
  "stand-in for a linked wall": sensor({ values: analyticalSourceValues("arch", ["W1"]) }),
  "stand-in that names only its source elements": sensor({ values: analyticalSourceValues(null, ["W1"]) }),
  "space from a linked room": space({ kind: "from_linked_room", linkId: "arch", roomRef: "R1" }),
  "space found from linked walls": space({ kind: "detected", detector: "linked-walls-rooms@1", confidence: 1, accepted: true }),
  "dimension to a linked wall": rec("other", "dimension", { dim: { refs: [null, { elementId: linkedElementKey({ sourceId: "arch", globalId: "W1" }), anchor: "mid" }] } }),
};

const CLEAR = { state: "clear", unresolved: [], clearBeforeMm: 4000 };
const UNPROVEN = { state: "not-proven", unresolved: ["$linked-inventory"], clearBeforeMm: 0 };
let linked: NonNullable<LinkedSurfaces>;
let open: Awaited<ReturnType<typeof session>>;

/** A fork takes the records and leaves the links behind. */
const forked = independentFork(room("original", {}, [sensor({ host: { kind: "linked", referenceId: "arch", name: "Slab", topMm: 0 } })]), "fork");

beforeAll(async () => {
  installFirstPartyAddOns();
  open = await session([room("room"), room("level-names-a-link", { linkedStoreys: { arch: "Ground" } }),
    room("level-from-a-link", { source: { referenceId: "arch", storeyId: "S1", storeyName: "Ground" } }), forked,
    ...Object.values(NAMES_A_LINK).map((record, i) => room(`names-${i}`, {}, [record])),
    room("names-nothing", {}, [sensor({ host: { kind: "slab", elementId: "S1" } }), rec("plan", "view", { name: "Linked: none", viewType: "floor_plan", props: { references: {} } })]),
  ], (...args) => linked(...args));
}, 60_000);
afterAll(() => open.close());

it.each<[string, LinkedSurfaces, string?]>([
  ["the command line's in-memory server", inMemory],
  ["a hosted or dev server list with no link in it", reader(async () => [])],
  ["a part on the model's own slab, and a view with no linked model in it", inMemory, "names-nothing"],
])("clear: %s", async (_name, host, model = "room") => {
  if (!host) throw new Error("This host reads no links.");
  linked = host;
  expect(await open.cart(model)).toEqual(CLEAR);
}, 60_000);

it.each<[string, LinkedSurfaces, string?]>([
  ["a host that doesn't say its list is empty", async () => ({ sources: [], note: null })],
  ["a list that can't be read", reader(async () => { throw new Error("offline"); })],
  ["a link that can't be read yet", reader(async () => [link], "unread")],
  ["a link that was read and has nothing in it", reader(async () => [link])],
  ["a read that fails outright", async () => { throw new Error("offline"); }],
  ["an empty list with a warning beside it", async () => ({ sources: [], note: "Some links were skipped.", registrationEmpty: true })],
  ["a level that still names a linked model", inMemory, "level-names-a-link"],
  ["a level made from a linked model's storey", inMemory, "level-from-a-link"],
  ["a fork whose records still name a linked model", inMemory, "fork"],
  ...Object.keys(NAMES_A_LINK).map((name, i): [string, LinkedSurfaces, string] => [name, inMemory, `names-${i}`]),
])("not proven: %s", async (_name, host, model = "room") => {
  if (!host) throw new Error("This host reads no links.");
  linked = host;
  expect(await open.cart(model)).toEqual(UNPROVEN);
}, 60_000);

it.each(["first link", "access lost"])("withholds a clear result if a copy's empty read goes stale: %s", async (change) => {
  let refs: IfcReference[] = [];
  let allowed = true;
  const load = hostedSurfaces(async () => refs, async () => ({ elements: [], skipped: 0 }));
  linked = async () => {
    const read = await load("room", async () => allowed, undefined, "current");
    if (change === "first link") refs = [link];
    else allowed = false;
    return read;
  };
  expect(await open.cart("room")).toMatchObject({
    status: "refused", message: expect.stringContaining("IFC access or registration changed"), nothing_changed: true,
  });
}, 60_000);

it("not proven: a host that reads no links", async () => {
  const none = await session([room("room")], undefined);
  try {
    expect(await none.cart("room")).toEqual(UNPROVEN);
  } finally {
    await none.close();
  }
}, 60_000);
