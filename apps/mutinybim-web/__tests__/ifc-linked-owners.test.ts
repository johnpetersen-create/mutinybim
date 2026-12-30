/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
//
// Whose work an object of a linked IFC is, read from a real file by the reader
// the hosted app and the dev server share. The fixture is synthetic
// (scripts/bim/services.ifc): objects whose class, type, subtype or system each
// settles it, and one the file says nothing of.
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { LINKED_SERVICES_SHOWCASE_SOURCE, showcaseLinkedTradeRows } from "@permitzip/bim-first-party/seed";
import { importIfc } from "@permitzip/bim-ifc";
import { DEFAULT_SETTINGS, asRevision, linkedObjectDisciplines, listDisciplines, shownDisciplinesOf, type LinkedSurfaceSource, type ModelState } from "@permitzip/bim-kernel";
import { fragmentReader } from "@permitzip/bim-mcp/linked-ifc";
import { defineScript, modelSliceSchema, runScript, sliceModel, type ScriptContext } from "@permitzip/bim-script";
import { hostModel } from "../../../packages/bim-ifc/__tests__/i9-fixtures";
import { SETTLED } from "../../../packages/bim-mcp/src/linked-ifc/owner-facts";
import { MAX_ANSWER_BYTES, answerText } from "../../../packages/bim-mcp/src/linked-ifc/answer";
import { predefinedTypes } from "../../../packages/bim-ifc/src/schema-ifc4x3";
import { READ, join as joinPorts, material, segment, start } from "../../../packages/bim-ifc/__tests__/revit-mep-fixtures";

const REPO_ROOT = resolve(__dirname, "../../..");
const none = { x: 0, y: 0, z: 0, rotationDeg: 0 };

let folder: string;
let ifc: string;
let made = 0;

beforeAll(async () => {
  installFirstPartyAddOns();
  folder = await mkdtemp(join(tmpdir(), "ifc-linked-owners-"));
  ifc = await readFile(resolve(REPO_ROOT, "scripts/bim/services.ifc"), "utf8");
});
afterAll(() => rm(folder, { recursive: true, force: true }));

async function linked(text: string): Promise<LinkedSurfaceSource> {
  const base = join(folder, String(++made));
  await writeFile(`${base}.ifc`, text);
  await promisify(execFile)(process.execPath, ["--import", "tsx", "packages/bim-devserver/src/linked-convert.ts", `${base}.ifc`, `${base}.frag`], { cwd: REPO_ROOT });
  const bytes = await readFile(`${base}.frag`);
  const index = await fragmentReader({ open: async () => ({ body: new Response(Uint8Array.from(bytes)).body! }) })("active", bytes.length, none);
  return { modelId: "services", label: "services.ifc", elements: index.elements };
}

const byName = <T extends { readonly name?: string }>(rows: readonly T[]) => [...rows].sort((a, b) => (a.name ?? "").localeCompare(b.name ?? ""));

