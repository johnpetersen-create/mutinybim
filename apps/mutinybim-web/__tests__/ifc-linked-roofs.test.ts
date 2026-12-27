/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
//
// A roof in a linked IFC reads as a roof however the file writes it. IFC's own
// form is an IfcRoof with no body, made of IfcSlab parts that carry it: what
// MutinyBIM exports and other tools commonly write. The fixture is synthetic
// (scripts/bim/roof-parts.ifc): a floor, a gable roof of two ROOF slabs, a flat
// ROOF slab in no IfcRoof, and an IfcRoof with a body of its own.
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { LINKED_ROOFS_SHOWCASE_SOURCE } from "@permitzip/bim-first-party/seed";
import { exportIfc } from "@permitzip/bim-ifc";
import {
  DEFAULT_SETTINGS, asRevision, buildLinkedReferenceIndex, executeCommand, linkedReferenceRules, surfacesAt, withUpgradePolicy,
  type Command, type LinkedSurfaceSource, type ModelState,
} from "@permitzip/bim-kernel";
import { LOCAL_SCHEMAS, createBimToolServer } from "@permitzip/bim-mcp";
import { fragmentReader, hostedSurfaces, type Probe } from "@permitzip/bim-mcp/linked-ifc";
import { LOCAL_RUNS_WHERE, createLocalHost, startInMemoryModelServer, starterModel } from "@permitzip/bim-mcp/local";
import { modelSliceSchema } from "@permitzip/bim-script";
import type { IfcReference } from "@permitzip/bim-script/model-files";

const REPO_ROOT = resolve(__dirname, "../../..");
const FIXTURE = resolve(REPO_ROOT, "scripts/bim/roof-parts.ifc");
const CONVERT = "packages/bim-devserver/src/linked-convert.ts";
const none = { x: 0, y: 0, z: 0, rotationDeg: 0 };
const FLOOR = "0RoofPartsFloor0000001", SOUTH = "0RoofPartsSouth0000001", NORTH = "0RoofPartsNorth0000001";
const DECK = "0RoofPartsDeck00000001", CANOPY = "0RoofPartsCanopy000001";

let folder: string;
let ifc: string;
let made = 0;

beforeAll(async () => {
  installFirstPartyAddOns();
  folder = await mkdtemp(join(tmpdir(), "ifc-linked-roofs-"));
  ifc = await readFile(FIXTURE, "utf8");
});
afterAll(() => rm(folder, { recursive: true, force: true }));

async function converted(text: string, script = CONVERT): Promise<Buffer> {
  const base = join(folder, String(++made));
  await writeFile(`${base}.ifc`, text);
  await promisify(execFile)(process.execPath, ["--import", "tsx", script, `${base}.ifc`, `${base}.frag`], { cwd: REPO_ROOT });
  return readFile(`${base}.frag`);
}

const reader = (bytes: Buffer) => fragmentReader({ open: async () => ({ body: new Response(Uint8Array.from(bytes)).body! }) });

async function linked(text: string, points?: readonly Probe[], script?: string) {
  const bytes = await converted(text, script);
  const index = await reader(bytes)("active", bytes.length, none, points);
  const source: LinkedSurfaceSource = { modelId: "architect", label: "Architect", elements: index.elements };
  return { source, columns: index.columns, kinds: Object.fromEntries(index.elements.map((el) => [el.globalId, el.kind])) };
}

/** The fixture with one piece of text swapped, which must be there. */
function edited(...swaps: readonly (readonly [string, string])[]): string {
  return swaps.reduce((text, [from, to]) => {
    if (!text.includes(from)) throw new Error(`The fixture no longer has ${from}`);
    return text.replace(from, to);
  }, ifc);
}

function commands(model: ModelState, ...list: readonly Command[]): ModelState {
  return list.reduce((m, command) => {
    const result = withUpgradePolicy(() => true, () => executeCommand(m, command));
    if (!result.ok) throw new Error(`${command.type}: ${result.error.message}`);
    return result.model;
  }, model);
}

const emptyModel = (): ModelState => ({ modelId: "linked-roofs", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });

