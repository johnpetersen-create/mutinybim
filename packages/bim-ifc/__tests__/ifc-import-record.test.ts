/**
 * @jest-environment node
 *
 * The record an IFC import leaves (`ifc_import`): what it says, that the same import run beside only that gives the
 * same objects, that it keeps what a person chose for the pipes, that a damaged one reads as none, that no export writes or counts it, when it may be deleted, and that
 * it stays under its size. Every file here is made up.
 */
import { createHash } from "node:crypto";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  DEFAULT_SETTINGS, IFC_IMPORT_KIND, IFC_IMPORT_MAX_BYTES, asElementId, canonicalJson, executeCommand, hostedOpenings, ifcImportOf, ifcImportRecord, ifcImportSummaries, ifcImportsOf, importFingerprint, isOrganized, landImport, landImportChunk,
  partitionOf, planIfcImport, withUpgradePolicy, type BimElement, type Command, type IfcImportRecordInput, type ModelState,
} from "@permitzip/bim-kernel";
import { exportIfc, exportIfc4Architecture, exportIfcOntoBase, readIfcFile, readIfcSource, type BasePlacement } from "../src";
import { bytesOfText } from "../src/step-patch";
import { LINK, scene } from "./base-fixtures";
import { IfcText, hostModel } from "./i9-fixtures";
import { material, segment, start } from "./revit-mep-fixtures";

beforeAll(() => installFirstPartyAddOns());

const sha384 = (text: string) => `sha384:${createHash("sha384").update(text).digest("hex")}`;
const all = <T>(work: () => T): T => withUpgradePolicy(() => true, work);

function run(m: ModelState, ...commands: Command[]): ModelState {
  return commands.reduce((model, command) => {
    const r = all(() => executeCommand(model, command));
    if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
    return r.model;
  }, m);
}
const refused = (m: ModelState, command: Command): string => {
  const r = all(() => executeCommand(m, command));
  if (r.ok) throw new Error("it went through");
  return r.error.message;
};

