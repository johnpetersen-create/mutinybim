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
import { DEFAULT_SETTINGS, asRevision, linkedObjectDisciplines, type LinkedSurfaceSource, type ModelState } from "@permitzip/bim-kernel";
import { fragmentReader } from "@permitzip/bim-mcp/linked-ifc";
import { defineScript, modelSliceSchema, runScript, sliceModel, type ScriptContext } from "@permitzip/bim-script";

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

const facts = (source: LinkedSurfaceSource) => Object.fromEntries(source.elements.map((el) => [el.name, { typeClass: el.typeClass, predefinedType: el.predefinedType, systems: el.systems }]));
const byName = <T extends { readonly name?: string }>(rows: readonly T[]) => [...rows].sort((a, b) => (a.name ?? "").localeCompare(b.name ?? ""));

/** Reads a source as a script does, through the slice's own check of it. */
async function asked<T>(source: LinkedSurfaceSource, body: (ctx: ScriptContext) => T): Promise<T> {
  let value: T | undefined;
  const script = defineScript({ kind: "layout", reads: { linked: true }, parameters: {}, run: (ctx) => { value = body(ctx); ctx.report("read", true); } });
  const model: ModelState = { modelId: "owners", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  await runScript(script, { slice: modelSliceSchema.parse(sliceModel(model, script.manifest.reads, [], [], {}, { linkedSources: [source] })), values: {}, scriptHash: "linked-owners" });
  return value as T;
}

test("the reader tells an object's type, subtype and system, and the Showcase's copy (sheet G-949) is what it gives", async () => {
  const source = await linked(ifc);
  const tidy = source.elements.map(({ trianglesMm: _faces, straight: _axis, box, ...rest }) => ({ ...rest, box: box.map((v) => Math.round(v) + 0) }));
  expect(byName(tidy)).toEqual(byName(LINKED_SERVICES_SHOWCASE_SOURCE.elements));
  expect(byName(showcaseLinkedTradeRows(source))).toEqual(byName(showcaseLinkedTradeRows()));
  expect(Object.fromEntries(showcaseLinkedTradeRows(source).map((row) => [row.name, row.disciplines]))).toEqual({
    "Core wall": "Architecture", "Floor": "Architecture, Structure", "Column C1": "Structure", "Unnamed object": "Every discipline",
    "Pipe in a cold water system": "Plumbing", "Pipe in no system": "Mechanical, Plumbing", "Heating pipe": "Mechanical, Plumbing",
    "Fan EF-1": "Mechanical", "Light L1": "Electrical", "Sprinkler head": "Fire protection",
  });
}, 60_000);

test("a script reads whose work each object is and keeps one discipline's", async () => {
  const source = LINKED_SERVICES_SHOWCASE_SOURCE;
  const all = await asked(source, (ctx) => ctx.model.linkedElements());
  expect(all.map((el) => el.disciplines)).toEqual(source.elements.map((el) => linkedObjectDisciplines(el)));
  const names = (discipline: string) => asked(source, (ctx) => ctx.model.linkedElements({ discipline }).map((el) => el.name));
  // The object nobody can place is in every answer.
  expect(await names("plumbing")).toEqual(["Unnamed object", "Pipe in a cold water system", "Pipe in no system", "Heating pipe"]);
  expect(await names("electrical")).toEqual(["Unnamed object", "Light L1"]);
  expect(await names("civil")).toEqual(["Unnamed object"]);
  await expect(asked(source, (ctx) => ctx.model.linkedElements({ discipline: "plumbers" }))).rejects.toThrow(/plumbers.*plumbing/);
});

test("an index made before the reader told these facts still opens and answers from the class alone", async () => {
  const before: LinkedSurfaceSource = { ...LINKED_SERVICES_SHOWCASE_SOURCE, elements: LINKED_SERVICES_SHOWCASE_SOURCE.elements.map(({ typeClass: _type, predefinedType: _subtype, systems: _systems, ...el }) => el) };
  const read = Object.fromEntries((await asked(before, (ctx) => ctx.model.linkedElements())).map((el) => [el.name, [...el.disciplines].sort()]));
  expect(read).toMatchObject({
    "Fan EF-1": ["mechanical"], "Pipe in a cold water system": ["mechanical", "plumbing"], "Unnamed object": ["all"],
    "Light L1": ["electrical", "fire_protection", "mechanical", "plumbing"], "Sprinkler head": ["electrical", "fire_protection", "mechanical", "plumbing"],
  });
});

test("a list of systems keeps every discipline it names, and a type that says nothing leaves the object's class", async () => {
  // The heating pipe joins the cold water system too, through a second one for heating; its type says no kind.
  const last = Math.max(...[...ifc.matchAll(/^#(\d+)=/gm)].map((m) => Number(m[1])));
  const id = (name: string) => ifc.match(new RegExp(`^(#\\d+)=.*'${name}'`, "m"))![1];
  const history = ifc.match(/^(#\d+)=IFCOWNERHISTORY/m)![1];
  const more = `#${last + 1}=IFCDISTRIBUTIONSYSTEM('0OwnersMore00000000090',${history},'H-1',$,$,$,.HEATING.);\n#${last + 2}=IFCRELASSIGNSTOGROUP('0OwnersMore00000000091',${history},$,$,(${id("Pipe in a cold water system")}),$,#${last + 1});\n`
    + `#${last + 3}=IFCDISTRIBUTIONSYSTEM('0OwnersMore00000000092',${history},'X',$,'Special gases',$,.USERDEFINED.);\n#${last + 4}=IFCRELASSIGNSTOGROUP('0OwnersMore00000000093',${history},$,$,(${id("Pipe in no system")}),$,#${last + 3});\n`;
  const source = await linked(ifc.replace(/ENDSEC;\s*END-ISO/, `${more}ENDSEC;\nEND-ISO`));
  expect(facts(source)["Pipe in a cold water system"]!.systems).toEqual(["DOMESTICCOLDWATER", "HEATING"]);
  // A system of the author's own naming is kept as they wrote it, and settles nothing.
  expect(facts(source)["Pipe in no system"]!.systems).toEqual(["Special gases"]);
  const of = (name: string) => [...linkedObjectDisciplines(source.elements.find((el) => el.name === name)!)].sort();
  expect(of("Pipe in a cold water system")).toEqual(["mechanical", "plumbing"]);
  expect(of("Pipe in no system")).toEqual(["mechanical", "plumbing"]);
}, 60_000);