function over(source: LinkedSurfaceSource, x: number, y: number) {
  const at = surfacesAt(commands(emptyModel(), { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 }), { point: { x, y }, elevationMm: 0 }, [source]);
  if (!at.ok) throw new Error(at.reason);
  return at;
}

const envelopeRoofs = (source: LinkedSurfaceSource) =>
  buildLinkedReferenceIndex([source], linkedReferenceRules()).items.filter((item) => item.rule.envelope === "roof").map((item) => item.ref.globalId).sort();

test("the reader sends one short flag for a slab that is a roof and nothing for a floor", async () => {
  const file = join(folder, "sent.frag");
  await writeFile(file, await converted(edited(["#75,$,.ROOF.", "#75,$,.FLOOR."], ["#66,$,.ROOF.", "#66,$,.NOTDEFINED."])));
  const { stdout } = await promisify(execFile)(process.execPath, ["--import", "tsx", "packages/bim-mcp/src/linked-ifc/surface-worker.ts", file, "0", "0", "0", "0"], { cwd: REPO_ROOT });
  const { elements } = JSON.parse(stdout) as { elements: { globalId: string }[] };
  const listed = new Set(["globalId", "ifcClass", "box", "trianglesMm", "name", "storey"]);
  const extra = Object.fromEntries(elements.map((el) => [el.globalId, Object.entries(el).filter(([key]) => !listed.has(key))]));
  expect(extra).toEqual({ [FLOOR]: [], [DECK]: [], [CANOPY]: [], [SOUTH]: [["roof", 1]], [NORTH]: [["roof", 1]] });
}, 60_000);

test("a roof's slabs and a flat ROOF slab read as roofs, a floor stays a slab, and each roof is there once", async () => {
  const { source, kinds } = await linked(ifc);
  expect(kinds).toEqual({ [FLOOR]: "slab", [SOUTH]: "roof", [NORTH]: "roof", [DECK]: "roof", [CANOPY]: "roof" });
  // What the file calls each one stays, for a view's categories and a script's own filter.
  expect(source.elements.map((el) => el.ifcClass)).toEqual(["IFCSLAB", "IFCSLAB", "IFCSLAB", "IFCSLAB", "IFCROOF"]);
  expect(modelSliceSchema.shape.linkedSources.parse([source])).toEqual([source]);

  expect(envelopeRoofs(source)).toEqual([CANOPY, DECK, NORTH, SOUTH]);

  const hall = over(source, 4000, 1500);
  expect(hall.roof).toMatchObject({ role: "roof", source: { kind: "linked", globalId: SOUTH } });
  expect(hall.structureAbove?.source).toEqual(hall.roof?.source);
  expect(hall.floor?.source).not.toMatchObject({ globalId: SOUTH });
  const porch = over(source, 10_000, 3000);
  expect(porch.roof).toMatchObject({ elevationMm: expect.closeTo(2800, 1), source: { globalId: DECK } });
  expect(over(source, -2000, 3000).roof).toMatchObject({ elevationMm: expect.closeTo(2600, 1), source: { globalId: CANOPY } });
}, 60_000);

test("a floor over a room is never its roof", async () => {
  const { source, kinds } = await linked(edited(["#75,$,.ROOF.", "#75,$,.FLOOR."]));
  expect(kinds[DECK]).toBe("slab");
  const porch = over(source, 10_000, 3000);
  expect(porch.roof).toBeNull();
  expect(porch.structureAbove).toMatchObject({ source: { globalId: DECK } });
  expect(envelopeRoofs(source)).toEqual([CANOPY, NORTH, SOUTH]);
}, 60_000);

test("a slab with no type of its own is a roof when its type says so or an IfcRoof is made of it", async () => {
  const { kinds } = await linked(edited(
    ["#58,$,.ROOF.", "#58,$,$"], ["#66,$,.ROOF.", "#66,$,.NOTDEFINED."], ["#75,$,.ROOF.", "#75,$,.NOTDEFINED."],
    ["#90=", "#87=IFCSLABTYPE('0RoofPartsType00000001',#5,'Deck',$,$,$,$,$,$,.ROOF.);\n#88=IFCRELDEFINESBYTYPE('0RoofPartsRel000000006',#5,$,$,(#77),#87);\n#90="],
  ));
  expect(kinds).toEqual({ [FLOOR]: "slab", [SOUTH]: "roof", [NORTH]: "roof", [DECK]: "roof", [CANOPY]: "roof" });
}, 60_000);

