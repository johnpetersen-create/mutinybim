/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
//
// Pipes and ducts of a linked IFC file against this model's wood framing, from the file's own bytes to the answer: the
// real conversion and the reader the hosted app uses, a file in feet and one in metres, the link moved and turned, and
// a new version of the file. Every name and size is made up.
import { createReadStream } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { cutBoxesOf, memberSolids } from "@permitzip/bim-pack-structural";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, KINDS_ADDON_OWNED_FEATURE, PARTS_PACK_VALUES_FEATURE, withUpgradePolicy, type Command, type LinkedSurfaceSource, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, linkedIndexesFromSources, LintEngine } from "@permitzip/bim-lint";
import { fragmentReader, hostedSurfaces } from "@permitzip/bim-mcp/linked-ifc";
import { building, routes, defineScript, modelSliceSchema, runScript, sliceModel, structural, units, type LinkedServiceContactsInfo, type LinkedServiceContactsOptions, type ScriptContext } from "@permitzip/bim-script";
import type { IfcReference } from "@permitzip/bim-script/model-files";
import wholeHouse from "../../bim-script/examples/residential-whole-house";
import { childProcessConverter } from "../src/linked-models";

installFirstPartyAddOns();
const FEATURES = ["graph:determinations", ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, KINDS_ADDON_OWNED_FEATURE, "kinds:addon_shapes", "parts:unit_codes", "parts:long_text_values"];
const { ft, in: inch } = units;
const apply = (model: ModelState, cmds: readonly Command[]): ModelState => withUpgradePolicy(() => true, () => cmds.reduce((cur, cmd) => {
  const res = executeCommand(cur, cmd);
  if (!res.ok) throw new Error(`Command ${cmd.type} failed: ${res.error.message}`);
  return { ...res.model, revision: (cur.revision + 1) as Revision };
}, model));
async function run(model: ModelState, body: (ctx: ScriptContext) => void, linkedSources: readonly LinkedSurfaceSource[] = []): Promise<ModelState> {
  const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true, linked: true }, run: body });
  const slice = modelSliceSchema.parse(sliceModel(model, script.manifest.reads, [], FEATURES, {}, { linkedSources }));
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:linked-services" }));
  return output.kind === "edits" ? apply(model, output.batches) : model;
}
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });

