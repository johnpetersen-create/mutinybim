/**
 * @jest-environment node
 *
 * `exportIfcOntoBase`: a material the file no longer leads to, and an original whose objects were raised after the import.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { MESH_FILE_KIND, OPENING_CUT_KEYS, executeCommand, landImport, meshFileBodies, withUpgradePolicy, type BimElement, type Command, type ModelState, type Vec2 } from "@permitzip/bim-kernel";
import { IfcBaseRefusal, exportIfc, exportIfcOntoBase, importIfc, type IfcBaseExportResult } from "../src";
import type { BasePlacement } from "../src/base-moves";
import { bytesOfText, textOfBytes } from "../src/step-patch";
import { hostedCuts, keptSetsCurrent, keptSetsFingerprint } from "../../bim-kernel/src/import/kept-sets";
import { names, scene, went } from "./base-fixtures";
import { IfcText, hostModel } from "./i9-fixtures";
import { segment, start } from "./revit-mep-fixtures";

/** What this version makes of an object that the fixtures' files don't show. Off unless a test sets it. */
let mockMade: ((el: Record<string, unknown>) => Record<string, unknown>) | null = null;
jest.mock("@permitzip/bim-kernel", () => {
  const kernel = jest.requireActual<typeof import("@permitzip/bim-kernel")>("@permitzip/bim-kernel");
  return {
    ...kernel,
    landImport: (...args: Parameters<typeof kernel.landImport>) => {
      const landed = kernel.landImport(...args);
      const made = mockMade;
      return made ? { ...landed, model: { ...landed.model, elements: Object.fromEntries(Object.entries(landed.model.elements).map(([id, el]) => [id, made(el as unknown as Record<string, unknown>)])) } } : landed;
    },
  };
});

beforeAll(() => installFirstPartyAddOns());
afterEach(() => {
  mockMade = null;
});

const run = (m: ModelState, command: object): ModelState => {
  const r = withUpgradePolicy(() => true, () => executeCommand(m, command as Command));
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
};
const imported = (text: string, host = hostModel()): ModelState => withUpgradePolicy(() => true, () => landImport(host, importIfc(text, { model: host, referenceId: "ref", sourceKey: "v1", sourceId: "ver-1", label: "Sample", disciplines: [] }).records).model);
const back = (m: ModelState, text: string, keepOriginal = false, placement?: BasePlacement): IfcBaseExportResult => exportIfcOntoBase({ model: JSON.parse(JSON.stringify(m)) as ModelState, base: bytesOfText(text), keepOriginal, ...(placement ? { placement } : {}) });
function refusal(m: ModelState, text: string, keepOriginal = false): string {
  try {
    back(m, text, keepOriginal);
  } catch (err) {
    if (err instanceof IfcBaseRefusal) return [err.message, ...err.objects.map((o) => `${o.object}: ${o.why}`)].join("\n");
    throw err;
  }
  throw new Error("the export went through");
}
type Rec = Record<string, unknown> & { readonly provenance?: Record<string, unknown> };
const rec = (e: BimElement) => e as unknown as Rec;
function byName(m: ModelState, text: string, name: string): BimElement {
  const el = Object.values(m.elements).find((e) => rec(e).provenance?.ifcGlobalId === names(text).get(name));
  if (!el) throw new Error(`no ${name}`);
  return el;
}
/** The first door along Wall A. A door and its hole share a name, so its name doesn't find it. */
function doorOf(m: ModelState, text: string): BimElement & { readonly kind: "opening" } {
  const host = byName(m, text, "Wall A").id;
  const [door] = Object.values(m.elements).flatMap((e) => (e.kind === "opening" && e.hostId === host ? [e] : [])).sort((a, b) => a.offset - b.offset);
  if (!door) throw new Error("no door");
  return door;
}
/** The object as another importer would have left it, with that importer's mark. */
function as(m: ModelState, el: BimElement, fields: object): ModelState {
  const next = { ...el, ...fields } as BimElement;
  const elements = { ...m.elements, [el.id]: next };
  return { ...m, elements: { ...elements, [el.id]: { ...next, provenance: { ...rec(next).provenance, ifcSetsOf: keptSetsFingerprint(next, hostedCuts(elements, el.id)) } } as unknown as BimElement } };
}