test("an IfcRoof with a body of its own is read from that, and its slabs from what they are typed", async () => {
  const inCanopy = [["(#47,#51,#77,#86)", "(#47,#51,#86)"], ["#90=", "#89=IFCRELAGGREGATES('0RoofPartsRel000000007',#5,$,$,#86,(#77));\n#90="]] as const;
  const untyped = await linked(edited(...inCanopy, ["#75,$,.ROOF.", "#75,$,.NOTDEFINED."]));
  expect(untyped.kinds).toMatchObject({ [CANOPY]: "roof", [DECK]: "slab" });
  // A body the reader has to leave out, here for want of a GlobalId, isn't one to read the roof from.
  const unread = await linked(edited(...inCanopy, ["#75,$,.ROOF.", "#75,$,.NOTDEFINED."], ["'0RoofPartsCanopy000001'", "''"]), [{ xMm: -2000, yMm: 3000 }]);
  expect(unread.kinds).toEqual({ [FLOOR]: "slab", [SOUTH]: "roof", [NORTH]: "roof", [DECK]: "roof" });
  expect(unread.columns).toEqual([expect.objectContaining({ partial: true, hits: [] })]);
  const typed = await linked(edited(...inCanopy));
  expect(typed.kinds).toMatchObject({ [CANOPY]: "roof", [DECK]: "roof" });
  expect(over(typed.source, 10_000, 3000).roof).toMatchObject({ source: { globalId: DECK } });
}, 60_000);

test("a roof made of slabs leaves a vertical line through the file complete, unless a slab has no shape", async () => {
  const points = [{ xMm: 4000, yMm: 1500 }, { xMm: 4000, yMm: 20_000 }];
  const { columns } = await linked(ifc, points);
  expect(columns?.map((column) => [column.partial, column.hits.map((hit) => hit.globalId)])).toEqual([[false, [FLOOR, SOUTH]], [false, []]]);
  expect(columns?.[0]?.hits[1]?.zMm).toEqual([expect.closeTo(4125, 1), expect.closeTo(4375, 1)]);
  const missing = await linked(edited(["#67,#66,$,.ROOF.", "#67,$,$,.ROOF."]), points);
  expect(missing.columns?.map((column) => column.partial)).toEqual([true, true]);
  const bare = await linked(edited(["#51,(#60,#68)", "#47,(#60,#68)"]), points);
  expect(bare.columns?.map((column) => column.partial)).toEqual([true, true]);
}, 90_000);

test("a MutinyBIM export, linked back, has its roof", async () => {
  const model = commands(emptyModel(),
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_level", levelId: "L2", name: "Roof", elevationMm: 4000 },
    { type: "create_element", elementId: "r", kind: "architecture.roof", levelId: "L2", placement: { kind: "area", outline: [{ x: 0, y: 0 }, { x: 10_000, y: 0 }, { x: 10_000, y: 8000 }, { x: 0, y: 8000 }] } },
    { type: "create_element", elementId: "f", kind: "slab", levelId: "L1", placement: { kind: "area", outline: [{ x: 0, y: 0 }, { x: 10_000, y: 0 }, { x: 10_000, y: 8000 }, { x: 0, y: 8000 }] }, size: { thicknessMm: 200 } },
  );
  const { text } = exportIfc({ model, project: { id: "0b7f4c52-6a1e-4d2b-9a43-5d2f0c9e7a11", name: "Linked roofs", number: "1" }, timeStamp: "2026-12-24T00:00:00" });
  const { source } = await linked(text);
  expect(source.elements.map((el) => [el.ifcClass, el.kind]).sort()).toEqual([["IFCSLAB", "roof"], ["IFCSLAB", "slab"]]);
  expect(over(source, 5000, 4000).roof).toMatchObject({ role: "roof", source: { kind: "linked", ifcClass: "IFCSLAB" } });
  expect(envelopeRoofs(source)).toHaveLength(1);
}, 60_000);