/** A material whose colour the file states. */
function colour(t: IfcText, name: string, rgb: string): number {
  const m = t.add("IFCMATERIAL", `'${name}',$,$`);
  const shade = t.add("IFCSURFACESTYLESHADING", `#${t.add("IFCCOLOURRGB", `$,${rgb}`)},$`);
  const item = t.add("IFCSTYLEDITEM", `$,(#${t.add("IFCSURFACESTYLE", `'${name}',.BOTH.,(#${shade})`)}),$`);
  t.add("IFCMATERIALDEFINITIONREPRESENTATION", `$,$,(#${t.add("IFCSTYLEDREPRESENTATION", `#${t.context},'Style','Material',(#${item})`)}),#${m}`);
  return m;
}

/** Wall A in two coloured layers, wall B in one plain coloured material. */
const coloured = (brick = "0.7,0.2,0.1", concrete = "0.6,0.6,0.6") => scene("mm", (t, _k, ids) => {
  const layers = [[colour(t, "Brick", brick), 90], [colour(t, "Block", "0.5,0.5,0.4"), 110]].map(([m, mm]) => `#${t.add("IFCMATERIALLAYER", `#${m},${mm},.F.,$,$,$,$`)}`);
  const set = t.add("IFCMATERIALLAYERSET", `(${layers.join(",")}),'Brick wall',$`);
  t.add("IFCRELASSOCIATESMATERIAL", `${t.guid()},$,$,$,(#${ids.a}),#${t.add("IFCMATERIALLAYERSETUSAGE", `#${set},.AXIS2.,.POSITIVE.,-100.,$`)}`);
  t.add("IFCRELASSOCIATESMATERIAL", `${t.guid()},$,$,$,(#${ids.b}),#${colour(t, "Concrete", concrete)}`);
});

/** Only what a person chose, of an import's input. */
const choicesIn = ({ reviewedPipeSlopeGroups, reviewedPipeSizeGroups, chosenPipeMaterialGroups }: Partial<IfcImportRecordInput>) => ({
  ...(reviewedPipeSlopeGroups ? { reviewedPipeSlopeGroups } : {}), ...(reviewedPipeSizeGroups ? { reviewedPipeSizeGroups } : {}), ...(chosenPipeMaterialGroups ? { chosenPipeMaterialGroups } : {}),
});

function importInto(host: ModelState, text: string, key = "v1", placement?: BasePlacement, more: Partial<IfcImportRecordInput> = {}) {
  const source = readIfcFile(text, sha384(text), { sourceId: `ver-${key}`, label: "Sample shell", disciplines: ["architecture"], ...(placement ? { placement } : {}) });
  return all(() => {
    const plan = planIfcImport(source, { model: host, referenceId: "ref", sourceKey: key, ...choicesIn(more) });
    const landed = landImport(host, plan.records).model;
    const record = ifcImportRecord({ main: host, landed, source, referenceId: "ref", sourceKey: key, planned: plan.records, ...more });
    if (!record) throw new Error("no record");
    const r = landImportChunk(landed, [record]);
    if (!r.ok) throw new Error(r.error.message);
    const stored = r.model.elements[record.id];
    const read = ifcImportOf(stored);
    if (!stored || !read) throw new Error("the record doesn't read back");
    return { source, plan, landed, model: r.model, stored, read };
  });
}

const objects = (m: ModelState, key: string) => Object.fromEntries(Object.values(m.elements).filter((el) => el.id.startsWith(`imp.${key}.`) && String(el.kind) !== IFC_IMPORT_KIND).map((el) => [el.id, canonicalJson({ ...el, version: 0, authoredRev: {} })]));

describe("what the record says", () => {
  it("names the file, its schema, the link's place and the level of each storey, and leaves out what is a default", () => {
    const text = scene();
    const { read, stored, model } = importInto(hostModel(), text, "v1", LINK);
    expect(read).toMatchObject({ kind: "ifc_import", label: "Sample shell", provenance: { ifcReferenceId: "ref", source: "ver-v1" }, file: { digest: sha384(text), schema: "IFC4", placement: LINK } });
    expect(partitionOf(stored)).toEqual({ level: "*", zone: "*", discipline: "architecture" });
    expect(isOrganized(stored)).toBe(false);
    expect(Object.values(read.storeys ?? {}).map((id) => (model.elements[id] as { name?: string }).name).sort()).toEqual(["Level 1", "Level 2"]);
    expect(Object.values(read.storeys ?? {})).toContain("L1");
    expect(read.met).toEqual([expect.objectContaining({ id: "L1", kind: "level", name: "Level 1" })]);
    for (const key of ["phase", "firstPhase", "group", "organization", "grids", "north", "packs", "toleranceMm", "minStraightMm", "tapEndClearanceMm", "minTapSpacingMm", "meshFiles", "slopeGroups", "sizeGroups", "materialGroups", "blocked", "notLanded", "leftOut"]) expect(Object.keys(read)).not.toContain(key);
  });

  it("fingerprints what the import made without a mark, and nothing that has one or whose id is its content", () => {
    const { read, landed, model } = importInto(hostModel(), coloured());
    const made = Object.keys(read.made ?? {});
    const kinds = new Set(made.map((id) => String(landed.elements[id]?.kind)));
    expect(kinds).toContain("level");
    expect(kinds).toContain("service_catalog");
    expect(kinds).not.toContain("ifc_set");
    for (const el of Object.values(landed.elements)) {
      const marked = "provenance" in el && el.provenance?.ifcSetsOf !== undefined;
      if (marked) expect(made).not.toContain(el.id);
    }
    for (const id of made) expect(importFingerprint(model.elements[id] as BimElement, model.elements)).toBe(read.made?.[id]);
    const brick = made.map((id) => model.elements[id]).find((el) => JSON.stringify(el).includes('"Brick"'));
    expect(importFingerprint({ ...brick, entry: { ...(brick as unknown as { entry: object }).entry, color: "#000000" } } as BimElement, model.elements)).not.toBe(read.made?.[brick?.id ?? ""]);
  });

  it("a fingerprint changes with a hole the wall hosts, and not with the partition", () => {
    const { model } = importInto(hostModel(), scene());
    const cut = Object.values(model.elements).flatMap((el) => { const [hole] = el.kind === "wall" ? hostedOpenings(model.elements, el.id) : []; return hole ? [{ wall: el, hole }] : []; })[0];
    if (!cut) throw new Error("no wall with a hole");
    const { wall, hole } = cut;
    const was = importFingerprint(wall, model.elements);
    expect(importFingerprint({ ...wall, partition: { level: "elsewhere", zone: "*", discipline: "architecture" } }, model.elements)).toBe(was);
    const { [hole.id]: _gone, ...rest } = model.elements;
    expect(importFingerprint(wall, rest)).not.toBe(was);
  });

  it("keeps the active phase and group, the phases, grids and true north the model had, its tolerance and what didn't land", () => {
    const host = run(hostModel(), { type: "create_phase", phaseId: "later", name: "Later" } as Command, { type: "set_active_phase", phaseId: "later" } as Command,
      { type: "create_group", groupId: "grp-east", name: "East" } as Command, { type: "set_active_group", groupId: "grp-east" } as Command);
    const grid = { id: "grid-a", kind: "grid", version: 0, authoredRev: {}, label: "A", start: { x: 0, y: 0 }, end: { x: 0, y: 9000 } } as unknown as BimElement;
    const site = { id: "site", kind: "site", version: 0, authoredRev: {}, basePoint: { x: 1, y: 2 }, basePointShared: { eastingM: 3, northingM: 4, elevationM: 5 }, trueNorthDeg: 12, surveyPoint: { x: 0, y: 0 } } as unknown as BimElement;
    const main: ModelState = { ...host, elements: { ...host.elements, [grid.id]: grid, [site.id]: site }, settings: { ...host.settings, connectorToleranceMm: DEFAULT_SETTINGS.connectorToleranceMm + 5, packs: [{ id: "test.pack", version: "1.2.3" }] } };
    const { read, plan } = importInto(main, scene(), "v1", undefined, { meshFiles: true, reviewedPipeSlopeGroups: ["g1"], blockedPartDisciplines: ["fire"], planned: [] });
    expect(read).toMatchObject({ phase: "later", group: "grp-east", toleranceMm: DEFAULT_SETTINGS.connectorToleranceMm + 5, meshFiles: true, slopeGroups: ["g1"], blocked: ["fire"], packs: [{ id: "test.pack", version: "1.2.3" }], north: { trueNorthDeg: 12, basePoint: { x: 1, y: 2 } } });
    expect(Object.keys(read.grids ?? {})).toEqual(["grid-a"]);
    expect(Object.keys(read.organization ?? {})).toEqual(expect.arrayContaining(["later", "grp-east"]));
    const landed = all(() => landImport(main, plan.records)).model;
    const wall = plan.records.find((r) => r.kind === "wall");
    const { [wall?.id ?? ""]: _gone, ...rest } = landed.elements;
    const source = readIfcFile(scene(), sha384(scene()), { sourceId: "ver-v1", label: "x", disciplines: [] });
    const missing = ifcImportRecord({ main, landed: { ...landed, elements: rest }, source, referenceId: "ref", sourceKey: "v1", planned: plan.records });
    expect(ifcImportOf(missing ?? undefined)?.notLanded).toEqual([wall?.id]);
  });

  it("the same import beside only what the record holds gives the same objects, also where names were taken", () => {
    // The first import leaves materials and a layer set of the same names; one is recoloured, so the second needs new names for some.
    const first = importInto(hostModel(), coloured(), "first").model;
    const { read, plan, landed, source } = importInto(run(first, { type: "update_level", levelId: "L1", name: "Ground floor" } as Command), coloured("0.1,0.2,0.7", "0.2,0.2,0.2"), "second");
    const used = new Set(plan.records.filter((r) => r.kind === "service_catalog").map((r) => r.id));
    expect([...used].some((id) => /_2$/.test(id))).toBe(true);
    const beside: ModelState = { ...hostModel(), elements: Object.fromEntries((read.met ?? []).map((el) => [el.id, { ...el, version: 0, authoredRev: {} } as unknown as BimElement])) };
    const again = all(() => landImport(beside, planIfcImport(source, { model: beside, referenceId: "ref", sourceKey: "second" }).records)).model;
    expect(objects(again, "second")).toEqual(objects(landed, "second"));
    // Not so beside the levels alone.
    const levels: ModelState = { ...beside, elements: Object.fromEntries(Object.entries(beside.elements).filter(([, el]) => el.kind === "level")) };
    const bare = all(() => landImport(levels, planIfcImport(source, { model: levels, referenceId: "ref", sourceKey: "second" }).records)).model;
    expect(objects(bare, "second")).not.toEqual(objects(landed, "second"));
  });

  it("two imports alike add one and the same record, and two that differ add two", () => {
    const a = importInto(hostModel(), scene());
    expect(importInto(hostModel(), scene()).stored.id).toBe(a.stored.id);
    const other = importInto(hostModel(), scene(), "v1", LINK);
    expect(other.stored.id).not.toBe(a.stored.id);
    expect(other.stored.id).toMatch(/^imp\.v1\.import\.[0-9a-f]{16}$/);
  });

  it("is left out when the reader didn't say which file it read, or said it wrongly", () => {
    const source = readIfcSource(scene(), { sourceId: "ver-v1", label: "x", disciplines: [] });
    const input = { main: hostModel(), landed: hostModel(), referenceId: "ref", sourceKey: "v1", planned: [] };
    expect(ifcImportRecord({ ...input, source })).toBeNull();
    expect(ifcImportRecord({ ...input, source: { ...source, file: { digest: "sha256:abc", schema: "IFC4" } } })).toBeNull();
  });

  it("a header without a schema, or one that can't be read, never fails the read", () => {
    const read = (text: string) => readIfcFile(text, sha384(text), { sourceId: "s", label: "x", disciplines: [] }).file?.schema;
    expect(read(scene().replace(/FILE_SCHEMA[^;]*;/, ""))).toBe("");
    expect(read(scene().replace("ISO-10303-21;", "ISO-10303-21;/* DATA; */"))).toBe("");
  });
});

describe("the level each storey went on", () => {
  /** Storeys with a wall and an air terminal each; the terminal's record names its level by id, so it says where the storey went. */
  const storeys = (...of: Array<readonly [string, number]>) => {
    const t = IfcText.start();
    of.forEach(([name, z], i) => {
      t.storey(name, z);
      t.wall(name, `W${i}`, [0, 0], 5000, 200, 2500);
      t.product(name, "IFCAIRTERMINAL", `T${i}`, [1000, 1000, 2000], t.body([t.extrude(t.rect(300, 300), 100)]), ".DIFFUSER.");
    });
    return t.text();
  };
  const level = (id: string, name: string, elevationMm: number) => ({ id, name, elevationMm });
  const truth = ({ source, model }: ReturnType<typeof importInto>, key: string) => Object.fromEntries(source.products.flatMap((p) => {
    const el = Object.values(model.elements).find((e) => e.id.startsWith(`imp.${key}.`) && "provenance" in e && e.provenance?.ifcGlobalId === p.sourceId);
    return el && "levelId" in el && p.storeyId ? [[p.storeyId, el.levelId]] : [];
  }));

  it("two levels share a name, and the storey is at the upper one: the one it went on", () => {
    const host = hostModel([level("L1", "Level 1", 0), level("L1b", "Level 1", 10_000)]);
    const got = importInto(host, storeys(["Fifth", 10_000]));
    expect(Object.values(got.read.storeys ?? {})).toEqual(["L1b"]);
    expect(got.read.storeys).toEqual(truth(got, "v1"));
  });

  it("two levels with one name between two imports, as a model saved earlier can have", () => {
    const text = storeys(["Level 1", 0], ["Level 2", 3500]);
    const first = importInto(hostModel(), text, "one").model;
    const upper = Object.values(first.elements).find((e) => e.kind === "level" && e.id.startsWith("imp."))?.id ?? "";
    // A rename to a name another level has is refused now. Models saved before that can hold two alike.
    const level = first.elements[upper];
    if (level?.kind !== "level") throw new Error("no second level");
    const got = importInto({ ...first, elements: { ...first.elements, [upper]: { ...level, name: "Level 1" } } }, text, "two");
    expect(Object.keys(got.read.storeys ?? {})).toHaveLength(2);
    expect(got.read.storeys).toEqual(truth(got, "two"));
  });

  it("one the import made keeps its id also when its name was taken", () => {
    const got = importInto(hostModel([level("L1", "Level 1", 0)]), storeys(["Level 1", 0], ["Level 2", 3500]));
    expect(got.read.storeys).toEqual(truth(got, "v1"));
    expect(Object.values(got.read.storeys ?? {})).toEqual(["L1", expect.stringMatching(/^imp\.v1\./)]);
  });

  it("a storey with only a door, in a wall of the storey below: its own level, not the wall's", () => {
    const t = IfcText.start();
    t.storey("Level 1", 0);
    t.storey("Mezzanine", 1500);
    const wall = t.wall("Level 1", "Tall", [0, 0], 5000, 200, 5000);
    t.door("Mezzanine", wall, [0, 0], 1500, 900, 2100, "D-1");
    const { read, source } = importInto(hostModel([level("L1", "Level 1", 0), level("M", "Mezzanine", 1500)]), t.text());
    expect(read.storeys?.[source.storeys.find((s) => s.name === "Mezzanine")?.sourceId ?? ""]).toBe("M");
    expect(read.storeysUnknown).toBeUndefined();
  });

  it("says it isn't known when two storeys share a GlobalId, or the level didn't land, and never guesses", () => {
    const { plan, landed, source } = importInto(hostModel(), storeys(["Level 1", 0], ["Level 2", 3500], ["Level 3", 7000]));
    const [one, two, three] = source.storeys;
    const third = plan.records.find((r) => r.kind === "level" && r.name === "Level 3");
    if (!one || !two || !three || !third) throw new Error("no storeys");
    const { [third.id]: _gone, ...rest } = landed.elements;
    const twice = { ...source, storeys: [one, two, three, { ...two, name: "Annex", elevationMm: 9000 }] };
    const record = ifcImportRecord({ main: hostModel(), landed: { ...landed, elements: rest }, source: twice, referenceId: "ref", sourceKey: "v1", planned: plan.records });
    const read = ifcImportOf(record ?? undefined);
    expect(read?.storeys).toEqual({ [one.sourceId]: "L1" });
    expect(read?.storeysUnknown).toEqual([two.sourceId, three.sourceId]);
    const [said] = ifcImportSummaries({ ...landed.elements, ...(record ? { [record.id]: record } : {}) });
    expect(said?.storeys?.map((s) => [s.levelId, s.levelName, s.state])).toEqual([["L1", "Level 1", "here"], [null, null, "not known"], [null, null, "not known"]]);
  });
});

describe("the discipline it merges with", () => {
  const record = (disciplines: readonly string[]) => {
    const { source, plan, landed } = importInto(hostModel(), scene());
    const present = plan.records.slice(0, disciplines.length);
    const elements = Object.fromEntries(present.map((r, i) => [r.id, { ...r, partition: { level: "Level 1", zone: "Z1", discipline: disciplines[i] } } as BimElement]));
    return ifcImportRecord({ main: hostModel(), landed: { ...landed, elements }, source, referenceId: "ref", sourceKey: "v1", planned: present });
  };
  it("is architecture when anything that landed is, else the first of theirs by name, on no level or zone", () => {
    expect(record(["mechanical", "architecture", "acoustics"])?.partition).toEqual({ level: "*", zone: "*", discipline: "architecture" });
    expect(record(["structure", "mechanical"])?.partition).toEqual({ level: "*", zone: "*", discipline: "mechanical" });
    expect(record(["mechanical", "structure"])?.partition?.discipline).toBe("mechanical");
    expect(record([])?.partition?.discipline).toBe("architecture");
    // Two that merge with different disciplines are two records, never one id with two contents.
    expect(record(["mechanical"])?.id).not.toBe(record(["structure"])?.id);
    expect(record(["mechanical"])?.id).toBe(record(["mechanical"])?.id);
  });
});

describe("the summary for a table or a script", () => {
  it("counts each import's own objects that are left, and gives a level's name as it is now", () => {
    const both = importInto(importInto(hostModel(), scene(), "one").model, scene(), "two").model;
    const own = (key: string) => Object.values(both.elements).filter((el) => el.id.startsWith(`imp.${key}.`) && "provenance" in el && el.provenance?.ifcGlobalId);
    const [one, two] = ifcImportSummaries(both.elements);
    expect([one?.objects, two?.objects]).toEqual([own("one").length, own("two").length]);
    const wall = own("one").find((el) => el.kind === "wall");
    const L1 = both.elements.L1;
    if (!wall || !L1) throw new Error("no wall or level");
    const [after, same] = ifcImportSummaries({ ...both.elements, [wall.id]: { ...wall, deleted: true } as BimElement, L1: { ...L1, name: "Ground" } as BimElement });
    expect([after?.objects, same?.objects]).toEqual([own("one").length - 1, own("two").length]);
    expect(after?.storeys?.find((s) => s.levelId === "L1")?.levelName).toBe("Ground");
    const [gone] = ifcImportSummaries({ ...both.elements, L1: { ...L1, deleted: true } as BimElement });
    expect(gone?.storeys?.find((s) => s.levelId === "L1")).toMatchObject({ levelName: null, state: "gone" });
  });
});

describe("an IFC4 export", () => {
  it("writes the same file with the record as without it", () => {
    const t = IfcText.start();
    t.storey("Level 1", 0);
    t.wall("Level 1", "A", [0, 0], 5000, 200, 3000);
    t.wall("Level 1", "B", [0, 4000], 5000, 200, 3000);
    const { model, stored } = importInto(hostModel(), t.text());
    const { [stored.id]: _record, ...rest } = model.elements;
    const write = (m: ModelState) => exportIfc4Architecture({ model: m, project: { id: "8a0c1d2e-3f40-4a5b-9c6d-7e8f90a1b2c3", name: "Demo" }, timeStamp: "2026-12-23T00:00:00Z" }).text;
    expect(Object.keys(rest)).toHaveLength(Object.keys(model.elements).length - 1);
    expect(write(model)).toBe(write({ ...model, elements: rest }));
  });
});

const size = (el: BimElement) => Buffer.byteLength(JSON.stringify(el));

/** The import whose record is the smallest there can be: each limit is a byte under the last record's size, until none fits. */
function smallest(...[host, text, key, placement, more]: Parameters<typeof importInto>): ReturnType<typeof importInto> {
  let last = importInto(host, text, key, placement, more);
  for (;;) {
    const limit = size(last.stored) - 1;
    try {
      last = importInto(host, text, key, placement, { ...more, maxBytes: limit });
    } catch (err) {
      if (err instanceof Error && err.message === "no record") return last;
      throw err;
    }
    expect(size(last.stored)).toBeLessThanOrEqual(limit);
  }
}

describe("the record's size", () => {
  const crowded = (): ModelState => {
    const host = hostModel();
    const levels = Array.from({ length: 9000 }, (_, i) => ({ id: `lv-${i}`, kind: "level", version: 0, authoredRev: {}, name: `Extra level ${i}`, elevationMm: 100_000 + i * 3000 }) as unknown as BimElement);
    return { ...host, elements: { ...host.elements, ...Object.fromEntries(levels.map((l) => [l.id, l])) } };
  };
  it("leaves the copies out of a model with very many levels, and says so", () => {
    const { read, stored } = importInto(crowded(), scene());
    expect(read.leftOut).toEqual(["met"]);
    expect(read.met).toBeUndefined();
    expect(read.made).toBeDefined();
    expect(read.file.digest).toBe(sha384(scene()));
    expect(size(stored)).toBeLessThan(IFC_IMPORT_MAX_BYTES);
  });

  it("counts the whole record as it is stored: at its own size it fits, and a byte below it doesn't", () => {
    const { stored, read } = importInto(hostModel(), scene(), "v1", LINK);
    expect(read.leftOut).toBeUndefined();
    expect(importInto(hostModel(), scene(), "v1", LINK, { maxBytes: size(stored) }).stored).toEqual(stored);
    const less = importInto(hostModel(), scene(), "v1", LINK, { maxBytes: size(stored) - 1 });
    expect(less.read.leftOut).toEqual(["met"]);
    expect(size(less.stored)).toBeLessThan(size(stored));
  });

  it("there is no record when it doesn't fit with every list left out either", () => {
    const least = smallest(hostModel(), scene(), "v1", LINK);
    expect(importInto(hostModel(), scene(), "v1", LINK, { maxBytes: size(least.stored) }).stored).toEqual(least.stored);
    expect(() => importInto(hostModel(), scene(), "v1", LINK, { maxBytes: size(least.stored) - 1 })).toThrow("no record");
  });

  it("leaves out list after list until it fits, and always keeps the file", () => {
    const { read, stored } = smallest(hostModel(), scene(), "v1", LINK);
    expect(read.leftOut).toEqual(expect.arrayContaining(["met", "made"]));
    for (const list of read.leftOut ?? []) expect(Object.keys(read)).not.toContain(list);
    // The storeys went too, so they aren't known: an empty list would say the file had none.
    expect(read.leftOut).toContain("storeys");
    expect(ifcImportSummaries({ [stored.id]: stored })[0]?.storeys).toBeNull();
    for (const [leftOut, storeys] of [[["storeysUnknown"], null], [["met"], []]] as const) {
      const { storeys: _s, ...others } = stored as unknown as Record<string, unknown>;
      expect(ifcImportSummaries({ [stored.id]: { ...others, leftOut } as unknown as BimElement })[0]?.storeys).toEqual(storeys);
    }
    expect(read.file).toEqual({ digest: sha384(scene()), schema: "IFC4", placement: LINK });
    expect(size(stored)).toBeLessThan(1000);
  });
});

describe("what a person chose for the pipes", () => {
  /** A copper pipe drawn at its nominal size, and pipes of two materials the model doesn't know: each comes in only by a choice. */
  const pipes = () => {
    const t = start();
    const pipe = (y: number, diameter: number, sets: Record<string, string>, fall = 0) => {
      const { id } = segment(t, "IFCPIPESEGMENT", `Pipe ${y}`, [0, y, 3000], [3000, y, 3000 - fall], { r: diameter / 2 });
      t.pset("Mechanical", [id], sets);
      return id;
    };
    const copper = pipe(0, 12.7, { "System Classification": "Domestic Cold Water", "System Name": "Cold 1" });
    t.pset("Dimensions", [copper], { Size: '1/2"' });
    material(t, "Copper", [copper]);
    // A drain that lies level isn't brought in.
    for (const [y, word] of [[1000, "Plastic"], [2000, "Resin"]] as const) pipe(y, 48.26, { "System Classification": "Sanitary", "System Name": "Sanitary 1", Material: word }, 90);
    return t.text();
  };
  const offers = (text: string) => {
    const { report } = planIfcImport(readIfcSource(text, { sourceId: "ver-v1", label: "x", disciplines: ["architecture"] }), { model: hostModel(), referenceId: "ref", sourceKey: "v1" });
    const size = report.pipeSizeReview?.groups[0]?.id;
    const products = ["PVC DWV, schedule 40", "ABS DWV, schedule 40"].map((name, i) => report.pipeMaterialReview?.materials[i]?.products.find((p) => p.product === name)?.id);
    if (!size || !products[0] || !products[1]) throw new Error("the report offers no choice");
    return { size, products: [products[0], products[1]] as const };
  };
  const runs = (m: ModelState) => Object.values(m.elements).filter((el) => el.kind === "run_segment");

  it("is in the record, and reading the file again with it gives the same pipes", () => {
    const text = pipes();
    const { size, products } = offers(text);
    const { read, model, landed, source } = importInto(hostModel(), text, "v1", undefined, { reviewedPipeSizeGroups: [size], chosenPipeMaterialGroups: products });
    expect(runs(model)).toHaveLength(3);
    expect(read.sizeGroups).toEqual([size]);
    expect(read.materialGroups).toEqual([...products].sort());
    const again = (choices: object) => all(() => landImport(hostModel(), planIfcImport(source, { model: hostModel(), referenceId: "ref", sourceKey: "v1", ...choices }).records)).model;
    expect(objects(again({ reviewedPipeSizeGroups: read.sizeGroups, chosenPipeMaterialGroups: read.materialGroups }), "v1")).toEqual(objects(landed, "v1"));
    expect(runs(again({}))).toEqual([]);
  });

  it("gives the same record in whatever order it was chosen, and another one for another choice", () => {
    const text = pipes();
    const { size, products: [a, b] } = offers(text);
    const id = (more: Partial<IfcImportRecordInput>) => importInto(hostModel(), text, "v1", undefined, more).stored.id;
    const one = id({ chosenPipeMaterialGroups: [a, b], reviewedPipeSizeGroups: [size], reviewedPipeSlopeGroups: ["g2", "g1"] });
    expect(id({ chosenPipeMaterialGroups: [b, a, b], reviewedPipeSizeGroups: [size, size], reviewedPipeSlopeGroups: ["g1", "g2"] })).toBe(one);
    expect(id({ chosenPipeMaterialGroups: [a], reviewedPipeSizeGroups: [size], reviewedPipeSlopeGroups: ["g1", "g2"] })).not.toBe(one);
  });

  it("isn't in the record when nothing was chosen, whether or not the file asks for a choice", () => {
    for (const text of [pipes(), scene()]) {
      for (const none of [{}, { reviewedPipeSizeGroups: [], chosenPipeMaterialGroups: [], reviewedPipeSlopeGroups: [] }]) {
        const { read } = importInto(hostModel(), text, "v1", undefined, none);
        for (const key of ["slopeGroups", "sizeGroups", "materialGroups", "leftOut"]) expect(Object.keys(read)).not.toContain(key);
      }
    }
  });

  it("is named as left out when there is no room for it, and the shorter lists stay", () => {
    const { size } = offers(pipes());
    const many = Array.from({ length: 400 }, (_, i) => `${i}`.padEnd(2000, "x"));
    const { read, stored } = importInto(hostModel(), pipes(), "v1", undefined, { reviewedPipeSizeGroups: [size], chosenPipeMaterialGroups: many });
    expect(read.leftOut).toEqual(["materialGroups"]);
    expect(read.materialGroups).toBeUndefined();
    expect(read.sizeGroups).toEqual([size]);
    expect(read.met).toBeDefined();
    expect(Buffer.byteLength(JSON.stringify(stored))).toBeLessThan(IFC_IMPORT_MAX_BYTES);
  });

  it("goes after every other list", () => {
    const { size } = offers(pipes());
    const { stored } = smallest(hostModel(), pipes(), "v1", undefined, { reviewedPipeSizeGroups: [size] });
    const { read } = importInto(hostModel(), pipes(), "v1", undefined, { maxBytes: Buffer.byteLength(JSON.stringify(stored)) + size.length + 100, reviewedPipeSizeGroups: [size] });
    expect(read.sizeGroups).toEqual([size]);
    expect(read.leftOut).toEqual(["met", "made"]);
  });
});

describe("the model's own materials and layer sets in it", () => {
  const entry = (type: "material" | "material_layer_set", id: string, more: object): Command => ({ type: "save_catalog_entry", entry: { type, id, name: `The ${type} ${id}`, ...more } }) as unknown as Command;
  const paint = (id: string) => entry("material", id, { color: "#336699" });
  const layers = (id: string, ...of: string[]) => entry("material_layer_set", id, { layers: of.map((materialId) => ({ materialId, thicknessMm: 100 })) });
  const host = () => run(hostModel(), paint("project.mine"), paint("project.core"), paint("project.same"), layers("project.lined", "project.core", "project.mine"), layers("project.same", "project.core"));
  /** The materials and layer sets in the record of an import whose first wall, or that as another kind, has `fields`. */
  const metBy = (fields: { readonly material?: string; readonly mark?: string; readonly values?: Readonly<Record<string, string>> }, kind = "wall"): string[] => {
    const { source, plan, landed } = importInto(host(), scene());
    const wall = plan.records.find((r) => r.kind === "wall");
    if (!wall) throw new Error("the import made no wall");
    const elements = { ...landed.elements, [wall.id]: { ...wall, kind, ...fields } as BimElement };
    const record = all(() => ifcImportRecord({ main: host(), landed: { ...landed, elements }, source, referenceId: "ref", sourceKey: "v1", planned: plan.records }));
    return (ifcImportOf(record ?? undefined)?.met ?? []).filter((el) => el.kind === "service_catalog").map((el) => el.id).sort();
  };

  it("a mark, or any other text, that equals an id brings in nothing", () => {
    expect(metBy({ mark: "project.mine" })).toEqual([]);
    expect(metBy({ mark: "project.lined", values: { "note.text": "project.mine", "material.exterior_side": "project.core" } })).toEqual([]);
  });

  it("a value that names a material or a layer set brings it in, and a layer set its materials", () => {
    expect(metBy({ values: { "material.id": "project.mine" } })).toEqual(["etype:material:PROJECT.MINE"]);
    expect(metBy({ values: { "material.interior_id": "project.core" } })).toEqual(["etype:material:PROJECT.CORE"]);
    expect(metBy({ values: { "material.layer_set": "project.lined" } })).toEqual(["etype:layer_set:PROJECT.LINED", "etype:material:PROJECT.CORE", "etype:material:PROJECT.MINE"]);
  });

  it("a column shows the material its own text names, so that one is in it; a name, a mark, or that text on another object isn't", () => {
    const mine = { material: " Project.MINE " };
    const posts = scene("mm", (t) => {
      const post = t.product("Level 1", "IFCCOLUMN", "Post", [6000, 1000, 0], t.body([t.extrude(t.rect(300, 300), 3000)]), ".COLUMN.");
      t.add("IFCRELASSOCIATESMATERIAL", `${t.guid()},$,$,$,(#${post}),#${t.add("IFCMATERIAL", "'project.mine',$,$")}`);
    });
    const { read, landed } = importInto(host(), posts);
    expect(Object.values(landed.elements).find((el) => el.kind === "column")).toMatchObject({ material: "project.mine" });
    expect((read.met ?? []).map((el) => el.id)).toContain("etype:material:PROJECT.MINE");
    expect(metBy(mine, "column")).toEqual(["etype:material:PROJECT.MINE"]);
    expect(metBy({ material: "Concrete" }, "column")).toEqual([]);
    expect(metBy({ material: "The material project.mine", mark: "project.mine" }, "column")).toEqual([]);
    expect(metBy({ material: "project.lined" }, "column")).toEqual([]);
    expect(metBy(mine)).toEqual([]);
  });

  it("a material and a layer set with one id are both in it when both are used, and only the one that is used otherwise", () => {
    expect(metBy({ values: { "material.id": "project.same", "material.layer_set": "project.same" } })).toEqual(["etype:layer_set:PROJECT.SAME", "etype:material:PROJECT.CORE", "etype:material:PROJECT.SAME"]);
    expect(metBy({ values: { "material.id": "project.same" } })).toEqual(["etype:material:PROJECT.SAME"]);
    expect(metBy({ values: { "material.layer_set": "project.same" } })).toEqual(["etype:layer_set:PROJECT.SAME", "etype:material:PROJECT.CORE"]);
  });

  it("one that only holds a name the import wanted is in it, by its own type", () => {
    // Another look than the file's Concrete, so the import makes a material of its own beside it.
    const beside = run(hostModel(), entry("material", "project.concrete", { name: "Concrete", color: "#ff0000" }), layers("project.concrete", "project.concrete"));
    const { read, landed } = importInto(beside, coloured());
    expect(Object.keys(landed.elements)).toContain("etype:material:PROJECT.CONCRETE_2");
    expect((read.met ?? []).map((el) => el.id)).toContain("etype:material:PROJECT.CONCRETE");
    expect((read.met ?? []).map((el) => el.id)).not.toContain("etype:layer_set:PROJECT.CONCRETE");
  });
});

describe("the record's size, when one list alone is too big", () => {
  it("leaves out that list only, not the smaller ones that go before it", () => {
    const small = importInto(hostModel(), scene());
    const { met: _met, made: _made, ...others } = small.read;
    const bytes = (v: unknown) => Buffer.byteLength(canonicalJson(v));
    // Room for the copies and everything else, not for the fingerprints.
    const made = Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`imp.v1.extra-${i}`, { ...small.plan.records.find((r) => r.kind === "level"), id: `imp.v1.extra-${i}` } as BimElement]));
    const planned = [...small.plan.records, ...Object.values(made)];
    const input = { main: hostModel(), landed: { ...small.landed, elements: { ...small.landed.elements, ...made } }, source: small.source, referenceId: "ref", sourceKey: "v1", planned };
    const read = ifcImportOf(ifcImportRecord({ ...input, maxBytes: bytes(others) + bytes(small.read.met) + 200 }) ?? undefined);
    expect(read?.leftOut).toEqual(["made"]);
    expect(read?.met).toEqual(small.read.met);
  });
});

describe("a damaged record", () => {
  it.each<[string, object]>([
    ["no file", { file: undefined }],
    ["a digest that isn't one", { file: { digest: "sha384:zz", schema: "IFC4" } }],
    ["a place that isn't numbers", { file: { digest: `sha384:${"0".repeat(96)}`, schema: "IFC4", placement: { dx: "far" } } }],
    ["lists that aren't lists", { met: "all of it" }],
    ["fingerprints that aren't text", { made: { a: 1 } }],
    ["choices that aren't text", { materialGroups: [1] }],
    ["a negative minimum straight length", { minStraightMm: -1 }],
    ["a negative takeoff end clearance", { tapEndClearanceMm: -1 }],
    ["a negative minimum takeoff spacing", { minTapSpacingMm: -1 }],
    ["deleted", { deleted: true }],
  ])("%s: reads as none, and the model can still be edited and exported", (_what, patch) => {
    const text = scene();
    const { model, stored } = importInto(hostModel(), text);
    const hurt: ModelState = { ...model, elements: { ...model.elements, [stored.id]: { ...stored, ...patch } as BimElement } };
    expect(ifcImportOf(hurt.elements[stored.id])).toBeNull();
    expect(ifcImportsOf(hurt.elements)).toEqual([]);
    expect(run(hurt, { type: "update_level", levelId: "L1", name: "Ground" } as Command).elements.L1).toMatchObject({ name: "Ground" });
    expect(Buffer.from(exportIfcOntoBase({ model: hurt, base: bytesOfText(text) }).bytes).toString()).toBe(text);
  });

  it("fields a newer version adds are kept, and don't hide it", () => {
    const { model, stored } = importInto(hostModel(), scene());
    const newer = { ...stored, someday: { a: 1 } } as unknown as BimElement;
    expect(ifcImportsOf({ ...model.elements, [stored.id]: newer })).toEqual([expect.objectContaining({ someday: { a: 1 } })]);
  });
});

describe("exports", () => {
  const options = { project: { id: "8a0c1d2e-3f40-4a5b-9c6d-7e8f90a1b2c3", name: "Demo" }, timeStamp: "2026-12-23T00:00:00Z" };
  it("an ordinary export is the same with and without it, and doesn't count it", () => {
    const { model, landed } = importInto(hostModel(), coloured());
    const [withIt, without] = [model, landed].map((m) => all(() => exportIfc({ model: { ...m, revision: landed.revision }, ...options })));
    expect(withIt?.text).toBe(without?.text);
    expect(withIt?.report).toEqual(without?.report);
  });

  it("the export onto the original accepts a model that has it, and says it is the same file", () => {
    const text = coloured();
    const { model, landed } = importInto(hostModel(), text);
    const [withIt, without] = [model, landed].map((m) => exportIfcOntoBase({ model: m, base: bytesOfText(text) }));
    expect(Buffer.from(withIt?.bytes ?? []).toString()).toBe(text);
    expect(withIt?.report).toEqual({ ...without?.report, sameFile: true });
  });
});

describe("deleting it", () => {
  it("is refused while anything of that import stays, whatever the policy, and goes with the last of it", () => {
    const { model, stored } = importInto(hostModel(), scene());
    for (const policy of ["refuse", "cascade", "disconnect"] as const) {
      expect(refused(model, { type: "delete_elements", ids: [stored.id], policy } as Command)).toMatch(/^Nothing deleted: \d+ records of this IFC import are still in the model/);
    }
    const made = Object.values(model.elements).filter((el) => el.id.startsWith("imp.v1.")).map((el) => el.id);
    const gone = run(model, { type: "delete_elements", ids: made, policy: "cascade" } as Command);
    expect(ifcImportsOf(gone.elements)).toEqual([]);
    const objectsOnly = run(model, { type: "delete_elements", ids: made.filter((id) => id !== stored.id), policy: "cascade" } as Command);
    expect(ifcImportsOf(objectsOnly.elements)).toHaveLength(1);
    expect(ifcImportsOf(run(objectsOnly, { type: "delete_elements", ids: [stored.id], policy: "refuse" } as Command).elements)).toEqual([]);
  });

  it("a second record of the same import doesn't hold it", () => {
    const { model, stored } = importInto(hostModel(), scene());
    const bare = run(model, { type: "delete_elements", ids: Object.keys(model.elements).filter((id) => id.startsWith("imp.v1.") && id !== stored.id), policy: "cascade" } as Command);
    const twin = { ...stored, id: asElementId("imp.v1.import.0000000000000000") };
    const two: ModelState = { ...bare, elements: { ...bare.elements, [twin.id]: twin } };
    expect(ifcImportsOf(run(two, { type: "delete_elements", ids: [stored.id], policy: "refuse" } as Command).elements).map((i) => i.id)).toEqual([twin.id]);
  });

  it("one whose id doesn't say which import it is of can always go", () => {
    const { model, stored } = importInto(hostModel(), scene());
    const odd = { ...stored, id: asElementId("odd-record") };
    const two: ModelState = { ...model, elements: { ...model.elements, [odd.id]: odd } };
    const left = run(two, { type: "delete_elements", ids: [odd.id], policy: "refuse" } as Command);
    expect(ifcImportsOf(left.elements).map((i) => i.id)).toEqual([stored.id]);
  });

  it("another import in the model doesn't hold it", () => {
    const first = importInto(hostModel(), scene(), "one");
    const both = importInto(first.model, scene(), "two");
    const ones = Object.values(both.model.elements).filter((el) => el.id.startsWith("imp.one.") && el.kind !== "level").map((el) => el.id);
    const left = Object.values(both.model.elements).filter((el) => el.id.startsWith("imp.one.") && el.kind === "level");
    expect(refused(both.model, { type: "delete_elements", ids: ones, policy: "cascade" } as Command)).toMatch(new RegExp(`${left.length} record`));
    expect(ifcImportsOf(both.model.elements)).toHaveLength(2);
  });

  it("deleting or renaming a level it holds a copy of goes as without it, and leaves the copy", () => {
    const { model, landed, read } = importInto(hostModel(), scene());
    const [withIt, without] = [model, landed].map((m) => run(m, { type: "update_level", levelId: "L1", name: "Ground" } as Command, { type: "delete_elements", ids: ["L1"], policy: "cascade" } as Command));
    expect(Object.keys(withIt?.elements ?? {}).filter((id) => id !== read.id)).toEqual(Object.keys(without?.elements ?? {}));
    expect(ifcImportsOf(withIt?.elements ?? {})[0]?.met).toEqual(read.met);
  });
});
