/**
 * @jest-environment node
 *
 * `exportIfcOntoBase`: a material the file no longer leads to, and an original whose objects were raised after the import.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { executeCommand, landImport, withUpgradePolicy, type BimElement, type Command, type ModelState } from "@permitzip/bim-kernel";
import { IfcBaseRefusal, exportIfcOntoBase, importIfc, type IfcBaseExportResult } from "../src";
import type { BasePlacement } from "../src/base-moves";
import { bytesOfText, textOfBytes } from "../src/step-patch";
import { hostedCuts, keptSetsCurrent, keptSetsFingerprint } from "../../bim-kernel/src/import/kept-sets";
import { names, scene } from "./base-fixtures";
import { IfcText, hostModel } from "./i9-fixtures";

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