describe("a material the imported objects use and the file, read again, doesn't lead to", () => {
  /** One wall in plain Brick, and one layered with Brick. */
  const text = scene("mm", (t, _k, ids) => {
    const brick = t.add("IFCMATERIAL", "'Brick',$,$");
    const shade = t.add("IFCSURFACESTYLESHADING", `#${t.add("IFCCOLOURRGB", "$,0.7,0.2,0.1")},$`);
    const item = t.add("IFCSTYLEDITEM", `$,(#${t.add("IFCSURFACESTYLE", `'Brick',.BOTH.,(#${shade})`)}),$`);
    t.add("IFCMATERIALDEFINITIONREPRESENTATION", `$,$,(#${t.add("IFCSTYLEDREPRESENTATION", `#${t.context},'Style','Material',(#${item})`)}),#${brick}`);
    t.add("IFCRELASSOCIATESMATERIAL", `${t.guid()},$,$,$,(#${ids.b}),#${brick}`);
    const set = t.add("IFCMATERIALLAYERSET", `(#${t.add("IFCMATERIALLAYER", `#${brick},200,.F.,$,$,$,$`)}),'Brick wall',$`);
    t.add("IFCRELASSOCIATESMATERIAL", `${t.guid()},$,$,$,(#${ids.a}),#${t.add("IFCMATERIALLAYERSETUSAGE", `#${set},.AXIS2.,.POSITIVE.,-100.,$`)}`);
  });
  const host = run(hostModel(), { type: "save_catalog_entry", entry: { type: "material", id: "project.brick", name: "Brick", color: "#a6a6a6" } });

  it("an edit to it is named, before and after", () => {
    const m = imported(text, host);
    expect(JSON.stringify(m.elements)).toContain('"project.brick_2"');
    const clay = run(m, { type: "save_catalog_entry", entry: { type: "material", id: "project.brick_2", name: "Clay", color: "#00ff00" } });
    expect(refusal(clay, text)).toMatch(/add --keep-original[^]*material "Clay"/);
    const r = back(clay, text, true);
    expect(textOfBytes(r.bytes)).toBe(text);
    expect(r.report.keptOriginal.join("\n")).toContain('material "Clay"');
    expect(r.report.warnings.join("\n")).toMatch(/any edit to them isn't in the file: .*material "Clay"/);
  });

  it("not edited, it needs the option too, as the model had its own Brick, and then the file comes back", () => {
    const m = imported(text, host);
    expect(refusal(m, text)).toMatch(/add --keep-original[^]*material "Brick": imported objects use it/);
    expect(textOfBytes(back(m, text, true).bytes)).toBe(text);
  });

  it("a layer set another importer gave another id is named, with the edit to it", () => {
    const m = imported(text);
    expect(textOfBytes(back(m, text).bytes)).toBe(text);
    const set = Object.values(m.elements).find((e) => JSON.stringify(rec(e).entry ?? "").includes("material_layer_set"))!;
    const { [set.id]: _gone, ...rest } = m.elements;
    const own = rec(set).entry as { layers: object[] };
    const entry = { ...own, id: "project.brick_wall_old", name: "Edited wall", layers: own.layers.map((l) => ({ ...l, thicknessMm: 250 })) };
    const other = { ...set, id: "etype:layer_set:PROJECT.BRICK_WALL_OLD", entry } as unknown as BimElement;
    const wall = byName(m, text, "Wall A");
    const old = as({ ...m, elements: { ...rest, [other.id]: other } }, wall, { values: { ...(rec(wall).values as object), "material.layer_set": "project.brick_wall_old" } });
    expect(refusal(old, text)).toMatch(/add --keep-original[^]*"Edited wall"/);
    const r = back(old, text, true);
    expect(textOfBytes(r.bytes)).toBe(text);
    expect(r.report.keptOriginal.join("\n")).toContain('"Edited wall"');
  });
});

describe("an object the file puts at another height than when it was imported", () => {
  const FLOOR = "IFCCARTESIANPOINT((0.,0.,-250.))";
  const text = scene("mm", (t, _k, ids) => {
    const floor = t.product("Level 1", "IFCSLAB", "Floor", [0, 0, -250], t.body([t.extrude(t.polygon([[0, 0], [6000, 0], [6000, 5000], [0, 5000]]), 250)]), ".FLOOR.");
    const room = t.product("Level 1", "IFCSPACE", "Office", [1000, 1000, 0], t.body([t.extrude(t.rect(3000, 2000), 2600)]), ".ELEMENT.,.INTERNAL.,$");
    t.pset("Pset_Own", [floor, room, ids.b!], { Kind: "x" });
  });
  const wallAt = "IFCCARTESIANPOINT((0.,9000.,0.))";
  const roomAt = "IFCCARTESIANPOINT((1000.,1000.,0.))";
  const m = imported(text);

  it.each([
    ["a slab, 1 m", "Floor", FLOOR, "IFCCARTESIANPOINT((0.,0.,750.))", "1000 mm above"],
    ["a wall, 50 mm", "Wall B", wallAt, "IFCCARTESIANPOINT((0.,9000.,50.))", "50 mm above"],
    ["a wall, 1 m", "Wall B", wallAt, "IFCCARTESIANPOINT((0.,9000.,-1000.))", "1000 mm below"],
    ["a room, 1 m", "Office", roomAt, "IFCCARTESIANPOINT((1000.,1000.,1000.))", "1000 mm above"],
  ])("%s: stops with or without the option, and gives the file as the reason", (_name, name, from, to, how) => {
    expect(text.split(from)).toHaveLength(2);
    expect(rec(byName(m, text, name)).placement).toBeUndefined();
    const edited = text.replace(from, to);
    for (const keep of [false, true]) {
      const words = refusal(m, edited, keep);
      expect(words).toMatch(new RegExp(`the file was edited since the import[^]*"${name}".*the file has it ${how} its level`));
      expect(words).not.toMatch(/no longer as it was imported|changed: /);
    }
  });

  const line = (startOffsetMm: number, endOffsetMm: number) => ({ kind: "line", start: { x: 0, y: 0 }, end: { x: 1000, y: 0 }, startOffsetMm, endOffsetMm });
  const madeWith = (name: string, more: object) => {
    const id = byName(m, text, name).id;
    mockMade = (el) => (el.id === id ? { ...el, ...more } : el);
  };

  it.each([["its start", 500, 0], ["its end", 0, -500]])("a wall off its level at %s only: stops", (_name, start, end) => {
    madeWith("Wall B", { placement: line(start, end) });
    expect(refusal(m, text, true)).toMatch(/"Wall B".*the file has it 500 mm (above|below) its level/);
  });

  it.each([
    ["a slab on its level with a hole the model doesn't have", "Floor", { placement: { kind: "area", offsetMm: 0, holes: [[{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }]] } }],
    ["another kind along a line", "Office", { placement: line(500, 500) }],
  ])("%s: the person decides", (_name, name, more) => {
    madeWith(name, more);
    expect(refusal(m, text)).toMatch(new RegExp(`^1 difference .*add --keep-original[^]*"${name}".*placement`));
    expect(back(m, text, true).report.keptOriginal).toHaveLength(1);
  });

  it("another place the model lacks says nothing about its height", () => {
    const raised = text.replace(roomAt, "IFCCARTESIANPOINT((1000.,1000.,100.))");
    const own = imported(raised);
    mockMade = (el) => (el.kind === "room" ? { ...el, rotationDeg: 90 } : el);
    expect(refusal(own, raised)).toMatch(/^1 difference .*add --keep-original[^]*"Office".*rotationDeg/);
  });

  it("a room imported before rooms kept a height: nothing says where its floor was, so the person decides", () => {
    const edited = text.replace(roomAt, "IFCCARTESIANPOINT((1000.,1000.,20.))");
    const old = as(m, byName(m, text, "Office"), { heightMm: undefined });
    expect(keptSetsCurrent(byName(old, text, "Office"), old.elements)).toBe(true);
    expect(back(old, text).report.readsMore).toHaveLength(1);
    expect(refusal(old, edited)).toMatch(/^1 difference .*add --keep-original[^]*"Office".*placement/);
    expect(back(old, edited, true).report.keptOriginal).toEqual([expect.stringContaining('"Office"')]);
  });
});

describe("an object reading the file again doesn't give, or gives otherwise", () => {
  const text = scene("mm", (t, _k, ids) => {
    const ramp = t.product("Level 1", "IFCRAMP", "Ramp", [5000, 4000, 0], t.body([t.extrude(t.rect(1000, 3000), 300)]), ".NOTDEFINED.");
    t.pset("Pset_Own", [ramp, ids.b!], { Kind: "x" });
  });
  const m = imported(text);
  /** A wall today's import doesn't make from the file, under a GlobalId the file has. */
  const ramp = (): ModelState => {
    const wall = byName(m, text, "Wall B");
    const el = { ...wall, id: "imp.v1.ramp", provenance: { ...rec(wall).provenance, ifcGlobalId: names(text).get("Ramp") } } as unknown as BimElement;
    return as({ ...m, elements: { ...m.elements, [el.id]: el } }, el, {});
  };

  it("moved here: says so, and untouched it doesn't", () => {
    expect(refusal(ramp(), text)).not.toMatch(/moved or edited here/);
    const was = ramp();
    const el = rec(was.elements["imp.v1.ramp"]!);
    const by = (p: unknown) => ({ x: (p as { x: number }).x + 500, y: (p as { y: number }).y });
    const moved = { ...was, elements: { ...was.elements, "imp.v1.ramp": { ...el, start: by(el.start), end: by(el.end) } as unknown as BimElement } };
    for (const keep of [false, true]) expect(refusal(moved, text, keep)).toMatch(/doesn't give this object, and it is no longer as it was imported: it was moved or edited here/);
  });

  it.each([["phaseDemolished", "ph-2"], ["constructionStageId", "st-1"], ["groupId", "g-1"], ["phaseCreated", "ph-1"]])("%s, which no mark holds: named, and not called a move or an edit", (field, value) => {
    const add = (was: ModelState, id: string): ModelState => ({ ...was, elements: { ...was.elements, [id]: { ...was.elements[id], [field]: value } as unknown as BimElement } });
    // Not made from the file again.
    const gone = refusal(add(ramp(), "imp.v1.ramp"), text, true);
    expect(gone).toContain(`doesn't give this object, and apart from ${field} it is as it was imported`);
    // Read otherwise from it, whether the import's rule gave it the field too or a person did since.
    const wall = byName(m, text, "Wall B");
    const other = add(as(m, wall, { mark: "Old" }), wall.id);
    for (const byRule of [false, true]) {
      mockMade = byRule ? (el) => (el.id === wall.id ? { ...el, [field]: value } : el) : null;
      const said = refusal(other, text, true);
      expect(said).toMatch(new RegExp(`Wall B.*apart from ${field} it is as it was imported`));
      expect(said).not.toMatch(/no longer as it was imported|moved or edited here/);
    }
  });

  it("a stage a person gave since stops and is named; one the import's rule gave doesn't stop", () => {
    const wall = byName(m, text, "Wall B");
    const staged = { ...m, elements: { ...m.elements, [wall.id]: { ...wall, constructionStageId: "st-1" } as unknown as BimElement } };
    expect(refusal(staged, text, true)).toMatch(/Wall B.*changed: constructionStageId/);
    mockMade = (el) => (el.id === wall.id ? { ...el, constructionStageId: "st-1" } : el);
    expect(textOfBytes(back(staged, text).bytes)).toBe(text);
  });

  it("objects kept with the option aren't counted as they were imported", () => {
    const all = back(m, text).report.unchanged;
    const table = as(m, byName(m, text, "Table"), { mark: "Old" });
    const r = back(table, text, true).report;
    expect(r.keptOriginal).toHaveLength(1);
    expect(r.unchanged).toBe(all - 1);
    expect(back(ramp(), text, true).report.unchanged).toBe(all);
  });
});

describe("what the messages say", () => {
  it("a level that differs: what the model has, then what the file has", () => {
    const text = scene("mm");
    const m = imported(text);
    const level = (fields: object) => run(m, { type: "update_level", levelId: "L1", ...fields });
    const reported = (model: ModelState) => back(model, text).report.warnings.join("\n");
    // Raised, the objects on it don't read back; with another name they do, and the report says so.
    expect(refusal(level({ elevationMm: 300 }), text)).toContain('Level "Level 1" is at 300 mm; the file has it at 0 mm.');
    expect(reported(level({ name: "Ground" }))).toContain('Level "Ground" is named "Level 1" in the file. The file keeps its own.');
    const both = run(m, { type: "update_level", levelId: "L1", name: "Ground" });
    expect(reported({ ...both, elements: { ...both.elements, L1: { ...both.elements.L1, buildingStory: false } as BimElement } })).toContain('Level "Ground" is not a building storey; the file has it named "Level 1" and as a building storey.');
  });

  it("a storey shifted sideways in the original reads like a moved link: the error says when its numbers are wrong, and the report names the place used", () => {
    // Everything stands on this one storey.
    const t = IfcText.start();
    t.storey("Level 1", 0);
    for (const [name, x, y] of [["Table", 4000, 2000], ["Desk", 9000, 6000]] as const) t.product("Level 1", "IFCFURNISHINGELEMENT", name, [x, y, 0], t.body([t.extrude(t.rect(1800, 900), 750)]));
    const text = t.text();
    const m = imported(text);
    const placementId = /=IFCBUILDINGSTOREY\('[^']*',[^,]*,'Level 1',[^,]*,[^,]*,#(\d+)/.exec(text)?.[1];
    const axis = new RegExp(`#${placementId}=IFCLOCALPLACEMENT\\([^,]*,#(\\d+)\\)`).exec(text)?.[1];
    const point = new RegExp(`#${axis}=IFCAXIS2PLACEMENT3D\\(#(\\d+)`).exec(text)?.[1];
    const shifted = text.replace(`#${point}=IFCCARTESIANPOINT((0.,`, `#${point}=IFCCARTESIANPOINT((700.,`);
    expect(shifted).not.toBe(text);
    expect(refusal(m, shifted)).toMatch(/Try --base-placement -0\.7,0,0,0 .*right only if the link was moved or turned in the app: if it wasn't, the file was edited since the import/);
    const r = back(m, shifted, false, { dx: -700, dy: 0, dz: 0, rotationDeg: 0 });
    expect(r.report.warnings.join("\n")).toMatch(/link placed at -0\.7,0,0,0 \(--base-placement.*edited since/);
    expect(back(m, text).report.warnings.join("\n")).not.toContain("--base-placement");
  });

  it.each([["the import made", undefined], ["the import made beside the model's own of that name", "#a6a6a6"]])("an edited material %s, after the only wall that used it was deleted, is named", (_name, own) => {
    const text = scene("mm", (t, _k, ids) => {
      const brick = t.add("IFCMATERIAL", "'Brick',$,$");
      const shade = t.add("IFCSURFACESTYLESHADING", `#${t.add("IFCCOLOURRGB", "$,0.7,0.2,0.1")},$`);
      const item = t.add("IFCSTYLEDITEM", `$,(#${t.add("IFCSURFACESTYLE", `'Brick',.BOTH.,(#${shade})`)}),$`);
      t.add("IFCMATERIALDEFINITIONREPRESENTATION", `$,$,(#${t.add("IFCSTYLEDREPRESENTATION", `#${t.context},'Style','Material',(#${item})`)}),#${brick}`);
      t.add("IFCRELASSOCIATESMATERIAL", `${t.guid()},$,$,$,(#${ids.b}),#${brick}`);
    });
    const m = imported(text, own ? run(hostModel(), { type: "save_catalog_entry", entry: { type: "material", id: "project.brick", name: "Brick", color: own } }) : hostModel());
    const wall = byName(m, text, "Wall B");
    const id = (rec(wall).values as Record<string, string>)["material.id"];
    const { [wall.id]: _wall, ...rest } = m.elements;
    const edited = run({ ...m, elements: rest }, { type: "save_catalog_entry", entry: { type: "material", id, name: "Clay", color: "#00ff00" } });
    for (const keep of [false, true]) {
      const r = back(edited, text, keep);
      expect(textOfBytes(r.bytes)).toBe(text);
      expect(r.report.warnings.join("\n")).toMatch(/No object uses .*material "Clay".*an edit to (it|them) isn't in the file/);
    }
    // With nothing deleted, a material nobody uses is only counted.
    const spare = run(m, { type: "save_catalog_entry", entry: { type: "material", id: "project.spare", name: "Spare" } });
    expect(back(spare, text, true).report.warnings.join("\n")).not.toContain("No object uses");
  });
});

describe("an import from before the file's own subtype was kept", () => {
  const text = scene();
  const now = imported(text);
  /** Every record with another `ifcSubtype`, or none, as an import that didn't keep it left them. */
  const withSubtype = (change: (own: unknown) => unknown): ModelState => ({
    ...now,
    elements: Object.fromEntries(Object.entries(now.elements).map(([id, el]) => {
      const from = rec(el).provenance;
      return [id, from?.ifcSubtype === undefined ? el : ({ ...el, provenance: { ...from, ifcSubtype: change(from.ifcSubtype) } } as BimElement)];
    })),
  });
  const older = withSubtype(() => undefined);
  const door = (m: ModelState) => byName(m, text, "Door");

  it("nobody touched anything: the file comes back, and nothing is said to read differently", () => {
    expect(rec(byName(now, text, "Wall A")).provenance?.ifcSubtype).toBeDefined();
    expect(rec(byName(older, text, "Wall A")).provenance?.ifcSubtype).toBeUndefined();
    const { bytes, report } = back(older, text);
    expect(textOfBytes(bytes)).toBe(text);
    expect(report.readsMore).toEqual([]);
  });

  it("a door still slides and a part still moves, to the same file as from an import that kept it", () => {
    const moved = (m: ModelState): ModelState => {
      const part = byName(m, text, "Diffuser");
      if (part.kind !== "part") throw new Error("the diffuser isn't a part");
      const slid = { ...door(m), offset: Number(rec(door(m)).offset) + 50 } as BimElement;
      return { ...m, elements: { ...m.elements, [slid.id]: slid, [part.id]: { ...part, position: { x: part.position.x + 300, y: part.position.y } } } };
    };
    const { bytes, report } = back(moved(older), text);
    expect(report.moved.map((o) => o.name).sort()).toEqual(["Diffuser", "Door"]);
    expect(textOfBytes(bytes)).toBe(textOfBytes(back(moved(now), text).bytes));
  });

  it("an edit, or another subtype than the file's, still stops", () => {
    const wider = { ...door(older), width: 1000 } as BimElement;
    expect(refusal({ ...older, elements: { ...older.elements, [wider.id]: wider } }, text, true)).toMatch(/IfcDoor "Door".*width/);
    expect(refusal(withSubtype((own) => ({ ...(own as object), predefinedType: "SHEAR" })), text, true)).toContain("don't read back from this file");
  });
});

describe("an object an older import put a rounding away from where the file has it", () => {
  const text = scene();
  const now = imported(text);
  const wall = byName(now, text, "Wall B");
  const off = (by: number, z = 0): ModelState => {
    if (wall.kind !== "wall") throw new Error("Wall B isn't a wall");
    return as(now, wall, { start: { x: wall.start.x + by, y: wall.start.y }, end: { x: wall.end.x + by, y: wall.end.y }, ...(z ? { placement: { kind: "line", levelId: "L1", start: wall.start, end: wall.end, startOffsetMm: z, endOffsetMm: z } } : {}) });
  };

  it("untouched by its mark: named, and the file comes back with the option", () => {
    expect(refusal(off(0.05), text)).toMatch(/IfcWall "Wall B".*untouched here, but differs from the file in: start, end/);
    const { bytes, report } = back(off(0.05), text, true);
    expect(textOfBytes(bytes)).toBe(text);
    expect(report.keptOriginal.join()).toContain("Wall B");
  });

  it("further off, or at another height, or edited too: stops with the option as well", () => {
    expect(refusal(off(0.2), text, true)).toContain("Wall B");
    expect(refusal(off(0.05, 0.05), text, true)).toContain("Wall B");
    const m = off(0.05);
    const higher = { ...m.elements[wall.id], height: 3100 } as BimElement;
    expect(refusal({ ...m, elements: { ...m.elements, [wall.id]: higher } }, text, true)).toMatch(/Wall B.*height/);
  });
});

describe("a pipe whose product a person chose at the import", () => {
  it.each([["alone", false], ["beside a wall", true]])("%s: stops and says so, as the export can't make that choice again", (_name, beside) => {
    const t = start();
    if (beside) t.wall("Level 1", "Wall", [0, 9000], 5000, 200, 3000);
    const pipe = segment(t, "IFCPIPESEGMENT", "Pipe", [0, 0, 3000], [3000, 0, 2937], { r: 48.26 / 2 });
    t.pset("Mechanical", [pipe.id], { "System Classification": "Sanitary", "System Name": "Sanitary 1", Material: "Plastic" });
    const text = t.text();
    const host = hostModel();
    const read = { model: host, referenceId: "ref", sourceKey: "v1", sourceId: "ver-1", label: "Sample", disciplines: [] };
    const m = withUpgradePolicy(() => true, () => {
      const product = importIfc(text, read).report.pipeMaterialReview?.materials[0]?.products.find((p) => p.product === "PVC DWV, schedule 40");
      if (!product) throw new Error("no product is offered");
      return landImport(host, importIfc(text, { ...read, chosenPipeMaterialGroups: [product.id] }).records).model;
    });
    expect(Object.values(m.elements).some((el) => el.kind === "run_segment")).toBe(true);
    const said = refusal(m, text);
    expect(said).toMatch(/holds pipes whose product or size was chosen when they were imported/);
    expect(said).not.toContain("Nothing in this model came from this IFC file");
  });
});

describe("a class MutinyBIM recognises now and didn't at the import", () => {
  const text = scene();
  const now = imported(text);
  const table = byName(now, text, "Table");
  const classed = (m: ModelState, fields: object): ModelState => ({ ...m, elements: { ...m.elements, [table.id]: { ...table, classId: undefined, classSource: undefined, ...fields } as BimElement } });

  it("isn't a change; one a person set is", () => {
    mockMade = (el) => (el.id === table.id ? { ...el, classId: "arch.component", classSource: "recognised" } : el);
    expect(textOfBytes(back(classed(now, {}), text).bytes)).toBe(text);
    expect(refusal(classed(now, { classId: "arch.casework" }), text, true)).toMatch(/Table.*changed: classId/);
  });

  it("one the file gives and the model doesn't have still stops", () => {
    mockMade = (el) => (el.id === table.id ? { ...el, classId: "arch.casework", classSource: undefined } : el);
    expect(refusal(classed(now, {}), text, true)).toMatch(/Table.*changed: classId/);
  });
});

describe("an object shaped by a mesh file", () => {
  /** A pyramid: no box, prism or cylinder, so the import keeps its mesh. */
  const text = scene("mm", (t) => {
    const points = t.add("IFCCARTESIANPOINTLIST3D", "((0.,0.,0.),(1000.,0.,0.),(1000.,800.,0.),(0.,800.,0.),(500.,400.,1200.))");
    const faces = t.add("IFCTRIANGULATEDFACESET", `#${points},$,.T.,((1,3,2),(1,4,3),(1,2,5),(2,3,5),(3,4,5),(4,1,5)),$`);
    t.product("Level 1", "IFCBUILDINGELEMENTPROXY", "Pyramid", [2000, 6000, 0], t.body([faces], "Body", "Tessellation"), ".NOTDEFINED.");
  });
  const host = hostModel();
  const m = withUpgradePolicy(() => true, () => landImport(host, importIfc(text, { model: host, referenceId: "ref", sourceKey: "v1", sourceId: "ver-1", label: "Sample", disciplines: [], meshFiles: true }).records).model);

  it("untouched and moved: written, and no mesh stays loaded", () => {
    expect(Object.values(m.elements).some((el) => el.kind === MESH_FILE_KIND)).toBe(true);
    const before = meshFileBodies.counts;
    expect(textOfBytes(back(m, text).bytes)).toBe(text);
    const pyramid = byName(m, text, "Pyramid");
    if (pyramid.kind !== "part") throw new Error("the pyramid isn't a part");
    const moved = { ...m, elements: { ...m.elements, [pyramid.id]: { ...pyramid, position: { x: pyramid.position.x + 100, y: pyramid.position.y } } } };
    expect(back(moved, text).report.moved.map((o) => o.name)).toEqual(["Pyramid"]);
    expect(refusal({ ...moved, elements: { ...moved.elements, copy: { ...pyramid, id: "copy" } as BimElement } }, text)).toContain("a copy (copy)");
    expect(meshFileBodies.counts).toEqual(before);
  });
});

describe("a group, phase or stage an import rule gave, taken off since", () => {
  const text = scene("mm", (t, _k, ids) => t.pset("Pset_Own", [ids.door!], { Kind: "x" }));
  const plain = imported(text);
  const objects: Readonly<Record<string, BimElement>> = { "Wall B": byName(plain, text, "Wall B"), IfcDoor: doorOf(plain, text), Table: byName(plain, text, "Table") };
  /** The file imported while a rule gives these objects a field. The rule still does when it is exported. */
  const ruled = (to: readonly string[], given: Record<string, string>): ModelState => {
    const ids = new Set<unknown>(to.map((name) => objects[name]?.id));
    mockMade = (el) => (ids.has(el.id) ? { ...el, ...given } : el);
    return imported(text);
  };
  const without = (m: ModelState, el: BimElement, field: string): ModelState => ({ ...m, elements: { ...m.elements, [el.id]: { ...el, [field]: undefined } as BimElement } });

  it.each([
    ["phaseDemolished", { phaseDemolished: "phase-new" }, (id: string) => ({ type: "undemolish_elements", ids: [id] })],
    ["constructionStageId", { constructionStageId: "st-1" }, (id: string) => ({ type: "set_construction_stage", elementIds: [id], stageId: null })],
  ])("%s, by its command: stops and is named", (field, given, command) => {
    const m = ruled(["Wall B"], given);
    expect(textOfBytes(back(m, text).bytes)).toBe(text);
    const wall = byName(m, text, "Wall B");
    const undone = run(m, command(wall.id));
    expect(rec(undone.elements[wall.id]!)[field]).toBeUndefined();
    expect(keptSetsCurrent(undone.elements[wall.id]!, undone.elements)).toBe(true);
    for (const keep of [false, true]) expect(refusal(undone, text, keep)).toMatch(new RegExp(`Wall B.*changed: ${field}`));
  });

  it.each(["groupId", "phaseCreated", "phaseDemolished", "constructionStageId"])("%s gone from a wall, a door or an object without property sets: stops and is named", (field) => {
    const m = ruled(Object.keys(objects), { [field]: "given" });
    for (const [name, { id }] of Object.entries(objects)) expect(refusal(without(m, m.elements[id]!, field), text, true)).toMatch(new RegExp(`${name}.*changed: ${field}`));
  });

  it("on an object an older version read otherwise: stops and is named, and isn't called moved", () => {
    const m = ruled(["Wall B"], { phaseDemolished: "phase-new" });
    const wall = byName(m, text, "Wall B");
    const older = as(m, wall, { phaseDemolished: undefined, mark: "Old" });
    const said = refusal(older, text, true);
    expect(said).toMatch(/Wall B.*differs from the file in: .*phaseDemolished.*apart from phaseDemolished it is as it was imported/);
    expect(said).not.toContain("no longer as it was imported");
  });
});

describe("an object without property sets, up to a rounding away from where the file has it", () => {
  const text = scene("mm", (t) => {
    t.wall("Level 1", "Plain wall", [0, 20000], 4000, 200, 3000);
  });
  const now = imported(text);
  const put = (m: ModelState, el: BimElement, fields: object): ModelState => ({ ...m, elements: { ...m.elements, [el.id]: { ...el, ...fields } as BimElement } });
  const nudge = (m: ModelState, el: BimElement, x: number): ModelState => run(m, { type: "move_elements", ids: [el.id], delta: { x, y: 0 } });
  /** A wall whose two ends were rounded apart from each other, in every field that has them. */
  const ends = (wall: BimElement, x: number): object => {
    const off = (v: unknown, by: number): object => ({ ...(v as Vec2), x: (v as Vec2).x + by });
    const { start, end, placement } = rec(wall);
    const line = placement as Rec | undefined;
    return { start: off(start, x), end: off(end, -x), ...(line?.start && line.end ? { placement: { ...line, start: off(line.start, x), end: off(line.end, -x) } } : {}) };
  };
  const table = byName(now, text, "Table");
  const plain = byName(now, text, "Plain wall");
  const door = doorOf(now, text);

  it.each([
    ["Table", nudge(now, table, 0.05)],
    ["Plain wall", nudge(now, plain, 0.05)],
    ["Plain wall", put(now, plain, ends(plain, 0.05))],
    ["door", put(now, door, { offset: door.offset + 0.05 })],
  ] as [string, ModelState][])("%s: needs the option, then keeps the file's place and is named", (name, m) => {
    for (const el of [table, plain, door]) expect(rec(el).provenance?.ifcSetsOf).toBeUndefined();
    expect(refusal(m, text)).toMatch(/1 difference from the original file can't be told from an edit/);
    const { bytes, report } = back(m, text, true);
    expect(textOfBytes(bytes)).toBe(text);
    expect(report.moved).toEqual([]);
    expect(report.keptOriginal).toEqual([expect.stringMatching(/within 0.1 mm of the file's place/)]);
    if (name !== "door") expect(report.keptOriginal[0]).toContain(`"${name}"`);
  });

  it("several objects that far off: the option keeps the file as it is", () => {
    const off = put(nudge(now, table, 0.05), plain, ends(plain, -0.05));
    expect(textOfBytes(back(off, text, true).bytes)).toBe(text);
  });

  it("a door that near goes with its moved wall, and one a thousandth off needs no option", () => {
    const wall = byName(now, text, "Wall A");
    const moved = nudge(now, wall, 100);
    const held = moved.elements[door.id]!;
    const r = back(put(moved, held, { offset: door.offset + 0.05 }), text, true).report;
    expect(r.keptOriginal).toHaveLength(1);
    expect(r.moved).toEqual(back(moved, text).report.moved);
    expect(back(put(moved, held, { offset: door.offset + 0.001 }), text).report.keptOriginal).toEqual([]);
  });

  it.each([["without", "Plain wall"], ["with", "Kept wall"]])("exactly 0.1 mm, %s property sets: the option keeps the file's place, whatever the numbers are", (_sets, name) => {
    // 0.1 - 0 is 0.1, and 6000.1 - 6000 a little more.
    const grid = scene("mm", (t) => {
      const wall = t.wall("Level 1", name, [0, 20000], 6000, 200, 3000);
      if (name === "Kept wall") t.pset("Pset_Kept", [wall], { Kind: "x" });
    });
    const m = imported(grid);
    const wall = byName(m, grid, name);
    if (wall.kind !== "wall") throw new Error("not a wall");
    expect([wall.start.x, wall.end.x]).toEqual([0, 6000]);
    const at = (x0: number, x1: number): ModelState => {
      const line = { start: { ...wall.start, x: x0 }, end: { ...wall.end, x: x1 } };
      const fields = { ...line, ...(wall.placement?.kind === "line" ? { placement: { ...wall.placement, ...line } } : {}) };
      // One with property sets has the mark an older importer gave it there.
      return name === "Kept wall" ? as(m, wall, fields) : put(m, wall, fields);
    };
    for (const off of [at(0.1, 6000.1), at(0, 6000.1), at(0.1, 6000)]) {
      expect(refusal(off, grid)).toMatch(/1 difference from the original file can't be told from an edit/);
      const { bytes, report } = back(off, grid, true);
      expect(textOfBytes(bytes)).toBe(grid);
      expect(report.moved).toEqual([]);
      expect(report.keptOriginal).toEqual([expect.stringContaining(name)]);
    }
  });

  it("further than that it is a move, and an object with property sets moved that little is one too", () => {
    expect(back(nudge(now, table, 0.2), text).report.moved.map((o) => o.name)).toEqual(["Table"]);
    const wall = byName(now, text, "Wall B");
    expect(back(nudge(now, wall, 0.05), text).report.moved.map((o) => o.name)).toEqual(["Wall B"]);
  });
});

describe("a wall with doors, marked before marks held the margins cut around them", () => {
  // Its doors stand in holes 100 mm wider than they are, so the import gives them margins.
  const plain = scene("mm", (t, _k, ids) => t.pset("Pset_Door", [ids.door!, ids.door2!], { Kind: "x" }));
  const text = plain.replace(/,900\.,400\.\)/g, ",1000.,400.)");
  const START = OPENING_CUT_KEYS.start;
  const now = imported(text);
  const wall = byName(now, text, "Wall A");
  const door = doorOf(now, text);
  /** The model with the wall's mark in the older form, which fits `el` as the wall. */
  const older = (m: ModelState, el: BimElement = m.elements[wall.id]!): ModelState => {
    const cuts = hostedCuts(m.elements, wall.id).map((cut) => ({ ...(cut as object), cut: undefined }));
    return { ...m, elements: { ...m.elements, [wall.id]: { ...el, provenance: { ...rec(el).provenance, ifcSetsOf: keptSetsFingerprint(el, cuts) } } as unknown as BimElement } };
  };
  const saved = older(now);
  const margin = (m: ModelState, start: number | null): ModelState => run(m, { type: "set_element_values", elementIds: [door.id], values: { [START]: start } });
  /** The wall as an older importer read it: the file gives it another mark now. */
  const readOtherwise = older(now, { ...wall, mark: "Old" } as BimElement);

  it("untouched: the same bytes, without the option", () => {
    expect(text).not.toBe(plain);
    expect(rec(door).values).toMatchObject({ [START]: 50 });
    expect(keptSetsCurrent(saved.elements[wall.id]!, saved.elements)).toBe(false);
    const { bytes, report } = back(saved, text);
    expect(textOfBytes(bytes)).toBe(text);
    expect(report).toEqual(back(now, text).report);
  });

  it("untouched, and read otherwise now: needs the option, then the same bytes", () => {
    expect(refusal(readOtherwise, text)).toMatch(/Wall A.*untouched here, but differs from the file in: mark/);
    expect(textOfBytes(back(readOtherwise, text, true).bytes)).toBe(text);
  });

  it.each([["set", 120], ["cleared", null]])("a margin %s since: stops and names the door, with the option too", (_how, start) => {
    for (const m of [saved, readOtherwise]) for (const keep of [false, true]) expect(refusal(margin(m, start), text, keep)).toMatch(/IfcDoor.*(changed|differs from the file in): .*opening\.cut_start_mm/);
    // The wall that reads as it did isn't blamed for it.
    expect(refusal(margin(saved, start), text)).not.toContain("Wall A");
    // Nor does an older mark show that a wall read otherwise is untouched then.
    expect(refusal(margin(readOtherwise, start), text, true)).toMatch(/Wall A.*no longer as it was imported/);
  });

  it("moved, or a door slid: written as with today's mark", () => {
    const edits: object[] = [{ type: "move_elements", ids: [wall.id], delta: { x: 0, y: -700 } }, { type: "move_elements", ids: [door.id], delta: { x: 250, y: 0 } }];
    for (const edit of edits) {
      const [was, today] = [back(run(saved, edit), text), back(run(now, edit), text)];
      expect(was.report.moved.length).toBeGreaterThan(0);
      expect(textOfBytes(was.bytes)).toBe(textOfBytes(today.bytes));
      expect(was.report).toEqual(today.report);
    }
    expect(refusal(run(readOtherwise, edits[0]!), text, true)).toMatch(/Wall A.*no longer as it was imported/);
  });
});

describe("a construction stage of the model's own", () => {
  const text = scene();
  const m = run(imported(text), { type: "add_construction_stage", stageId: "shell", name: "Shell" });

  it("isn't written, and the report says so, though an export with the work schedule writes it", () => {
    const { bytes, report } = back(m, text);
    expect(textOfBytes(bytes)).toBe(text);
    expect(report.notIncluded).toEqual({ construction_stage: 1 });
    expect(report.warnings.join("\n")).toMatch(/Not in the file, as in an ordinary IFC export: 1 construction stage\.\nOnly an export that asks for the work schedule writes construction stages/);
    const ordinary = { model: m, project: { id: m.modelId, name: "Stages" }, timeStamp: "2026-01-01T00:00:00Z" };
    expect([exportIfc(ordinary).text, exportIfc({ ...ordinary, include4d: true }).text].map((t) => t.includes("=IFCTASK("))).toEqual([false, true]);
  });

  it("with an imported object put in it: stops and names the object", () => {
    const wall = byName(m, text, "Wall B");
    const staged = run(m, { type: "set_construction_stage", elementIds: [wall.id], stageId: "shell" });
    for (const keep of [false, true]) expect(refusal(staged, text, keep)).toMatch(/Wall B.*changed: constructionStageId/);
  });
});

describe("a wall another edit reaches, or with a recess", () => {
  /** A recess the file cuts in Wall B, small enough for the import to leave out, and a wall joined to the start of Wall A. */
  const text = scene("mm", (t, _k, ids) => {
    t.wall("Level 1", "Neighbour", [0, 0], 4000, 200, 3000, -90);
    const box = t.body([t.extrude(t.rect(300, 100), 300)]);
    const at = t.place(t.storeyPlacements.get("Level 1") ?? null, t.axis3([1000, 9466, 1000]));
    const recess = t.add("IFCOPENINGELEMENT", `${t.guid()},$,'Recess',$,$,#${at},#${box},$,.RECESS.`);
    t.add("IFCRELVOIDSELEMENT", `${t.guid()},$,$,$,#${ids.b},#${recess}`);
  });
  const m = imported(text);
  const wall = byName(m, text, "Wall A");
  const free = byName(m, text, "Wall B");
  const cuts = [{ id: "r1", kind: "recess", face: "left", fromMm: 500, toMm: 900, bottomMm: 300, topMm: 900, depthMm: 60 }];
  const recessed = (el: BimElement): ModelState => ({ ...m, elements: { ...m.elements, [el.id]: { ...el, cuts } as unknown as BimElement } });

  it("stretched by its neighbour's move, with a door that stayed in place: stops for the wall, not for the door", () => {
    const moved = run(m, { type: "move_elements", ids: [byName(m, text, "Neighbour").id], delta: { x: -300, y: 0 } });
    const door = moved.elements[doorOf(m, text).id];
    expect(rec(moved.elements[wall.id]!).start).toMatchObject({ x: -300 });
    // The same place in plan, so another distance from the wall's new start.
    expect(door).toMatchObject({ offset: doorOf(m, text).offset + 300 });
    for (const keep of [false, true]) {
      const said = refusal(moved, text, keep);
      expect(said).toMatch(/Wall A.*changed: start/);
      expect(said).not.toContain("IfcDoor");
    }
  });

  it("a recess the model added to an imported wall: stops and names it, moved or not", () => {
    for (const x of [recessed(free), run(recessed(free), { type: "move_elements", ids: [free.id], delta: { x: 100, y: 0 } })]) {
      for (const keep of [false, true]) expect(refusal(x, text, keep)).toMatch(/Wall B.*changed: .*cuts/);
    }
  });

  it("a recess made with set_wall_cut: stops and names only that wall, and goes through once it is removed", () => {
    const { id: cutId, ...cut } = cuts[0]!;
    const set = (x: ModelState, el: BimElement, value: object | null): ModelState => run(x, { type: "set_wall_cut", wallId: el.id, cutId, cut: value });
    for (const [el, name, other] of [[free, "Wall B", "Wall A"], [wall, "Wall A", "Wall B"]] as const) {
      const made = set(m, el, { ...cut, fromMm: 100, toMm: 400 });
      expect(rec(made.elements[el.id]!).cuts).toEqual([{ ...cut, id: cutId, fromMm: 100, toMm: 400 }]);
      for (const keep of [false, true]) {
        const said = refusal(made, text, keep);
        expect(said).toMatch(new RegExp(`"${name}" \\(${String(rec(el).provenance?.ifcGlobalId)}\\): changed: cuts$`, "m"));
        expect(said).not.toContain(other);
        expect(textOfBytes(back(set(made, el, null), text, keep).bytes)).toBe(text);
      }
    }
    // Another edit still goes out after the recess is gone, and nothing else with it.
    const moved = run(set(m, free, cut), { type: "move_elements", ids: [free.id], delta: { x: 100, y: 0 } });
    expect(refusal(moved, text)).toMatch(/Wall B.*changed: .*cuts/);
    expect(went(text, textOfBytes(back(set(moved, free, null), text).bytes))).toEqual({ "Wall B": [100, 0, 0, 0, 0], Recess: [100, 0, 0, 0, 0] });
  });

  it("a wall of the model's own with a recess: stops and names it", () => {
    const { provenance: _from, ...own } = rec(free);
    expect(refusal({ ...m, elements: { ...m.elements, mine: { ...own, id: "mine", mark: "Own", cuts } as unknown as BimElement } }, text, true)).toMatch(/"Own" \(mine\): in the model, but not in the file/);
  });

  it("a recess the file has goes along with its wall", () => {
    expect(rec(free).cuts).toBeUndefined();
    expect(textOfBytes(back(m, text).bytes)).toBe(text);
    const moved = run(m, { type: "move_elements", ids: [free.id], delta: { x: 100, y: 0 } });
    expect(went(text, textOfBytes(back(moved, text).bytes))).toEqual({ "Wall B": [100, 0, 0, 0, 0], Recess: [100, 0, 0, 0, 0] });
  });
});