test("a roof with a part that isn't measured, such as a plate skylight, never says nothing is there", async () => {
  const skylight = edited(["(#47,#51,#77,#86)", "(#47,#51,#86)"], ["#51,(#60,#68)", "#51,(#60,#68,#77)"], ["#77=IFCSLAB(", "#77=IFCPLATE("], ["#75,$,.ROOF.", "#75,$,.SHEET."]);
  const { columns, kinds } = await linked(skylight, [{ xMm: 10_000, yMm: 3000 }]);
  expect(kinds).toMatchObject({ [SOUTH]: "roof", [NORTH]: "roof" });
  expect(columns).toEqual([expect.objectContaining({ partial: true, hits: [] })]);
}, 60_000);

test("a link converted before this change reads its roofs with no new upload", async () => {
  const before = await linked(ifc, undefined, "apps/mutinybim-web/__tests__/support/convert-as-before.ts");
  expect(before.kinds).toEqual({ [FLOOR]: "slab", [SOUTH]: "roof", [NORTH]: "roof", [DECK]: "roof", [CANOPY]: "roof" });
}, 60_000);

test("the Showcase's copy of this file's index (sheet G-922) is what the reader gives", async () => {
  const { source } = await linked(ifc);
  const tidy = source.elements.map(({ trianglesMm: _faces, box, ...rest }) => ({ ...rest, box: box.map((v) => Math.round(v) + 0) }));
  expect(tidy).toEqual(LINKED_ROOFS_SHOWCASE_SOURCE.elements);
}, 60_000);

test("a script finds the linked roofs and the roof over a point through the core tools", async () => {
  const bytes = await converted(ifc);
  const version = { id: "active", number: 1, bytes: 1, fragBytes: bytes.length, fileId: "file", originalFileName: "roof-parts.ifc", createdAt: "now", suppliedBy: { name: "architect", organization: null } };
  const reference: IfcReference = { id: "architect", label: "Architect", currentVersionId: "active", disciplines: ["architecture"], contributor: null, adjustment: none, adjustedAt: null, versions: [version] };
  const surfaces = hostedSurfaces(async () => [reference], reader(bytes));
  const models = startInMemoryModelServer();
  await models.seed(starterModel("demo"));
  const host = createLocalHost({
    server: models, repoRoot: REPO_ROOT, approve: "auto",
    linkedSurfaces: async (_extra, _project, modelId) => surfaces(modelId ?? "", async () => true),
  });
  const client = new Client({ name: "linked-roofs-test", version: "0.1.0" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([createBimToolServer({ host, schemas: LOCAL_SCHEMAS, runsWhere: LOCAL_RUNS_WHERE }).connect(serverSide), client.connect(clientSide)]);
  try {
    const source = `import { building, defineScript, units } from "@permitzip/bim-script";
export default defineScript({
  kind: "report",
  reads: { levels: true, linked: true },
  parameters: {},
  run(ctx) {
    ctx.report("roofs", ctx.model.linkedElements({ kind: "roof" }).map((e) => e.name));
    ctx.report("slabs", ctx.model.linkedElements({ kind: "slab" }).map((e) => e.name));
    const porch = building.surfacesAt(ctx, { at: { x: units.mm(10000), y: units.mm(3000) }, elevation: units.mm(0) });
    ctx.report("over the porch", porch.roof?.source.kind === "linked" ? porch.roof.source.name : null);
  },
});
`;
    const result = await client.callTool({ name: "bim_run_script", arguments: { model_id: "demo", script: { source, reads: { levels: true, linked: true } } } });
    const body = JSON.parse((result as { content: { text: string }[] }).content[0]!.text) as { status: string; report: { label: string; value: unknown }[] };
    expect(body.status).toBe("reported");
    expect(Object.fromEntries(body.report.map((row) => [row.label, row.value]))).toMatchObject({
      roofs: ["Hall roof south slope", "Hall roof north slope", "Porch deck", "Entry canopy"], slabs: ["Hall floor"], "over the porch": "Porch deck",
    });
  } finally {
    await client.close();
    host.dispose();
    await models.close();
  }
}, 120_000);