/** A pipe, a duct and a fitting, in feet, written in the unit asked for. */
interface Piece { readonly vertical?: boolean; readonly type: string; readonly name: string; readonly guid: string; readonly from: readonly [number, number, number]; readonly long: number; readonly round?: number; readonly rect?: readonly [number, number] }
function ifc(unit: "ft" | "m", pieces: readonly Piece[]): string {
  const k = unit === "ft" ? 1 : 0.3048, f = (v: number) => (v * k).toFixed(6);
  let next = 100;
  const lines: string[] = [], add = (body: string) => { lines.push(`#${next}=${body};`); return next++; };
  const ids = pieces.map((p) => {
    const profile = p.round ? add(`IFCCIRCLEPROFILEDEF(.AREA.,$,#42,${f(p.round / 2)})`) : add(`IFCRECTANGLEPROFILEDEF(.AREA.,$,#42,${f(p.rect![0])},${f(p.rect![1])})`);
    const o = add(`IFCCARTESIANPOINT((${p.from.map(f).join(",")}))`);
    // Swept along X, its width along Y.
    const axes = add(`IFCAXIS2PLACEMENT3D(#${o},${p.vertical ? "#11,#12" : "#12,#43"})`);
    const solid = add(`IFCEXTRUDEDAREASOLID(#${profile},#${axes},#11,${f(p.long)})`);
    const body = add(`IFCSHAPEREPRESENTATION(#15,'Body','SweptSolid',(#${solid}))`), shape = add(`IFCPRODUCTDEFINITIONSHAPE($,$,(#${body}))`), local = add("IFCLOCALPLACEMENT(#35,#13)");
    return add(`${p.type}('${p.guid}',#5,'${p.name}',$,$,#${local},#${shape},$,$)`);
  });
  add(`IFCRELCONTAINEDINSPATIALSTRUCTURE('8SvcLinkFixture000000L',#5,$,$,(${ids.map((c) => `#${c}`).join(",")}),#36)`);
  const length = unit === "m" ? "#24=IFCUNITASSIGNMENT((#20,#23));" : "#24=IFCUNITASSIGNMENT((#27,#23));";
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');
FILE_NAME('services.ifc','2026-12-26T00:00:00',('test'),('test'),'hand-written','none','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPERSON($,'Test',$,$,$,$,$,$);
#2=IFCORGANIZATION($,'Test',$,$,$);
#3=IFCPERSONANDORGANIZATION(#1,#2,$);
#4=IFCAPPLICATION(#2,'1','Synthetic','SYN');
#5=IFCOWNERHISTORY(#3,#4,$,.ADDED.,$,$,$,0);
#10=IFCCARTESIANPOINT((0.,0.,0.));
#11=IFCDIRECTION((0.,0.,1.));
#12=IFCDIRECTION((1.,0.,0.));
#43=IFCDIRECTION((0.,1.,0.));
#13=IFCAXIS2PLACEMENT3D(#10,#11,#12);
#14=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#13,$);
#15=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#14,$,.MODEL_VIEW.,$);
#20=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#25=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
#26=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),#20);
#27=IFCCONVERSIONBASEDUNIT(#25,.LENGTHUNIT.,'FOOT',#26);
#23=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);
${length}
#30=IFCPROJECT('0SvcLinkFixture000000L',#5,'Services fixture',$,$,$,$,(#14),#24);
#31=IFCLOCALPLACEMENT($,#13);
#32=IFCSITE('1SvcLinkFixture000000L',#5,'Site',$,$,#31,$,$,.ELEMENT.,$,$,$,$,$);
#33=IFCLOCALPLACEMENT(#31,#13);
#34=IFCBUILDING('2SvcLinkFixture000000L',#5,'Building',$,$,#33,$,$,.ELEMENT.,$,$,$);
#35=IFCLOCALPLACEMENT(#33,#13);
#36=IFCBUILDINGSTOREY('3SvcLinkFixture000000L',#5,'LEVEL 01',$,$,#35,$,$,.ELEMENT.,0.);
#37=IFCRELAGGREGATES('4SvcLinkFixture000000L',#5,$,$,#30,(#32));
#38=IFCRELAGGREGATES('5SvcLinkFixture000000L',#5,$,$,#32,(#34));
#39=IFCRELAGGREGATES('6SvcLinkFixture000000L',#5,$,$,#34,(#36));
#40=IFCCARTESIANPOINT((0.,0.));
#41=IFCDIRECTION((1.,0.));
#42=IFCAXIS2PLACEMENT2D(#40,#41);
${lines.join("\n")}
ENDSEC;
END-ISO-10303-21;
`;
}
const PIPE = "7SvcPipe0000000000000L", DUCT = "7SvcDuct0000000000000L", BEND = "7SvcBend0000000000000L", AWAY = "7SvcAway0000000000000L";
// The joists are 2x10 from 98 to 107.25 in up, across Y.
const mid = (98 + 9.25 / 2) / 12;
const pieces = (pipeZ = mid): readonly Piece[] => [
  { type: "IFCPIPESEGMENT", name: "Water pipe", guid: PIPE, from: [2, 6, pipeZ], long: 10, round: 1.125 / 12 },
  { type: "IFCDUCTSEGMENT", name: "Supply duct", guid: DUCT, from: [2, 3, mid], long: 10, rect: [1, 8 / 12] },
  { type: "IFCPIPEFITTING", name: "Bend", guid: BEND, from: [6, 9, mid], long: 2, round: 1.5 / 12 },
  { type: "IFCPIPESEGMENT", name: "Pipe below", guid: AWAY, from: [2, 6, 6], long: 10, round: 1.125 / 12 },
];

let dir: string, house: ModelState, floor = "";
const files = new Map<string, { file: string; bytes: number }>();
async function convert(id: string, text: string): Promise<void> {
  const ifcPath = path.join(dir, `${id}.ifc`), file = path.join(dir, `${id}.frag`);
  await writeFile(ifcPath, text);
  files.set(id, { file, bytes: (await childProcessConverter({ ifcPath, fragPath: file }).result).fragBytes });
}
const zero = { x: 0, y: 0, z: 0, rotationDeg: 0 };
async function link(version: string, adjustment = zero): Promise<readonly LinkedSurfaceSource[]> {
  const ref = { id: "services", label: "Services", currentVersionId: version, disciplines: ["mechanical"], contributor: null, adjustment, adjustedAt: null, versions: [{ id: version, fileId: version, number: 1, bytes: 1, fragBytes: files.get(version)!.bytes, originalFileName: "services.ifc", createdAt: "2026-12-26T00:00:00Z", suppliedBy: { name: "Test", organization: null } }] } as unknown as IfcReference;
  const read = hostedSurfaces(async () => [ref], fragmentReader({ open: async (id) => ({ body: Readable.toWeb(createReadStream(files.get(id)!.file)) }) }));
  const got = await read("house", async () => true);
  if (!got.sources.length) throw new Error(got.note ?? "no sources");
  return got.sources;
}
async function contacts(model: ModelState, sources: readonly LinkedSurfaceSource[], options: LinkedServiceContactsOptions = {}): Promise<LinkedServiceContactsInfo> {
  let out: LinkedServiceContactsInfo | undefined;
  await run(model, (ctx) => { out = structural.linkedServiceContacts(ctx, options); ctx.report("Read", out.contacts.length); }, sources);
  return out!;
}
const tally = (r: LinkedServiceContactsInfo) => Object.fromEntries(["Water pipe", "Supply duct", "Bend", "Pipe below"].map((n) => [n, [...new Set(r.contacts.filter((c) => c.name === n).map((c) => c.class))]]));

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "mutiny-services-"));
  await convert("feet", ifc("ft", pieces()));
  await convert("metres", ifc("m", pieces()));
  await convert("lower", ifc("ft", pieces(98.5 / 12)));
  house = apply(await run({ modelId: "house", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }, (ctx) => {
    const l1 = building.level(ctx, { name: "L1", elevation: ft(0) }), l2 = building.level(ctx, { name: "L2", elevation: ft(9) });
    const supports = [0, 12].map((y) => building.wall(ctx, { level: l1, from: at(0, y), to: at(16, y), thickness: inch(5.5), height: inch(98) }));
    const deck = building.floor(ctx, { level: l2, thickness: inch(0.75), points: [at(0, 0), at(16, 0), at(16, 12), at(0, 12)] });
    floor = structural.frameFloor(ctx, { floor: deck, spacing: inch(16), direction: 90, supports, joistSize: "2x10" });
  }), [{ type: "record_determination", determinationId: "det-irc", subject: { kind: "model" }, key: "code_of_record.structural.irc", title: "IRC", value: "IRC 2021", inputs: [{ key: "instrument", value: "IRC" }, { key: "edition", value: "2021" }, { key: "source_reference", value: "test record" }], reasoning: "t", decidedBy: "t", decidedAt: "2026-12-26T00:00:00Z", edition: "2021", confidence: "high" } as Command]);
}, 240_000);
afterAll(() => rm(dir, { recursive: true, force: true }));

it("reads a linked pipe and duct by their own shape, and a fitting by its box, in feet or in metres", async () => {
  const feet = await contacts(house, await link("feet"));
  // A 1-1/8 in pipe through the middle of a 2x10 is a hole the code allows. An 8 in duct is over it. A bend is only known by its box.
  expect(tally(feet)).toEqual({ "Water pipe": ["permitted"], "Supply duct": ["prohibited_cut"], Bend: ["insufficient"], "Pipe below": [] });
  expect(feet.links).toMatchObject([{ linkedModel: "services", label: "Services", services: 4, measured: 3 }]);
  expect(feet.contacts.find((c) => c.name === "Water pipe")).toMatchObject({ globalId: PIPE, ifcClass: "IFCPIPESEGMENT", linkedModel: "services", host: floor, clause: "R502.8.1" });
  expect(feet.contacts.find((c) => c.name === "Bend")).toMatchObject({ globalId: BEND, approximation: "its box, not its shape", missing: expect.stringContaining(BEND) });
  const metres = await contacts(house, await link("metres"));
  const plain = (r: LinkedServiceContactsInfo) => r.contacts.map((c) => [c.globalId, c.member, c.class]);
  expect(plain(metres)).toEqual(plain(feet));
}, 120_000);

it("tracks each placement of the same IFC independently, in either input order", async () => {
  const [source] = await link("feet");
  if (!source) throw new Error("Expected IFC services");
  const east = { ...source, label: "East wing", linkId: "east", revision: "e1" };
  const west = { ...source, label: "West wing", linkId: "west", revision: "w1" };
  const first = await contacts(house, [east, west]);
  expect(first.basis.links).toEqual({ east: "e1", west: "w1" });
  expect((await contacts(house, [west, east], { since: first.basis })).stale).toEqual([]);
  const next = { ...east, revision: "e2" };
  for (const order of [[next, west], [west, next]]) {
    const answer = await contacts(house, order, { since: first.basis });
    expect(answer.basis.links).toEqual({ east: "e2", west: "w1" });
    expect(answer.stale).toEqual(["East wing has a new version, or was moved or turned"]);
  }
});

it("follows the link when it is moved or turned, and says an earlier answer is stale", async () => {
  const first = await contacts(house, await link("feet"));
  expect(await contacts(house, await link("feet"), { since: first.basis })).toMatchObject({ stale: [] });
  // Three feet up, everything clears the joists but nothing has changed in the file.
  const up = await contacts(house, await link("feet", { ...zero, z: 0.9144 }), { since: first.basis });
  expect(up.contacts).toEqual([]);
  expect(up.stale).toEqual(["Services has a new version, or was moved or turned"]);
  // Turned a quarter: the pipe runs along the joists, in one bay or through one member's length, never across them all.
  const turned = await contacts(house, await link("feet", { x: 3.6576, y: 0, z: 0, rotationDeg: 90 }));
  const crossed = (r: LinkedServiceContactsInfo) => r.contacts.filter((c) => c.name === "Water pipe").length;
  expect(crossed(first)).toBeGreaterThan(5);
  expect(crossed(turned)).toBeLessThan(3);
  expect(turned.links[0]).toMatchObject({ services: 4, measured: 3 });
}, 120_000);

it("asks for shield plates on a linked pipe near a joist's edge, never on a duct, and says where the file's class can't tell", async () => {
  // The pipe's centre is half an inch above the joists' underside, so it notches them.
  const plated = (c: { readonly why: string }) => /steel shield plate/.test(c.why);
  const [source] = await link("lower");
  if (!source) throw new Error("Expected IFC services");
  const near = await contacts(house, [source]);
  expect(near.contacts.filter((c) => c.globalId === PIPE).length).toBeGreaterThan(1);
  expect(near.contacts.some((c) => c.globalId === DUCT)).toBe(true);
  expect(near.contacts.filter((c) => c.globalId === PIPE).every(plated)).toBe(true);
  expect(near.contacts.filter((c) => c.globalId === DUCT).some(plated)).toBe(false);
  const plain = { ...source, elements: source.elements.map((e) => (e.globalId === PIPE ? { ...e, ifcClass: "IFCFLOWSEGMENT" } : e)) };
  const unsaid = await contacts(house, [plain]);
  expect(unsaid.contacts.filter((c) => c.globalId === PIPE).some(plated)).toBe(false);
  expect(unsaid.notChecked.join()).toMatch(/1 of its runs that meet the framing are typed IfcFlowSegment/);
  expect(near.notChecked.join()).not.toMatch(/IfcFlowSegment/);
  const twin = plain.elements.find((e) => e.globalId === PIPE)!;
  const multiple = await contacts(house, [{ ...plain, elements: [...plain.elements, { ...twin }] }]);
  expect(multiple.notChecked.join()).toMatch(/2 of its runs that meet the framing are typed IfcFlowSegment/);
}, 120_000);

it("keeps each service's own id across a new version, and marks what changed", async () => {
  const first = await contacts(house, await link("feet"));
  const second = await contacts(house, await link("lower"), { since: first.basis });
  expect(second.stale).toHaveLength(1);
  // Half an inch above the joists' underside: too near the edge.
  expect(second.contacts.filter((c) => c.globalId === PIPE).every((c) => c.class === "prohibited_cut")).toBe(true);
  // Framing that moves makes it stale too.
  const wider = await run(house, (ctx) => { structural.frameFloor(ctx, { id: floor, floor: Object.values(house.elements).find((e) => e.kind === "slab")!.id, spacing: inch(12), direction: 90, supports: Object.values(house.elements).filter((e) => e.kind === "wall").map((e) => e.id), joistSize: "2x10" }); });
  expect((await contacts(wider, await link("feet"), { since: first.basis })).stale).toEqual([`the framing ${floor} has changed`]);
}, 120_000);

it("the live check names a linked duct once, and leaves the shared clash check nothing to repeat", async () => {
  const sources = await link("feet"), engine = new LintEngine();
  engine.build(house, linkedIndexesFromSources(sources));
  const all = engine.check({ config: { ...DEFAULT_LINT_CONFIG, include_linked: true } });
  const about = (guid: string) => all.filter((f) => f.linked?.some((l) => l.globalId === guid));
  expect(about(DUCT).map((f) => f.rule)).toEqual(["struct.framing_cut_limits"]);
  expect(about(DUCT)[0]?.message).toMatch(/^Supply duct \(linked\) /);
  expect(about(PIPE).filter((f) => f.severity === "error")).toEqual([]);
  engine.build(house, linkedIndexesFromSources(sources));
  expect(engine.check({ config: { ...DEFAULT_LINT_CONFIG, include_linked: false } }).filter((f) => f.linked?.length)).toEqual([]);
}, 60_000);

it("a pipe of ours through a linked one is a clash by their own shapes, not by the boxes round them", async () => {
  const sources = await link("feet", { x: 0, y: 0, z: 0, rotationDeg: 45 });
  const [from, to] = [sources[0]!.elements.find((e) => e.globalId === PIPE)!.straight!].flatMap((s) => [s.from, s.to]) as readonly (readonly number[])[] as [readonly number[], readonly number[]];
  const middle = [0, 1, 2].map((k) => (from[k]! + to[k]!) / 2);
  const crossing = async (off: number) => {
    const m = await run(house, (ctx) => {
      const level = Object.values(house.elements).find((e) => e.kind === "level")!.id, mm = units.mm, x = middle[0]! + off;
      routes.along(ctx, { level, domain: "pipe", size: routes.pipe(inch(1), "copper"), system: { id: "s-o", kind: "domestic_cold_water", name: "O" }, height: mm(1500), points: [{ x: mm(x), y: mm(middle[1]!), height: mm(1500) }, { x: mm(x), y: mm(middle[1]!), height: mm(2700) }] });
    });
    const engine = new LintEngine();
    engine.build(m, linkedIndexesFromSources(sources));
    return engine.check({ config: { ...DEFAULT_LINT_CONFIG, include_linked: true } }).filter((f) => f.rule === "clash-hard" && f.linked?.some((l) => l.globalId === PIPE)).length;
  };
  expect(await crossing(0)).toBe(1);
  // Two feet to the side is well inside the box round a pipe that lies at 45 degrees.
  expect(await crossing(610)).toBe(0);
}, 60_000);

it("the whole house example reads the services of a linked file against all of its framing", async () => {
  // The link is moved to the example's own place, its pipes level with the middle of the joists there.
  const linkedSources = await link("feet", { x: 2900 * 0.3048, y: -420 * 0.3048, z: 11.9 * 0.0254, rotationDeg: 0 });
  const empty: ModelState = { modelId: "whole", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const slice = modelSliceSchema.parse(sliceModel(empty, wholeHouse.manifest.reads, [], FEATURES, {}, { linkedSources }));
  const output = await withUpgradePolicy(() => true, () => runScript(wholeHouse, { slice, values: {}, scriptHash: "sha256:whole-house-linked" }));
  if (output.kind !== "edits") throw new Error(JSON.stringify(output).slice(0, 400));
  const said = output.report?.find((r) => r.label === "6d. Services in linked files")?.value as readonly string[];
  // The pipe is inside the maker's stated hole rule, the duct is taller than it allows, and the bend is only known by its box.
  expect([...new Set(said.map((t) => t.split(".")[0]))].sort()).toEqual(["insufficient: Bend", "permitted: Water pipe", "prohibited_cut: Supply duct"]);
}, 120_000);

it("invalidates a linked result when a native hole changes its spacing", async () => {
  const linked = await link("feet"), first = await contacts(house, linked);
  const withPipe = async (offset: number) => run(house, (ctx) => {
    const level = Object.values(house.elements).find((e) => e.kind === "level")!.id;
    routes.along(ctx, {
      level, domain: "pipe", size: routes.pipe(inch(1), "copper"),
      system: { id: "s-parallel", kind: "domestic_cold_water", name: "Parallel" },
      height: inch(mid * 12), points: [24, 144].map((x) => ({ x: inch(x), y: inch(72 + offset) })),
    });
  });
  const near = await contacts(await withPipe(2), linked, { since: first.basis });
  expect(tally(first)["Water pipe"]).toEqual(["permitted"]);
  expect(tally(near)["Water pipe"]).toContain("prohibited_cut");
  expect(near.stale).toEqual([expect.stringContaining("nearby cuts")]);
  expect((await contacts(await withPipe(240), linked, { since: first.basis })).stale).toEqual([]);
}, 120_000);

it("checks the fitted pipe against the joists even when its mesh stops short", async () => {
  const read = (gap: number, half: number, clearance?: number) => {
    // The joists start 98 in above the floor. Only the mesh orientation changes the box.
    const y = 6 * 304.8, z = 98 * 25.4 - 150 - gap;
    return contacts(house, [{ modelId: "services", label: "Services", elements: [{
      globalId: PIPE, ifcClass: "IFCPIPESEGMENT", kind: "other", name: "Water pipe",
      box: [600, y - half, z - half, 3600, y + half, z + half],
      straight: { shape: "round", from: [600, y, z], to: [3600, y, z], widthMm: 300, heightMm: 300 },
    }] }], { hosts: [floor], ...(clearance === undefined ? {} : { clearance: units.mm(clearance) }) });
  };
  // A half-facet turn of an octagon puts the top of its box 11.42 mm below the fitted pipe's crown.
  const rotated = 150 * Math.cos(Math.PI / 8);
  const cut = await read(-5, 150), turned = await read(-5, rotated);
  expect(tally(cut)["Water pipe"]).toEqual(["prohibited_cut"]);
  expect(turned.contacts).toEqual(cut.contacts);
  expect(turned.links[0]).toMatchObject({ measured: 1, near: 1 });
  expect(tally(await read(39, rotated, 40))["Water pipe"]).toEqual(["clearance"]);
  expect((await read(41, rotated, 40)).contacts).toEqual([]);
});

it("measures a turned upright IFC duct and checks the required gap when only a box is available", async () => {
  const joist = cutBoxesOf(house.elements, house.elements[floor]!).boxes.find((b) => Math.abs(b.l.y) > 0.99 && b.corner.x > 1000 && b.corner.x < 3000);
  if (!joist) throw new Error("Expected an interior joist along Y");
  const right = Math.max(...memberSolids(joist, []).flatMap((s) => s.points.map((p) => p.x)));
  await convert("upright", ifc("ft", [{ type: "IFCDUCTSEGMENT", name: "Vertical", guid: DUCT, from: [0, 0, 7], long: 3, rect: [4 / 12, 2 / 12], vertical: true }]));
  const placed = async (angle: number, gap: number, boxOnly = false) => {
    const half = (angle ? 3 * Math.SQRT1_2 : 2) * 25.4;
    const sources = await link("upright", { x: (right + gap + half) / 1000, y: 1.8288, z: 0, rotationDeg: angle });
    const element = sources[0]?.elements.find((e) => e.globalId === DUCT);
    expect(element?.straight?.shape).toBe("rect");
    expect(element!.box[0] - right).toBeCloseTo(gap, 1);
    const known = boxOnly ? sources.map((s) => ({ ...s, elements: s.elements.map(({ straight: _straight, ...e }) => e) })) : sources;
    return contacts(house, known, { clearance: units.mm(25) });
  };
  const rotated = await placed(45, 5);
  expect(rotated.links[0]).toMatchObject({ measured: 1, near: 1 });
  expect(rotated.contacts).toContainEqual(expect.objectContaining({ member: joist.key, class: "clearance" }));
  const turned = await placed(45, 5, true);
  expect(turned.links[0]).toMatchObject({ measured: 0, near: 1 });
  expect(turned.contacts).toContainEqual(expect.objectContaining({ member: joist.key, class: "insufficient" }));
  expect(turned.notChecked.length).toBeGreaterThan(0);
  const aligned = await placed(0, 5);
  expect(aligned.links[0]).toMatchObject({ measured: 1, near: 1 });
  expect(aligned.contacts).toContainEqual(expect.objectContaining({ member: joist.key, class: "clearance" }));
  const far = await placed(45, 10_000, true);
  expect(far.contacts).toEqual([]);
  expect(far.links[0]).toMatchObject({ measured: 0, near: 0 });
}, 120_000);

it("keeps the clearance to a linked pipe however short a detour is allowed", async () => {
  const main = (await link("feet")).map((s) => ({ ...s, elements: s.elements.filter((e) => e.globalId === AWAY) }));
  const level = Object.values(house.elements).find((e) => e.kind === "level")!.id, od = 1.125;
  /** A free 60 in run across the linked pipe, its own pipe `gap` in clear above it, asked to keep 10 in. */
  const ask = async (gap: number, reach: number, sources = main) => {
    const height = inch(72 + od + gap);
    const m = await run(house, (ctx) => { routes.along(ctx, { level, domain: "pipe", size: routes.pipe(inch(1), "copper"), system: { id: "s-free", kind: "domestic_cold_water", name: "Free" }, height, points: [{ x: inch(72), y: inch(42) }, { x: inch(72), y: inch(102) }] }); });
    const id = Object.values(m.elements).find((e) => e.kind === "run_segment" && !house.elements[e.id])!.id;
    let out: { readonly route: string; readonly network: string; readonly basis: string } | undefined;
    await run(m, (ctx) => {
      const spec = { clearance: inch(10), reach: inch(reach) };
      const network = structural.suggestNetworkRoutes(ctx, { ...spec, of: [id], maxTries: 5 });
      out = { route: structural.suggestServiceRoutes(ctx, { ...spec, run: id }).status, network: network.status, basis: network.basis };
      ctx.report("Read", 1);
    }, sources);
    return out!;
  };
  for (const reach of [48, 1]) {
    const near = await ask(8, reach);
    expect([reach, near.route === "not_needed", near.network === "not_needed"]).toEqual([reach, false, false]);
    expect(await ask(12, reach)).toMatchObject({ route: "not_needed", network: "not_needed" });
  }
  // The answer rests on it too, so it is stale once the link moves.
  const lower = main.map((s) => ({ ...s, elements: s.elements.map((e) => ({ ...e, box: e.box.map((v, k) => (k % 3 === 2 ? v - 10 : v)) as unknown as typeof e.box, straight: undefined })) }));
  expect((await ask(8, 1, lower)).basis).not.toBe((await ask(8, 1)).basis);
}, 120_000);