/** Reads a source as a script does, through the slice's own check of it. */
async function asked<T>(source: LinkedSurfaceSource, body: (ctx: ScriptContext) => T): Promise<T> {
  let value: T | undefined;
  const script = defineScript({ kind: "layout", reads: { linked: true }, parameters: {}, run: (ctx) => { value = body(ctx); ctx.report("read", true); } });
  const model: ModelState = { modelId: "owners", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  await runScript(script, { slice: modelSliceSchema.parse(sliceModel(model, script.manifest.reads, [], [], {}, { linkedSources: [source] })), values: {}, scriptHash: "linked-owners" });
  return value as T;
}

test("the reader tells an object's type, subtype and system, and the Showcase's copy (sheet G-964) is what it gives", async () => {
  const source = await linked(ifc);
  const tidy = source.elements.map(({ trianglesMm: _faces, straight: _axis, box, ...rest }) => ({ ...rest, box: box.map((v) => Math.round(v) + 0) }));
  expect(byName(tidy)).toEqual(byName(LINKED_SERVICES_SHOWCASE_SOURCE.elements));
  expect(byName(showcaseLinkedTradeRows(source))).toEqual(byName(showcaseLinkedTradeRows()));
  expect(Object.fromEntries(showcaseLinkedTradeRows(source).map((row) => [row.name, row.disciplines]))).toEqual({
    "Core wall": "Architecture", "Floor": "Architecture, Structure", "Column C1": "Structure", "Unnamed object": "Every discipline",
    "Pipe in a cold water system": "Plumbing", "Pipe in no system": "Fire protection, Mechanical, Plumbing", "Heating pipe": "Mechanical",
    "Fan EF-1": "Mechanical", "Light L1": "Electrical", "Sprinkler head": "Fire protection",
  });
}, 60_000);

test("a script reads whose work each object is and keeps one discipline's", async () => {
  const source = LINKED_SERVICES_SHOWCASE_SOURCE;
  const all = await asked(source, (ctx) => ctx.model.linkedElements());
  expect(all.map((el) => el.disciplines)).toEqual(source.elements.map((el) => linkedObjectDisciplines(el)));
  const names = (discipline: string) => asked(source, (ctx) => ctx.model.linkedElements({ discipline }).map((el) => el.name));
  // The object nobody can place is in every answer.
  expect(await names("plumbing")).toEqual(["Unnamed object", "Pipe in a cold water system", "Pipe in no system"]);
  expect(await names("electrical")).toEqual(["Unnamed object", "Light L1"]);
  expect(await names("civil")).toEqual(["Unnamed object"]);
  // The file says "fire protection" of the head, which may be either part of it. The loose pipe may be a sprinkler's.
  for (const part of ["fire_protection", "fire_alarm", "fire_sprinkler"]) expect([part, await names(part)]).toEqual([part, ["Unnamed object", "Pipe in no system", "Sprinkler head"]]);
  await expect(asked(source, (ctx) => ctx.model.linkedElements({ discipline: "plumbers" }))).rejects.toThrow(/plumbers.*plumbing/);
});

test("an index made before the reader told these facts still opens and answers from the class alone", async () => {
  const before: LinkedSurfaceSource = { ...LINKED_SERVICES_SHOWCASE_SOURCE, elements: LINKED_SERVICES_SHOWCASE_SOURCE.elements.map(({ typeClass: _type, predefinedType: _subtype, systems: _systems, revitSystems: _revit, ...el }) => el) };
  const read = Object.fromEntries((await asked(before, (ctx) => ctx.model.linkedElements())).map((el) => [el.name, [...el.disciplines].sort()]));
  expect(read).toMatchObject({
    "Fan EF-1": ["mechanical"], "Pipe in a cold water system": ["fire_protection", "mechanical", "plumbing"], "Unnamed object": ["all"],
    "Light L1": ["electrical", "fire_protection", "mechanical", "plumbing"], "Sprinkler head": ["electrical", "fire_protection", "mechanical", "plumbing"],
  });
});

/** The one trade of a run a person imported, and of the same run in the same file left linked. */
async function bothWays(text: string, name: string): Promise<{ imported: readonly string[]; linked: readonly string[] }> {
  const plan = importIfc(text, { model: hostModel(), ...READ });
  const elements = Object.fromEntries(plan.records.map((record) => [record.id, record])) as ModelState["elements"];
  const file = (await linked(text)).elements.find((el) => el.name === name);
  const run = plan.records.find((record) => record.kind === "run_segment" && record.provenance?.ifcGlobalId === file?.globalId);
  if (!file || !run) throw new Error(`"${name}" was not read both ways`);
  return { imported: [...shownDisciplinesOf(elements, run)].sort(), linked: [...linkedObjectDisciplines(file)].sort() };
}
const assign = (t: ReturnType<typeof start>, pipe: number, system: string) => {
  const id = t.add("IFCDISTRIBUTIONSYSTEM", `${t.guid()},$,${system}`);
  t.add("IFCRELASSIGNSTOGROUP", `${t.guid()},$,$,$,(#${pipe}),$,#${id}`);
};

test("the file's own system comes before Revit's property, imported or linked", async () => {
  const t = start();
  const pipe = segment(t, "IFCPIPESEGMENT", "Pipe A", [0, 0, 3000], [3000, 0, 3000], { r: 24.13 });
  material(t, "PVC", [pipe.id]);
  assign(t, pipe.id, "'Domestic Cold Water 1',$,$,$,.DOMESTICCOLDWATER.");
  t.pset("Mechanical", [pipe.id], { "System Classification": "Hydronic Supply", "System Name": "Hydronic Supply 1" });
  expect(await bothWays(t.text(), "Pipe A")).toEqual({ imported: ["plumbing"], linked: ["plumbing"] });
}, 60_000);

test("a run only its neighbours settle has one trade imported, and keeps both linked", async () => {
  const t = start();
  const a = segment(t, "IFCPIPESEGMENT", "Pipe A", [0, 0, 3000], [3000, 0, 3000], { r: 24.13 });
  const b = segment(t, "IFCPIPESEGMENT", "Pipe B", [3000, 0, 3000], [6000, 0, 3000], { r: 24.13 });
  joinPorts(t, a.ports[1]!, b.ports[0]!);
  material(t, "PVC", [a.id, b.id]);
  t.pset("Mechanical", [a.id], { "System Classification": "Sanitary", "System Name": "Sanitary 1" });
  const text = t.text();
  expect(await bothWays(text, "Pipe A")).toEqual({ imported: ["plumbing"], linked: ["plumbing"] });
  expect(await bothWays(text, "Pipe B")).toEqual({ imported: ["plumbing"], linked: ["fire_protection", "mechanical", "plumbing"] });
}, 120_000);

test("an object in several systems, or in one the file only names, says so to a script", async () => {
  const t = start();
  const pipes = Object.fromEntries(["Two systems", "Own name", "Unknown name", "Revit list", "Half known", "Named only", "Disagreeing", "Two names", "Wired"].map((name, i) => [name, segment(t, "IFCPIPESEGMENT", name, [0, i * 1000, 3000], [3000, i * 1000, 3000], { r: 24.13 }).id]));
  assign(t, pipes["Two systems"]!, "'CW-1',$,$,$,.DOMESTICCOLDWATER.");
  assign(t, pipes["Two systems"]!, "'H-1',$,$,$,.HEATING.");
  // An older file's plain system has only a name; one nobody knows leaves it to Revit's property.
  const older = (name: string, pipe: number) => t.add("IFCRELASSIGNSTOGROUP", `${t.guid()},$,$,$,(#${pipe}),$,#${t.add("IFCSYSTEM", `${t.guid()},$,'${name}',$,$`)}`);
  older("Domestic Cold Water 2", pipes["Own name"]!);
  t.pset("Mechanical", [pipes["Own name"]!], { "System Classification": "Hydronic Supply" });
  older("X-7", pipes["Unknown name"]!);
  t.pset("Mechanical", [pipes["Unknown name"]!], { "System Classification": "Hydronic Supply", "System Name": "X-7" });
  t.pset("Mechanical", [pipes["Revit list"]!], { "System Classification": "Hydronic Supply,Domestic Cold Water", "System Name": "H-1,CW-1" });
  t.pset("Mechanical", [pipes["Half known"]!], { "System Classification": "Sanitary,Special Gases", "System Name": "S-1,X-1" });
  t.pset("Mechanical", [pipes["Named only"]!], { "System Name": "S-1" });
  t.pset("Mechanical", [pipes["Disagreeing"]!], { "System Classification": "Sanitary" });
  t.pset("PSet_Revit_Mechanical", [pipes["Disagreeing"]!], { "System Classification": "Hydronic Supply" });
  // One kind, and two sets that name different systems.
  t.pset("Mechanical", [pipes["Two names"]!], { "System Classification": "Sanitary", "System Name": "S-1" });
  t.pset("PSet_Revit_Mechanical", [pipes["Two names"]!], { "System Classification": "Sanitary", "System Name": "S-2" });
  // The file's own system only wires it, though its IFC type is known: Revit's words are still read.
  assign(t, pipes["Wired"]!, "'C-1',$,$,$,.CONTROL.");
  t.pset("Mechanical", [pipes["Wired"]!], { "System Classification": "Fire Protection Wet" });
  const source = await linked(t.text());
  const read = Object.fromEntries((await asked(source, (ctx) => ctx.model.linkedElements())).map((el) => [el.name, { disciplines: [...el.disciplines].sort(), systems: el.systems }]));
  const both = ["mechanical", "plumbing"], any = ["fire_protection", ...both];
  expect(read).toEqual({
    "Two systems": { disciplines: both, systems: [{ name: "CW-1", predefinedType: "DOMESTICCOLDWATER" }, { name: "H-1", predefinedType: "HEATING" }] },
    "Own name": { disciplines: ["plumbing"], systems: [{ name: "Domestic Cold Water 2" }] },
    "Unknown name": { disciplines: ["mechanical"], systems: [{ name: "X-7", objectType: "Hydronic Supply" }] },
    "Revit list": { disciplines: both, systems: [{ objectType: "Hydronic Supply" }, { objectType: "Domestic Cold Water" }] },
    // Not known which: still every discipline a pipe may be, and no system to say otherwise.
    "Half known": { disciplines: any, systems: undefined },
    "Named only": { disciplines: any, systems: undefined },
    "Disagreeing": { disciplines: any, systems: undefined },
    "Two names": { disciplines: any, systems: undefined },
    "Wired": { disciplines: ["electrical", "fire_protection", "mechanical"], systems: [{ name: "Fire Protection Wet", objectType: "Fire Protection Wet" }] },
  });
}, 60_000);

test("a very long system name, or a very long list, still opens in a script and never settles whose a pipe is", async () => {
  const t = start(), long = "Domestic Cold Water ".repeat(30).trim(), kinds = Array.from({ length: 20 }, (_, i) => `Special ${i}`);
  const named = ["Long name", "Long word", "Long type", "Long list", "Seventeen systems", "Sixteen systems", "Long Revit name", "Long Revit list", "On its type"];
  const pipes = Object.fromEntries(named.map((name, i) => [name, segment(t, "IFCPIPESEGMENT", name, [0, i * 1000, 3000], [3000, i * 1000, 3000], { r: 24.13 }).id]));
  const id = (name: string): number => pipes[name] ?? 0;
  assign(t, id("Long name"), `'${long}',$,$,$,.DOMESTICCOLDWATER.`);
  assign(t, id("Long word"), `'CW-1',$,'${long}',$,.USERDEFINED.`);
  assign(t, id("Long type"), "'CW-1',$,$,$,.DOMESTICCOLDWATER.");
  for (let i = 0; i < 17; i++) assign(t, id("Seventeen systems"), `'CW-${i}',$,$,$,.DOMESTICCOLDWATER.`);
  for (let i = 0; i < 16; i++) assign(t, id("Sixteen systems"), `'CW-${i}',$,$,$,.DOMESTICCOLDWATER.`);
  t.pset("Mechanical", [id("Long list")], { "System Classification": ["Sanitary", ...kinds].join(",") });
  t.pset("Mechanical", [id("Long Revit name")], { "System Classification": "Sanitary", "System Name": long });
  t.pset("Mechanical", [id("Long Revit list")], { "System Classification": ["Sanitary", ...kinds, ...kinds.map((kind) => `${kind} again`)].join(",") });
  // Revit's words only on the type, in a set of the type's own.
  const word = t.add("IFCPROPERTYSINGLEVALUE", "'System Classification',$,IFCLABEL('Sanitary'),$"), set = t.add("IFCPROPERTYSET", `${t.guid()},$,'Type_Mechanical',$,(#${word})`);
  const type = t.add("IFCPIPESEGMENTTYPE", `${t.guid()},$,'Pipe Types',$,$,(#${set}),$,$,$,.NOTDEFINED.`);
  t.add("IFCRELDEFINESBYTYPE", `${t.guid()},$,$,$,(#${id("On its type")}),#${type}`);
  const source = await linked(t.text());
  const read = Object.fromEntries((await asked(source, (ctx) => ctx.model.linkedElements())).map((el) => [el.name, [...el.disciplines].sort()]));
  const any = ["fire_protection", "mechanical", "plumbing"];
  expect(read).toEqual({
    "Long name": any, "Long word": any, "Long type": ["plumbing"], "Long list": any, "Seventeen systems": any, "Sixteen systems": ["plumbing"],
    "Long Revit name": any, "Long Revit list": any, "On its type": ["plumbing"],
  });
}, 60_000);

test("a fire door keeps its explicit system as well as its architectural class", async () => {
  const source = await linked(ifc
    .replace("#31=IFCWALL(", "#31=IFCDOOR(")
    .replace("'Core wall',$,$,#18,#30,$,.STANDARD.", "'Fire door',$,$,#18,#30,$,3.,6.,.DOOR.,.NOTDEFINED.,$")
    .replace("(#98),$,#103", "(#98,#31),$,#103"));
  const doors = await asked(source, (ctx) => ctx.model.linkedElements({ discipline: "fire_protection" }));
  const door = doors.find((element) => element.name === "Fire door");
  expect(door?.disciplines).toEqual(expect.arrayContaining(["architecture", "fire_protection"]));
  expect(door?.systems).toEqual([{ name: "FP-1", predefinedType: "FIREPROTECTION" }]);
}, 60_000);

test("the classes the reader skips subtype checks for are the building's or the site's whatever their subtype", () => {
  const classes = [...new Set(listDisciplines().flatMap((row) => (row.importedClasses ?? []).map((rule) => rule.entity)))].filter((entity) => SETTLED.test(entity.toUpperCase()));
  expect(classes.length).toBeGreaterThan(12);
  const building = new Set(["architecture", "structure", "civil"]);
  expect(classes.filter((entity) => {
    const own = linkedObjectDisciplines({ ifcClass: entity });
    return own.some((id) => !building.has(id)) || [...predefinedTypes(entity)].some((predefinedType) => linkedObjectDisciplines({ ifcClass: entity, predefinedType }).join() !== own.join());
  })).toEqual([]);
});

test("facts that would push a file past the reader's limit are dropped, and the file is still read", () => {
  // Nearly every object in a system of its own name, as a badly exported file has it.
  const elements = Array.from({ length: 50_000 }, (_, i) => ({ globalId: String(i).padStart(22, "0"), ifcClass: "IFCPIPESEGMENT", box: [0, 0, 0, 1000, 1000, 1000], owner: i }));
  const owners = elements.map((_, i) => ({ systems: [{ name: `${"Domestic Cold Water ".repeat(9)}${i}` }] }));
  const bare = elements.map(({ owner: _owner, ...el }) => el);
  const text = answerText({ elements, owners, skipped: 0 });
  expect(Buffer.byteLength(text)).toBeLessThanOrEqual(MAX_ANSWER_BYTES);
  expect(JSON.parse(text)).toEqual({ elements: bare, skipped: 0 });
  const few = { elements: elements.slice(0, 5), owners: owners.slice(0, 5), skipped: 0 };
  expect(JSON.parse(answerText(few))).toEqual(few);
});
