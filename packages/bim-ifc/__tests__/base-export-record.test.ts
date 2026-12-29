/**
 * @jest-environment node
 *
 * `exportIfcOntoBase` for a model whose import left its record: the file by its digest, the link's place, what changed
 * since against what was there before, and that a record the model or the file doesn't bear out counts for nothing.
 * Every file here is made up.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, gatedRecordFeatures, hostedOpenings, importFingerprint, planIfcImport, type BimElement, type Command, type ModelState } from "@permitzip/bim-kernel";
import { runScript, sliceModel } from "@permitzip/bim-script";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { IfcBaseRefusal, exportIfc, exportIfcOntoBase, readIfcSource, type BasePlacement, type IfcBaseExportResult } from "../src";
import { bytesOfText, textOfBytes } from "../src/step-patch";
import { Log } from "../../bim-kernel/__tests__/a13a-fixtures";
import { hostedCuts, keptSetsFingerprint, withoutGroupPhasesAndStage } from "../../bim-kernel/src/import/kept-sets";
import rooftopUnit from "../../bim-script/examples/rooftop-unit";
import { LINK, names, scene, went } from "./base-fixtures";
import { IfcText, hostModel } from "./i9-fixtures";
import { all, coloured, importInto, run, sha384 } from "./record-fixtures";
import { segment, start } from "./revit-mep-fixtures";

beforeAll(() => installFirstPartyAddOns());

type Rec = Record<string, unknown> & { readonly id: string; readonly kind: string; readonly entry?: Record<string, unknown>; readonly values?: Record<string, unknown>; readonly provenance?: Record<string, unknown> };
const rec = (el: BimElement | undefined): Rec => el as unknown as Rec;
const as = (el: object): BimElement => el as unknown as BimElement;
const cmd = (c: object): Command => c as Command;
const saved = (m: ModelState): ModelState => JSON.parse(JSON.stringify(m)) as ModelState;
const patched = (m: ModelState, id: string, fields: object): ModelState => ({ ...m, elements: { ...m.elements, [id]: as({ ...m.elements[id], ...fields }) } });

interface Options { readonly keep?: boolean; readonly placement?: BasePlacement }
const back = (m: ModelState, text: string, { keep, placement }: Options = {}): IfcBaseExportResult =>
  exportIfcOntoBase({ model: saved(m), base: bytesOfText(text), ...(placement ? { placement } : {}), ...(keep ? { keepOriginal: true } : {}) });
const textFrom = (r: IfcBaseExportResult): string => textOfBytes(r.bytes);
const said = (r: IfcBaseExportResult): string => r.report.warnings.join("\n");
function refusal(m: ModelState, text: string, options?: Options): string {
  try {
    back(m, text, options);
  } catch (err) {
    if (err instanceof IfcBaseRefusal) return [err.message, ...err.objects.map((o) => `${o.object}: ${o.why}`)].join("\n");
    throw err;
  }
  throw new Error("the export went through");
}

const byName = (m: ModelState, text: string, name: string): BimElement => {
  const id = names(text).get(name);
  const el = Object.values(m.elements).find((e) => rec(e).provenance?.ifcGlobalId === id && id !== undefined);
  if (!el) throw new Error(`no ${name}`);
  return el;
};
const move = (m: ModelState, el: BimElement, x: number, y: number): ModelState => run(m, { type: "move_elements", ids: [el.id], delta: { x, y } });
const rename = (levelId: string, name: string, more: object = {}): Command => cmd({ type: "update_level", levelId, name, ...more });
const entryNamed = (m: ModelState, name: string): Rec => {
  const el = Object.values(m.elements).find((e) => e.kind === "service_catalog" && rec(e).entry?.name === name);
  if (!el) throw new Error(`no ${name}`);
  return rec(el);
};
const recoloured = (m: ModelState, name: string, color = "#010203"): ModelState => {
  const el = entryNamed(m, name);
  return patched(m, el.id, { entry: { ...el.entry, color } });
};
const tables = (...list: readonly string[]): string => {
  const t = IfcText.start();
  t.storey("Level 1", 0);
  for (const [name, x] of list.map((n, i) => [n, i * 4000] as const)) t.product("Level 1", "IFCFURNISHINGELEMENT", name, [x, 0, 0], t.body([t.extrude(t.rect(900, 600), 750)]));
  return t.text();
};
const madeLevel = (m: ModelState): string => Object.values(m.elements).find((e) => e.kind === "level" && e.id.startsWith("imp."))?.id ?? "";
const TWO = () => hostModel([{ id: "L1", name: "Level 1", elevationMm: 0 }, { id: "L2", name: "Level 2", elevationMm: 3500 }]);
/** The same model without the record, to show what it changes. */
const bare = (m: ModelState): ModelState => ({ ...m, elements: Object.fromEntries(Object.entries(m.elements).filter(([, el]) => String(el.kind) !== "ifc_import")) });

/** The record's fingerprints with one more: of something the import made then that this version doesn't make. */
const alsoMade = (m: ModelState, el: BimElement): ModelState => {
  const stored = Object.values(m.elements).find((e) => String(e.kind) === "ifc_import");
  if (!stored) throw new Error("no record");
  const elements = { ...m.elements, [el.id]: el };
  return { ...m, elements: { ...elements, [stored.id]: as({ ...stored, made: { ...(rec(stored).made as object), [el.id]: importFingerprint(el, elements) } }) } };
};

/** An importer that left the marks of its own reading: `change` gives what it made of each record. */
const reading = (change: (e: Rec) => object) => (m: ModelState): ModelState => {
  const elements = Object.fromEntries(Object.values(m.elements).map((el) => [el.id, as(change(rec(el)))]));
  return { ...m, elements: Object.fromEntries(Object.values(elements).map((el) => {
    const p = rec(el).provenance;
    return [el.id, p?.ifcSetsOf ? as({ ...el, provenance: { ...p, ifcSetsOf: keptSetsFingerprint(withoutGroupPhasesAndStage(el), hostedCuts(elements, el.id)) } }) : el];
  })) };
};

describe("the file", () => {
  const text = scene();
  it("another one stops by its digest, with --keep-original too, and both digests are given", () => {
    const { model } = importInto(hostModel(), text);
    const again = text.replace("ISO-10303-21;", "ISO-10303-21;\n");
    for (const keep of [false, true]) {
      const words = refusal(model, again, { keep });
      expect(words).toContain(sha384(text));
      expect(words).toContain(sha384(again));
      expect(words).toContain("--keep-original doesn't change this");
      expect(words).toContain("or export without --base");
    }
    // Without the record nothing shows it.
    expect(textFrom(back(bare(model), again))).toBe(again);
  });

  it.each<[string, object]>([
    ["no schema", { file: { digest: sha384(text) } }],
    ["a saved material with no data", { met: [{ id: "etype:material:PROJECT.BRICK", kind: "service_catalog", entry: { type: "material", id: "project.brick" } }] }],
    ["an empty layer set", { met: [{ id: "etype:layer_set:PROJECT.BRICK", kind: "service_catalog", entry: { type: "material_layer_set", id: "project.brick", layers: [] } }] }],
    ["a phase that isn't text", { phase: 3 }],
    ["copies that aren't a list", { met: "x" }],
    ["a level without a height", { met: [{ id: "L1", kind: "level", name: "Level 1" }] }],
    ["no digest", { file: { schema: "IFC4" } }],
    ["another version of the link", { provenance: { ifcReferenceId: "ref", source: "ver-v2" } }],
  ])("a damaged record counts as none, its digest too (%s), and the report says so", (_what, fields) => {
    const { model, stored } = importInto(hostModel(), text);
    const m = patched(model, stored.id, fields);
    for (const file of [text, text.replace("ISO-10303-21;", "ISO-10303-21;\n")]) {
      const [r, without] = [back(m, file), back(bare(model), file)];
      expect(textFrom(r)).toBe(file);
      expect(r.report.warnings[0]).toMatch(/^The model's record of this import is damaged, or of another version/);
      expect({ ...r.report, warnings: r.report.warnings.slice(1) }).toEqual(without.report);
    }
    const edited = patched(m, "L1", { elevationMm: 500 });
    expect(refusal(edited, text)).toContain("The model's record of this import is damaged");
  });

  it("the right one goes through, whatever the import kept of itself", () => {
    const { model } = importInto(hostModel(), text);
    const r = back(model, text);
    expect(textFrom(r)).toBe(text);
    expect(r.report).toEqual({ ...back(bare(model), text).report, sameFile: true });
  });
});

describe("the link's place", () => {
  const text = scene();
  const { model } = importInto(hostModel(), text, "v1", LINK);
  it("comes from the record, and the report names it", () => {
    expect(refusal(bare(model), text)).toContain("--base-placement");
    const r = back(move(model, byName(model, text, "Table"), 500, 0), text);
    expect(Object.keys(went(text, textFrom(r)))).toEqual(["Table"]);
    expect(said(r)).toContain("The link sat at 12.3456,-7.0123,0,30 (x, y, z in metres, then degrees) when the file was imported");
    expect(textFrom(r)).toBe(textFrom(back(move(bare(model), byName(model, text, "Table"), 500, 0), text, { placement: LINK })));
  });

  it("the same one given is fine; another one stops and names the kept one", () => {
    expect(textFrom(back(model, text, { placement: { ...LINK, dx: LINK.dx + 0.2, rotationDeg: LINK.rotationDeg - 360 } }))).toBe(text);
    for (const other of [{ ...LINK, dx: LINK.dx + 2 }, { ...LINK, rotationDeg: 30.01 }, { ...LINK, dz: 100 }]) expect(refusal(model, text, { placement: other })).toContain("where the link sat: 12.3456,-7.0123,0,30");
    const flat = importInto(hostModel(), text).model;
    expect(refusal(flat, text, { placement: LINK })).toContain("where the link sat: 0,0,0,0");
  });

  it("every object moved by one shift isn't taken for a moved link", () => {
    const plain = tables("One", "Two");
    const m = importInto(hostModel(), plain).model;
    const moved = move(move(m, byName(m, plain, "One"), 300, 0), byName(m, plain, "Two"), 300, 0);
    expect(refusal(bare(moved), plain)).toContain("--base-placement");
    expect(went(plain, textFrom(back(moved, plain)))).toEqual({ One: [300, 0, 0, 0, 0], Two: [300, 0, 0, 0, 0] });
  });
});

describe("levels changed since", () => {
  const text = scene();
  it.each<[string, Command[]]>([
    ["two that swapped names", [rename("L1", "x"), rename("L2", "Level 1"), rename("L1", "Level 2")]],
    ["one renamed, and a new one given its old name", [rename("L1", "Ground"), cmd({ type: "create_level", levelId: "L9", name: "Level 1", elevationMm: 9000 })]],
    ["one renamed, with another of the model's a few centimetres off", [rename("L2", "Upper")]],
  ])("%s: the file comes back, and a moved table still goes alone", (_what, commands) => {
    const near = commands.length === 1 ? [{ id: "A9", name: "Mezzanine", elevationMm: 3480 }] : [];
    const m = run(importInto(hostModel([{ id: "L1", name: "Level 1", elevationMm: 0 }, ...near, { id: "L2", name: "Level 2", elevationMm: 3500 }]), text).model, ...commands);
    expect(refusal(bare(m), text)).not.toBe("");
    const r = back(m, text);
    expect(textFrom(r)).toBe(text);
    expect(said(r)).toMatch(/Edited in the model, and not in the new file: .*renamed since the import, from "Level/);
    expect(Object.keys(went(text, textFrom(back(move(m, byName(m, text, "Table"), 250, 0), text))))).toEqual(["Table"]);
  });

  it("a wall moved before its level was renamed goes, with property sets too", () => {
    const { model } = importInto(TWO(), text);
    const m = run(move(model, byName(model, text, "Wall B"), 0, 700), rename("L1", "Ground"));
    expect(refusal(bare(m), text)).not.toBe("");
    expect(Object.keys(went(text, textFrom(back(m, text))))).toContain("Wall B");
  });

  it("a wall moved after its level was renamed goes as well", () => {
    const { model } = importInto(TWO(), text);
    const m = run(model, rename("L1", "Ground"));
    expect(Object.keys(went(text, textFrom(back(move(m, byName(m, text, "Wall B"), 0, 700), text))))).toContain("Wall B");
  });

  it("no longer counted as a storey: goes through and is named", () => {
    const m = run(importInto(TWO(), text).model, cmd({ type: "update_level", levelId: "L1", buildingStory: false }));
    expect(said(back(m, text))).toContain('not in the new file: level "Level 1": no longer a building storey');
    expect(said(back(m, text))).toContain('Level "Level 1" is not a building storey; the file has it as a building storey');
  });

  it.each<[string, number]>([["a little", 1], ["under the height two levels count as one", 30], ["a lot", 120], ["down", -300]])("the model's own, with imported objects on it, raised or lowered %s: stops with the option too, and says from where to where", (_what, mm) => {
    const m = run(importInto(TWO(), text).model, cmd({ type: "update_level", levelId: "L1", elevationMm: mm }));
    for (const keep of [false, true]) expect(refusal(m, text, { keep })).toContain(`level "Level 1": ${mm > 0 ? "raised" : "lowered"} since the import, from 0 to ${mm} mm, with imported objects on it`);
  });

  it("one the import made, renamed or raised: stops with the option too, as without the record", () => {
    const { model } = importInto(hostModel(), text);
    for (const change of [{ name: "Upper" }, { elevationMm: 3620 }]) {
      const m = run(model, cmd({ type: "update_level", levelId: madeLevel(model), ...change }));
      for (const keep of [false, true]) for (const one of [m, bare(m)]) expect(refusal(one, text, { keep })).toMatch(/Level 2|Upper/);
    }
  });

  it("raised by less than two heights are told apart at: stops too, so that it doesn't go unnamed", () => {
    expect(refusal(patched(importInto(TWO(), text).model, "L1", { elevationMm: 0.05 }), text, { keep: true })).toContain("raised since the import, from 0 to 0.05 mm");
  });

  it("raised and put back is no edit", () => {
    const m = run(importInto(TWO(), text).model, ...[900, 0].map((elevationMm) => cmd({ type: "update_level", levelId: "L1", elevationMm })));
    expect(said(back(m, text))).not.toContain("Edited in the model");
  });

  it("one the import had nothing on may be raised", () => {
    const m = importInto(hostModel([{ id: "L1", name: "Level 1", elevationMm: 0 }, { id: "R", name: "Roof", elevationMm: 9000 }]), text).model;
    expect(textFrom(back(run(m, cmd({ type: "update_level", levelId: "R", elevationMm: 9500 })), text))).toBe(text);
    expect(said(back(run(m, cmd({ type: "update_level", levelId: "R", elevationMm: 9500 })), text))).toContain('not in the new file: level "Roof": raised since the import, from 9000 to 9500 mm');
    const { R: _gone, ...rest } = m.elements as Record<string, BimElement>;
    expect(said(back({ ...m, elements: rest }, text))).toContain('level "Roof": deleted since the import');
  });
});

describe("materials, layer sets and types", () => {
  const text = coloured();
  it("the import made, edited: need the option, and are named as edited", () => {
    const m = recoloured(importInto(hostModel(), text).model, "Brick");
    const words = refusal(m, text);
    expect(words).toMatch(/1 difference from the original file can't be written .*: 1 edited since the import\. .*add --keep-original/);
    expect(words).toContain('material "Brick": edited since the import: differs in color');
    const r = back(m, text, { keep: true });
    expect(textFrom(r)).toBe(text);
    expect(said(r)).toContain('Edited in the model, and not in the new file: material "Brick": differs in color.');
    expect(said(r)).not.toContain("so any edit to it");
    expect(r.report.keptOriginal).toEqual(['material "Brick": edited in the model, and not in the new file: differs in color']);
  });

  it("never treats a later material edit as original when two copies claim the same id", () => {
    const host = run(hostModel(), cmd({ type: "save_catalog_entry", entry: { type: "material", id: "project.brick", name: "Brick", color: "#222222" } }));
    const { model, read, stored } = importInto(host, text);
    const edited = recoloured(model, "Brick");
    const brick = entryNamed(edited, "Brick");
    const prior = read.met?.find(el => el.id === brick.id);
    if (!prior) throw new Error("missing copy of Brick");
    const after = { ...prior, entry: brick.entry };
    const without = back(bare(edited), text, { keep: true });
    for (const met of [[...(read.met ?? []), after], [after, ...(read.met ?? [])]]) {
      const changed = patched(edited, stored.id, { met });
      const withDuplicate = back(changed, text, { keep: true });
      expect(withDuplicate.report.warnings[0]).toMatch(/record of this import is damaged/);
      expect({ ...withDuplicate.report, warnings: withDuplicate.report.warnings.slice(1) }).toEqual(without.report);
    }
  });

  it("the model had and the import used: as they were go through, edited since need the option", () => {
    const host = importInto(hostModel(), text, "old").model;
    const own = { ...bare(host), elements: Object.fromEntries(Object.entries(bare(host).elements).filter(([id]) => !id.startsWith("imp.old."))) };
    const { model, read } = importInto(own, text);
    expect((read.met ?? []).some((el) => el.kind === "service_catalog")).toBe(true);
    expect(textFrom(back(model, text))).toBe(text);
    const edited = recoloured(model, "Block");
    expect(refusal(edited, text)).toContain('material "Block": edited since the import: differs in color');
    expect(textFrom(back(edited, text, { keep: true }))).toBe(text);
  });

  it("one the model had, used only through a layer set the import made: the same", () => {
    const host = run(hostModel(), cmd({ type: "save_catalog_entry", entry: { type: "material", id: "project.brick", name: "Brick", color: "#222222" } }));
    const { model } = importInto(host, text);
    const set = entryNamed(model, "Brick wall");
    expect(JSON.stringify(set.entry)).toContain('"project.brick"');
    expect(textFrom(back(model, text))).toBe(text);
    const edited = recoloured(model, "Brick");
    expect(refusal(edited, text)).toContain('material "Brick": edited since the import: differs in color');
    expect(textFrom(back(edited, text, { keep: true }))).toBe(text);
  });

  it("not edited, though this version reads them otherwise: go through and are named; edited as well, they need the option", () => {
    const older = reading((e) => (e.kind === "service_catalog" && e.entry?.name === "Concrete" ? { ...e, entry: { ...e.entry, color: "#777777" } } : e));
    const { model } = importInto(hostModel(), text, "v1", undefined, {}, older);
    expect(refusal(bare(model), text)).toContain("--keep-original");
    const r = back(model, text);
    expect(textFrom(r)).toBe(text);
    expect(said(r)).toMatch(/Not edited since the import, but this version of MutinyBIM reads it otherwise: material "Concrete"/);
    expect(refusal(recoloured(model, "Concrete"), text)).toContain('material "Concrete": edited since the import');
  });

  it("one the model had, deleted since though the import used it: stops with the option too", () => {
    const host = run(hostModel(), cmd({ type: "save_catalog_entry", entry: { type: "material", id: "project.brick", name: "Brick", color: "#222222" } }));
    const { model } = importInto(host, text);
    const { [entryNamed(model, "Brick").id]: _gone, ...rest } = model.elements;
    const m: ModelState = { ...model, elements: rest };
    for (const keep of [false, true]) expect(refusal(m, text, { keep })).toContain('material "Brick": the import used it, and it was deleted since');
  });

  it("a material of the model's own with the id of the layer set the import made: neither is taken for the other", () => {
    const host = run(hostModel(), cmd({ type: "save_catalog_entry", entry: { type: "material", id: "project.brick_wall", name: "Mine", color: "#222222" } }));
    const { model, read } = importInto(host, text);
    expect((read.met ?? []).filter((el) => el.kind === "service_catalog")).toEqual([]);
    const { [entryNamed(model, "Mine").id]: _mine, ...rest } = model.elements;
    for (const changed of [model, recoloured(model, "Mine"), { ...model, elements: rest }]) for (const m of [changed, bare(changed)]) expect(textFrom(back(m, text))).toBe(text);
    const set = entryNamed(model, "Brick wall");
    const edited = patched(model, set.id, { entry: { ...set.entry, name: "Other" } });
    expect(refusal(edited, text)).toContain('"Other": edited since the import: differs in name');
    expect(refusal(bare(edited), text)).toMatch(/"Other".*differs in: name/);
  });

  it("one the model had that a column's own text names: the import used it, so an edit to it is named", () => {
    const posts = scene("mm", (t) => {
      const post = t.product("Level 1", "IFCCOLUMN", "Post", [6000, 1000, 0], t.body([t.extrude(t.rect(300, 300), 3000)]), ".COLUMN.");
      t.add("IFCRELASSOCIATESMATERIAL", `${t.guid()},$,$,$,(#${post}),#${t.add("IFCMATERIAL", "'project.mine',$,$")}`);
    });
    const host = run(hostModel(), cmd({ type: "save_catalog_entry", entry: { type: "material", id: "project.mine", name: "Mine", color: "#222222" } }));
    const { model } = importInto(host, posts);
    const edited = recoloured(model, "Mine");
    // Without the record an edit can't be told, so the report names the material whether it was edited or not.
    for (const m of [model, bare(model), bare(edited)]) {
      const r = back(m, posts);
      expect(textFrom(r)).toBe(posts);
      expect(said(r)).toContain(`Imported objects use 1 material or layer set of the model's own that wasn't compared with the file: material "Mine". An edit to it isn't in the file.`);
    }
    expect(refusal(edited, posts)).toContain('material "Mine": edited since the import: differs in color');
    expect(textFrom(back(edited, posts, { keep: true }))).toBe(posts);
    // An ordinary name shows none of the model's own.
    const plain = posts.replace("'project.mine'", "'Mine'");
    const unnamed = back(recoloured(importInto(host, plain).model, "Mine"), plain);
    expect(textFrom(unnamed)).toBe(plain);
    expect(said(unnamed)).not.toContain("compared with the file");
    // One made after the import, which the column shows from then on.
    const later = run(importInto(hostModel(), posts).model, cmd({ type: "save_catalog_entry", entry: { type: "material", id: "project.mine", name: "Mine", color: "#222222" } }));
    expect(refusal(later, posts)).toMatch(/1 either edited or read differently[^]*material "Mine": imported objects use it, and reading this file again doesn't lead to it/);
    expect(textFrom(back(later, posts, { keep: true }))).toBe(posts);
  });

  it("one the model had whose name the file only asked for, used now by an edited layer set: an edit to it is named too", () => {
    const host = run(hostModel(), ...[["project.block_2", "Block two"], ["project.brick_7", "Brick"]].map(([id, name]) => cmd({ type: "save_catalog_entry", entry: { type: "material", id, name, color: "#222222" } })));
    const { model, read } = importInto(host, text);
    const two = entryNamed(model, "Block two");
    expect((read.met ?? []).map((el) => el.id)).toContain(two.id);
    const set = entryNamed(model, "Brick wall");
    const [first, ...others] = set.entry?.layers as object[];
    const layers = [{ ...first, materialId: "project.block_2" }, ...others];
    const uses = patched(model, set.id, { entry: { ...set.entry, layers } });
    // As it was, it isn't called edited.
    expect(back(uses, text, { keep: true }).report.keptOriginal).toEqual([expect.stringContaining('"Brick wall": edited in the model')]);
    const both = recoloured(uses, "Block two");
    expect(refusal(both, text)).toContain('material "Block two": edited since the import: differs in color');
    const r = back(both, text, { keep: true });
    expect(textFrom(r)).toBe(text);
    expect(r.report.keptOriginal).toContain('material "Block two": edited in the model, and not in the new file: differs in color');
  });

  it("one this version doesn't make any more: not taken for an edit, and an edit to it is", () => {
    const { model } = importInto(hostModel(), text);
    const now = entryNamed(model, "Concrete");
    const old = as({ ...now, id: "etype:material:PROJECT.OLD", entry: { ...now.entry, id: "project.old", name: "Old concrete" } });
    const wall = rec(byName(model, text, "Wall B"));
    const m = patched(alsoMade(model, old), wall.id, { values: { ...wall.values, "material.id": "project.old" } });
    // The wall itself was given it by hand here, so it is the one that stops.
    expect(refusal(m, text, { keep: true })).toContain('"Wall B"');
    const untouched = patched(m, wall.id, { provenance: { ...wall.provenance, ifcSetsOf: undefined } });
    const same = alsoMade(untouched, as(rec(untouched.elements[wall.id])));
    expect(refusal(same, text)).not.toContain("Old concrete");
    const edited = patched(same, old.id, { entry: { ...rec(old).entry, color: "#123456" } });
    expect(refusal(edited, text)).toContain('material "Old concrete": edited since the import');
  });

  it("a type nobody edited that this version reads otherwise, or doesn't make any more: goes through; edited, it needs the option", () => {
    const typed = scene("mm", (t, _k, ids) => t.type("IFCAIRTERMINALTYPE", "Diffuser type", [ids.diffuser ?? 0]));
    const older = reading((e) => (e.kind === "part_type" ? { ...e, definition: { ...(e.definition as object), description: "Old" } } : e));
    const { model } = importInto(hostModel(), typed, "v1", undefined, {}, older);
    const type = Object.values(model.elements).find((e) => e.kind === "part_type");
    if (!type) throw new Error("no type");
    expect(refusal(bare(model), typed)).toContain("--keep-original");
    const r = back(model, typed);
    expect(textFrom(r)).toBe(typed);
    expect(said(r)).toMatch(/Not edited since the import, but this version/);
    expect(refusal(patched(model, type.id, { definition: { ...(rec(type).definition as object), name: "Mine" } }), typed)).toContain("edited since the import: differs in definition");
    // The fingerprint leaves the partition out, so it can't show that nobody changed it.
    expect(refusal(patched(model, type.id, { partition: { level: "Level 1", zone: "Z1", discipline: "mechanical" } }), typed)).toContain("--keep-original");
    const extra = as({ ...type, id: "imp.v1.old-type" });
    expect(refusal(bare(alsoMade(model, extra)), typed)).toContain("reading this file again doesn't give this object");
    expect(textFrom(back(alsoMade(model, extra), typed))).toBe(typed);
  });

  it("one added since under a name the file uses changes nothing", () => {
    const { model } = importInto(hostModel(), text);
    const m = run(model, cmd({ type: "save_catalog_entry", entry: { type: "material", id: "project.brick_9", name: "Brick", color: "#a6a6a6" } }));
    expect(textFrom(back(m, text))).toBe(text);
  });
});

describe("objects", () => {
  const text = scene();
  const less = reading((e) => (e.kind === "component" ? { ...e, values: { ...e.values, extra: 1 } } : e));
  it("without property sets, untouched, that read differently now: like one with a mark they need the option", () => {
    const { model } = importInto(hostModel(), text, "v1", undefined, {}, less);
    expect(rec(byName(model, text, "Table")).provenance?.ifcSetsOf).toBeUndefined();
    expect(refusal(bare(model), text, { keep: true })).toMatch(/"Table".*changed/);
    expect(refusal(model, text)).toMatch(/1 either edited or read differently by this version[^]*"Table".*untouched here/);
    expect(textFrom(back(model, text, { keep: true }))).toBe(text);
  });

  it("one this version doesn't read any more: needs the option on its own level, and stops on another", () => {
    const ramp = scene("mm", (t) => t.product("Level 1", "IFCRAMP", "Ramp", [5000, 4000, 0], t.body([t.extrude(t.rect(1000, 3000), 300)]), ".NOTDEFINED."));
    const { model } = importInto(TWO(), ramp);
    const { ifcSetsOf: _mark, ifcSets: _sets, ...provenance } = rec(byName(model, ramp, "Wall A")).provenance ?? {};
    const ramped = names(ramp).get("Ramp");
    const extra = as({ ...byName(model, ramp, "Wall A"), id: "imp.v1.extra", provenance: { ...provenance, ifcGlobalId: ramped } });
    const m = alsoMade(model, extra);
    expect(refusal(m, ramp)).toMatch(/"Ramp".*: reading this file again doesn't give this object/);
    expect(textFrom(back(m, ramp, { keep: true }))).toBe(ramp);
    // Its mark leaves the group out, so only the record shows that one was given.
    const marked = as({ ...rec(extra), provenance: { ...rec(extra).provenance, ifcSetsOf: keptSetsFingerprint(withoutGroupPhasesAndStage(extra)) } });
    const one = { ...model, elements: { ...model.elements, [marked.id]: marked } };
    expect(textFrom(back(one, ramp, { keep: true }))).toBe(ramp);
    expect(refusal(patched(one, marked.id, { groupId: "grp-new" }), ramp, { keep: true })).toMatch(/"Ramp".*groupId/);
    const elsewhere = patched(m, extra.id, { partition: { ...extra.partition, level: "Level 2" } });
    expect(refusal(elsewhere, ramp, { keep: true })).toContain('"Ramp"');
  });

  it("moved as well: stop with the option too", () => {
    const { model } = importInto(hostModel(), text, "v1", undefined, {}, less);
    expect(refusal(move(model, byName(model, text, "Table"), 100, 0), text, { keep: true })).toMatch(/"Table".*changed/);
  });

  it("edited, with or without property sets: stop with the option too", () => {
    const { model } = importInto(hostModel(), text);
    for (const name of ["Table", "Wall A"]) {
      const el = rec(byName(model, text, name));
      expect(refusal(patched(model, el.id, { values: { ...el.values, extra: 1 } }), text, { keep: true })).toContain(`"${name}"`);
    }
  });

  it("a door deleted from a wall, and one that slid, are as without the record", () => {
    const { model } = importInto(hostModel(), text);
    const wall = byName(model, text, "Wall A");
    const [door] = hostedOpenings(model.elements, wall.id);
    if (!door) throw new Error("no door");
    const slid = patched(model, door.id, { offset: Number(rec(door).offset) + 200 });
    const [a, b] = [back(slid, text), back(bare(slid), text)];
    expect(textFrom(a)).toBe(textFrom(b));
    expect(a.report.moved).toEqual(b.report.moved);
    const { [door.id]: _gone, ...rest } = model.elements;
    expect(back({ ...model, elements: rest }, text).report.missing).toEqual(back(bare({ ...model, elements: rest }), text).report.missing);
  });
});

describe("the phase and group active at the import", () => {
  const text = scene();
  const host = () => run(hostModel(), cmd({ type: "create_phase", phaseId: "later", name: "Later" }), cmd({ type: "set_active_phase", phaseId: "later" }), cmd({ type: "create_group", groupId: "grp-east", name: "East" }), cmd({ type: "set_active_group", groupId: "grp-east" }));
  const { model } = importInto(host(), text);
  it("aren't an edit: the file comes back, and an object moves alone", () => {
    expect(rec(byName(model, text, "Wall A"))).toMatchObject({ phaseCreated: "later", groupId: "grp-east" });
    expect(refusal(bare(model), text)).toContain("another phase or group was the active one");
    const r = back(model, text);
    expect(textFrom(r)).toBe(text);
    expect(said(r)).toMatch(/In the model since before the import, so not in the file: .*phase "Later"/);
    expect(Object.keys(went(text, textFrom(back(move(model, byName(model, text, "Table"), 0, 400), text))))).toEqual(["Table"]);
  });

  it.each([["phaseCreated", "phase-new"], ["phaseCreated", undefined], ["groupId", undefined], ["groupId", "grp-new"]] as const)("another %s (%s) on an object since stops and names it, with the option too", (key, value) => {
    for (const name of ["Table", "Wall A"]) {
      const words = refusal(patched(model, byName(model, text, name).id, { [key]: value }), text, { keep: true });
      expect(words).toMatch(new RegExp(`^1 change can't[^]*"${name}".*${key}`));
      expect(words).not.toContain("was the active one when");
    }
  });

  it("one that was the first phase already, and existing in the defaults", () => {
    const m = importInto(run(hostModel(), cmd({ type: "set_active_phase", phaseId: "phase-existing" })), text).model;
    expect(textFrom(back(m, text))).toBe(text);
  });

  it("an object that reads less now, with its phase taken away, isn't called untouched", () => {
    const older = importInto(host(), text, "v1", undefined, {}, reading((e) => (e.kind === "wall" ? { ...e, values: { ...(e.values ?? {}), extra: 1 } } : e))).model;
    expect(textFrom(back(older, text, { keep: true }))).toBe(text);
    expect(refusal(patched(older, byName(older, text, "Wall A").id, { phaseCreated: undefined }), text, { keep: true })).toContain('"Wall A"');
  });
});

describe("grid lines, phases and true north", () => {
  const text = scene();
  const grid = (id: string, label: string) => as({ id, kind: "grid", version: 0, authoredRev: {}, label, start: { x: 0, y: 0 }, end: { x: 0, y: 9000 } });
  const site = as({ id: "site", kind: "site", version: 0, authoredRev: {}, basePoint: { x: 1, y: 2, z: 0 }, basePointShared: { eastWest: 3, northSouth: 4, elevation: 5 }, trueNorthDeg: 12, surveyPoint: { x: 0, y: 0, z: 0 } });
  const adding = (m: ModelState, ...els: BimElement[]): ModelState => ({ ...m, elements: { ...m.elements, ...Object.fromEntries(els.map((el) => [el.id, el])) } });
  const host = () => adding(run(hostModel(), cmd({ type: "create_phase", phaseId: "later", name: "Later" })), grid("ga", "A"), grid("gb", "B"), site);
  const { model } = importInto(host(), text);

  it("from before the import: left out and named", () => {
    expect(refusal(bare(model), text)).toContain("in the model, but not in the file");
    const r = back(model, text);
    expect(textFrom(r)).toBe(text);
    const line = said(r);
    for (const what of ['grid line "A"', 'grid line "B"', 'phase "Later"', "the true north and shared coordinates"]) expect(line).toContain(what);
  });

  it.each<[string, (m: ModelState) => ModelState, RegExp]>([
    ["a grid line added", (m) => adding(m, grid("gc", "C")), /grid.*: added since the import/],
    ["a grid line moved", (m) => patched(m, "ga", { end: { x: 10, y: 9000 } }), /grid.*: changed since the import/],
    ["a phase added", (m) => run(m, cmd({ type: "create_phase", phaseId: "p9", name: "Last" })), /"Last": added since the import/],
    ["a phase renamed", (m) => patched(m, "later", { entry: { ...rec(m.elements.later).entry, name: "Never" } }), /"Never": changed since the import/],
    ["another true north", (m) => patched(m, "site", { trueNorthDeg: 13 }), /site.*: changed since the import/],
  ])("%s since: stops, with the option too, and names that one only", (_what, edit, words) => {
    const got = refusal(edit(model), text, { keep: true });
    expect(got).toMatch(words);
    expect(got).toMatch(/^1 change can't/);
  });

  it("with other records no export writes: those don't make the older ones stop it", () => {
    const m = run(model, cmd({ type: "save_catalog_entry", entry: { type: "material", id: "project.own", name: "Own", color: "#a0a0a0" } }));
    const r = back(m, text);
    expect(textFrom(r)).toBe(text);
    expect(r.report.notIncluded).toMatchObject({ service_catalog: 1 });
  });

  it.each<[string, object]>([
    ["location", { type: "set_site_location", location: { latitudeDeg: 40, longitudeDeg: -74 } }],
    ["coordinate system", { type: "set_site_crs", crsCode: "EPSG:2263" }],
    ["working angle", { type: "set_working_angle", angleDeg: 20 }],
    ["survey point", { type: "set_survey_point", mode: "move_point", position: { x: 5000, y: 0, z: 0 } }],
  ])("the site's %s, set since: goes through, and the report says it wasn't compared", (_what, command) => {
    const note = "The site's other settings, such as its location and survey point, weren't compared, and they aren't in the file.";
    const m = run(model, cmd(command));
    expect(m.elements.site).not.toEqual(model.elements.site);
    const r = back(m, text);
    expect(textFrom(r)).toBe(text);
    expect(said(r)).toContain(note);
    expect(said(back(importInto(hostModel(), text).model, text))).not.toContain(note);
  });

  it("a true north set since, in a model that had none: added", () => {
    expect(refusal(adding(importInto(hostModel(), text).model, site), text)).toMatch(/: added since the import/);
  });

  it("views, such as the floor plans an import adds after its record: they don't stop it, and are counted", () => {
    const m = run(importInto(hostModel(), text).model, cmd({ type: "create_view", viewId: "plan-1", name: "Level 1", viewType: "floor_plan", props: { level: "L1" } }));
    for (const one of [m, bare(m)]) {
      expect(textFrom(back(one, text))).toBe(text);
      expect(Object.values(back(one, text).report.notIncluded).reduce((a, b) => a + b, 0)).toBe(1);
    }
  });

  it("a wall from before the import still stops", () => {
    const own = as({ ...byName(model, text, "Wall A"), id: "own-wall", provenance: undefined });
    expect(refusal(importInto(adding(hostModel(), own), text).model, text, { keep: true })).toContain("in the model, but not in the file");
  });
});

describe("a record that can't be relied on", () => {
  const text = scene();
  /** Swapped names: only a usable record gets it through. */
  const swapped = (m: ModelState) => run(m, rename("L1", "x"), rename("L2", "Level 1"), rename("L1", "Level 2"));
  const { model, stored } = importInto(TWO(), text);
  const withRecord = (fields: object) => swapped(patched(model, stored.id, fields));
  const storeys = rec(stored).storeys as Record<string, string>;
  const [first = ""] = Object.keys(storeys);
  const met = rec(stored).met as Rec[];

  it("the case goes through with a good one, and not without", () => {
    expect(textFrom(back(withRecord({}), text))).toBe(text);
    expect(refusal(bare(withRecord({})), text)).not.toBe("");
  });

  /** The same stop on the same objects as without a record, and why the record wasn't gone by. */
  const asWithout = (m: ModelState, why: string, options?: Options) => {
    const [mine = "", ...objects] = refusal(m, text, options).split("\n");
    const [plain = "", ...same] = refusal(bare(m), text, options).split("\n");
    expect(objects).toEqual(same);
    // The same words up to what may be behind it: the digest shows that it is the right file.
    expect(mine.slice(0, 60)).toBe(plain.slice(0, 60));
    expect(mine).not.toMatch(/[Gg]ive the file|isn't the file|file was edited|If the file is the right one/);
    expect(mine).toContain(`This is the file that was imported, but the rest of the import's record can't be gone by, so the export went on without it: ${why}`);
  };

  it.each<[string, object, string]>([
    ["left out what the import met", { leftOut: ["met", "made"] }, "it was too big to keep whole (left out: met)."],
    ["a storey it doesn't know", { storeysUnknown: [first] }, "it doesn't know which level a storey"],
    ["puts a storey on another level", { storeys: { ...storeys, [first]: "elsewhere" } }, "the file's storeys don't go on the levels it says."],
    ["the levels had names nobody can tell apart", { met: met.map((el) => ({ ...el, name: "Level 1" })) }, "two levels of the model had one name when"],
    ["another link", { provenance: { ifcReferenceId: "other", source: "ver-v1" } }, ""],
  ])("%s: works as without one, and says why", (_what, fields, why) => {
    asWithout(withRecord(fields), why);
    // And where the model alone is enough, it still is.
    const r = back(patched(model, stored.id, fields), text);
    expect(textFrom(r)).toBe(text);
    expect(r.report.warnings[0]).toContain(`so the export went on without it: ${why}`);
    expect({ ...r.report, warnings: r.report.warnings.slice(1) }).toEqual({ ...back(bare(model), text).report, sameFile: true });
  });

  const ZERO: BasePlacement = { dx: 0, dy: 0, dz: 0, rotationDeg: 0 };
  it("the link sat elsewhere than it says: stops and names that place, even where the model alone is enough", () => {
    const wrong = { file: { ...(rec(stored).file as object), placement: LINK } };
    for (const m of [withRecord(wrong), patched(model, stored.id, wrong)]) for (const keep of [false, true]) {
      expect(refusal(m, text, { keep })).toMatch(/can't be gone by for where the link sat: .*It has the link at 12\.3456,-7\.0123,0,30 .*--base-placement\. No file was written\.$/);
    }
  });

  it("two records of one import: as without one, but for the digest", () => {
    const twin = (file: object = {}) => as({ ...rec(stored), id: "imp.v1.import.0000000000000000", file: { ...(rec(stored).file as object), ...file } });
    const both = (m: ModelState, el: BimElement) => ({ ...m, elements: { ...m.elements, [el.id]: el } });
    for (const el of [twin(), twin({ digest: sha384("another file") })]) asWithout(both(swapped(model), el), "the model has 2 records of this import.");
    asWithout(both(swapped(model), twin({ placement: LINK })), "the model has 2 records of this import.", { placement: ZERO });
    expect(refusal(both(model, twin()), `${text} `)).toContain(sha384(text));
    // A place that neither has is refused; one that either has is tried.
    expect(refusal(both(model, twin({ placement: LINK })), text, { placement: { ...LINK, dx: 1 } })).toContain("where the link sat: 0,0,0,0 or 12.3456,-7.0123,0,30");
    expect(textFrom(back(both(model, twin({ placement: LINK })), text, { placement: ZERO }))).toBe(text);
  });

  it("two levels of one name in the model now", () => {
    asWithout(patched(withRecord({}), "L9", { id: "L9", kind: "level", version: 0, authoredRev: {}, name: "Level 1", elevationMm: 20_000 }), "two levels of the model have one name now.");
  });

  it("the link moved: its place is still taken, and checked", () => {
    const { model: linked, stored: its } = importInto(TWO(), text, "v1", LINK);
    const file = rec(its).file as object;
    const twin = as({ ...rec(its), id: "imp.v1.import.0000000000000000" });
    const two = { ...linked, elements: { ...linked.elements, [twin.id]: twin } };
    for (const m of [patched(linked, its.id, { storeysUnknown: [first] }), patched(linked, its.id, { leftOut: ["met", "made"], met: undefined }), two]) {
      const r = back(m, text);
      expect(textFrom(r)).toBe(text);
      expect(said(r)).toContain("It has the link at 12.3456,-7.0123,0,30, and no other --base-placement is taken.");
      expect(back(m, text, { placement: LINK })).toEqual(r);
      const table = byName(m, text, "Table");
      const moved = back(move(m, table, 500, 0), text);
      expect(moved.report.moved).toEqual([expect.objectContaining({ name: "Table" })]);
      expect(textFrom(moved)).toBe(textFrom(back(move(linked, table, 500, 0), text)));
    }
    // Every object moved by one shift can't be told from another place without the rest of the record.
    const two_ = tables("One", "Two");
    const { model: pair, stored: kept } = importInto(hostModel(), two_, "v1", LINK);
    const shifted = move(move(pair, byName(pair, two_, "One"), 300, 0), byName(pair, two_, "Two"), 300, 0);
    const both = refusal(patched(shifted, kept.id, { storeysUnknown: [first] }), two_);
    expect(both).toContain("off by the same shift from where the file has it with the link where the import kept it");
    expect(both).not.toMatch(/Try --base-placement|[Gg]ive the file/);
    // A place that is wrong is caught, by its shift, its turn and its height.
    for (const by of [{ dx: LINK.dx + 700 }, { rotationDeg: 75 }, { dz: LINK.dz + 400 }]) for (const keep of [false, true]) {
      const words = refusal(patched(linked, its.id, { storeysUnknown: [first], file: { ...file, placement: { ...LINK, ...by } } }), text, { keep });
      expect(words).toContain("so the export went on without it: it doesn't know which level");
      expect(words).not.toMatch(/[Gg]ive the file|isn't the file/);
    }
  });

  it("records that have the link at two places: neither is taken unasked", () => {
    const { model: linked, stored: its } = importInto(TWO(), text, "v1", LINK);
    const twin = as({ ...rec(its), id: "imp.v1.import.0000000000000000", file: { ...(rec(its).file as object), placement: { ...LINK, dx: LINK.dx + 700 } } });
    const m = { ...linked, elements: { ...linked.elements, [twin.id]: twin } };
    const words = refusal(m, text);
    expect(words).toMatch(/It has the link at 12\.3456,.* or 13\.0456,.*Give the place it sat at with --base-placement; no other than these is taken/);
    expect(textFrom(back(m, text, { placement: LINK }))).toBe(text);
  });

  describe("one object that happens to lie right for the link at 0, without a place given", () => {
    const names_ = ["One", "Two", "Three", "Four", "Five"];
    const ten = tables(...names_);
    const at = { ...ZERO, dx: 500 };
    const alone = (m: ModelState) => expect(went(ten, textFrom(back(m, ten, { placement: at })))).toEqual({ One: [-500, 0, 0, 0, 0] });
    const stops = (m: ModelState, places: string) => {
      for (const keep of [false, true]) expect(refusal(m, ten, { keep })).toContain(`It has the link at ${places} (x, y, z in metres, then degrees). Give the place it sat at with --base-placement`);
    };

    const near = { ...ZERO, dx: 0.4 };
    const twiceNear = () => {
      const once = importInto(hostModel(), ten).model;
      const cleared = run(once, cmd({ type: "delete_elements", ids: names_.map((n) => byName(once, ten, n).id) }));
      const { model: again } = importInto(cleared, ten, "v1", near);
      return move(again, byName(again, ten, "One"), -near.dx, 0);
    };

    it("distinct recorded places within typing tolerance still require a choice", () => {
      const m = twiceNear();
      stops(m, "0,0,0,0 or 0.0004,0,0,0");
      expect(refusal(m, ten, { placement: { ...ZERO, dx: 0.2 }, keep: true })).toContain("--base-placement");
    });

    it("an exact choice between nearby records moves only the edited object", () => {
      const m = twiceNear();
      for (const elements of [m.elements, Object.fromEntries(Object.entries(m.elements).reverse())]) {
        const out = back({ ...m, elements }, ten, { placement: near });
        expect(went(ten, textFrom(out))).toEqual({ One: [-0.4, 0, 0, 0, 0] });
      }
    });

    it("a contradicted nonzero place within typing tolerance cannot default to zero", () => {
      const { model: linked, stored: its } = importInto(hostModel(), ten, "v1", near);
      const m = patched(move(linked, byName(linked, ten, "One"), -near.dx, 0), its.id, { storeys: { other: "L1" } });
      stops(m, "0.0004,0,0,0");
      expect(went(ten, textFrom(back(m, ten, { placement: near })))).toEqual({ One: [-0.4, 0, 0, 0, 0] });
    });

    it("the file imported twice, at two places: stops, so that the others aren't written as moved", () => {
      const once = importInto(hostModel(), ten).model;
      const cleared = run(once, cmd({ type: "delete_elements", ids: names_.map((n) => byName(once, ten, n).id) }));
      const { model: again } = importInto(cleared, ten, "v1", at);
      const m = move(again, byName(again, ten, "One"), -500, 0);
      stops(m, "0,0,0,0 or 0.5,0,0,0");
      alone(m);
      // The place that isn't right, given: written as said, for the person named it.
      expect(back(m, ten, { placement: ZERO }).report.moved).toHaveLength(4);
    });

    it.each<[string, (id: string) => object]>([
      ["the storeys go on other levels", () => ({ storeys: { other: "L1" } })],
      ["not one object is where the file has it", () => ({ made: undefined, leftOut: ["made"] })],
    ])("a record the model contradicts (%s): stops too", (what, fields) => {
      const { model: linked, stored: its } = importInto(hostModel(), ten, "v1", at);
      const back_ = (list: readonly string[]) => list.reduce((x, n) => move(x, byName(x, ten, n), -500, 0), patched(linked, its.id, fields(its.id)));
      const m = back_(what.startsWith("not one") ? names_ : ["One"]);
      stops(m, "0.5,0,0,0");
      if (what.startsWith("not one")) expect(refusal(m, ten, { placement: at })).toContain("off by the same shift from where the file has it");
      else alone(m);
    });
  });

  it("the fingerprints left out, as on a large file: the rest of the record still counts, and what they would show needs the option", () => {
    const { model: big, stored: its } = importInto(TWO(), coloured(), "v1", LINK);
    const m = patched(big, its.id, { made: undefined, leftOut: ["made"] });
    const its_ = coloured();
    expect(textFrom(back(run(m, rename("L1", "x"), rename("L2", "Level 1"), rename("L1", "Level 2")), its_))).toBe(its_);
    const words = refusal(recoloured(m, "Brick"), its_);
    expect(words).toContain("--keep-original");
    expect(words).not.toContain("edited since");
  });

  it("grid lines and phases left out: nothing says they are older", () => {
    const grid = as({ id: "ga", kind: "grid", version: 0, authoredRev: {}, label: "A", start: { x: 0, y: 0 }, end: { x: 0, y: 9000 } });
    const its = importInto({ ...TWO(), elements: { ...TWO().elements, [grid.id]: grid } }, text);
    expect(textFrom(back(its.model, text))).toBe(text);
    expect(refusal(patched(its.model, its.stored.id, { grids: undefined, leftOut: ["grids"] }), text)).toMatch(/grid.*: in the model, but not in the file/);
  });
});

describe("what the import was told", () => {
  const text = scene();
  it("a discipline the server couldn't store: its objects aren't called missing", () => {
    const { model } = importInto(hostModel(), text, "v1", undefined, { blockedPartDisciplines: ["mechanical"] });
    expect(back(bare(model), text).report.missing.map((o) => o.name)).toEqual(["Diffuser"]);
    expect(back(model, text).report.missing).toEqual([]);
  });

  it("mesh files: an object made of one that was deleted since is named", () => {
    const t = IfcText.start();
    t.storey("Level 1", 0);
    t.product("Level 1", "IFCFURNISHINGELEMENT", "Table", [4000, 2000, 0], t.body([t.extrude(t.rect(1800, 900), 750)]));
    const corners = t.add("IFCCARTESIANPOINTLIST3D", "((0.,0.,0.),(1000.,0.,0.),(1000.,800.,0.),(0.,800.,0.),(500.,400.,1200.)),$");
    const faces = t.add("IFCTRIANGULATEDFACESET", `#${corners},$,.T.,((1,3,2),(1,4,3),(1,2,5),(2,3,5),(3,4,5),(4,1,5)),$`);
    const at = t.place(t.storeyPlacements.get("Level 1") ?? null, t.axis3([0, 0, 0]));
    const thing = t.add("IFCBUILDINGELEMENTPROXY", `${t.guid()},$,'Thing',$,$,#${at},#${t.body([faces], "Body", "Tessellation")},'T-1',$`);
    const storey = t.storeys.get("Level 1") ?? 0;
    t.contained.set(storey, [...(t.contained.get(storey) ?? []), thing]);
    const mesh = t.text();
    const { model } = importInto(hostModel(), mesh, "v1", undefined, { meshFiles: true });
    expect(textFrom(back(model, mesh))).toBe(mesh);
    const it = byName(model, mesh, "Thing");
    const m: ModelState = { ...model, elements: Object.fromEntries(Object.entries(model.elements).filter(([id, el]) => id !== it.id && !["mesh_file", "part_type"].includes(String(el.kind)))) };
    expect(back(bare(m), mesh).report.missing).toEqual([]);
    expect(back(m, mesh).report.missing.map((o) => o.name)).toEqual(["Thing"]);
  });

  it("the connector tolerance of then: ducts that didn't join aren't called disconnected", async () => {
    const empty: ModelState = { ...hostModel(), elements: {} };
    const log = new Log(empty);
    const out = await runScript(rooftopUnit, { slice: sliceModel(empty, rooftopUnit.manifest.reads, [], [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])]), values: {}, scriptHash: "sha256:base-export" });
    if (out.kind !== "edits") throw new Error(`expected edits, got ${out.kind}`);
    for (const batch of out.batches) log.ok(batch);
    const ducts = exportIfc({ model: log.head, project: { id: "p", name: "p" }, timeStamp: "2026-11-12T00:00:00" }).text;
    const host: ModelState = { ...hostModel(), settings: { ...DEFAULT_SETTINGS, connectorToleranceMm: -1 } };
    const { model } = importInto(host, ducts);
    const m: ModelState = { ...model, settings: { ...DEFAULT_SETTINGS } };
    expect(refusal(bare(m), ducts)).not.toBe("");
    const r = back(m, ducts);
    expect(textFrom(r)).toBe(ducts);
    // Read with today's tolerance, the ducts would be called missing and the unit would have more in the file.
    expect(r.report.missing).toEqual([]);
    expect(said(r)).not.toContain("The file gives more");
  });

  it("the pipe products a person chose: the pipes read back as chosen, and an edited one stops", () => {
    const t = start();
    t.storey("Level 1", 0);
    const drain = segment(t, "IFCPIPESEGMENT", "Drain", [0, 0, 3000], [0, 0, 6000], { r: 48.26 / 2 });
    t.pset("Mechanical", [drain.id], { "System Classification": "Sanitary", "System Name": "Sanitary 1", Material: "Plastic" });
    const pipes = t.text();
    const plan = all(() => planIfcImport(readIfcSource(pipes, { sourceId: "s", label: "x", disciplines: [] }), { model: hostModel(), referenceId: "ref", sourceKey: "v1" }));
    const [choice] = plan.report.pipeMaterialReview?.materials.flatMap((m) => m.products) ?? [];
    if (!choice) throw new Error("no product offered");
    const { model } = importInto(hostModel(), pipes, "v1", undefined, { chosenPipeMaterialGroups: [choice.id] });
    const pipe = Object.values(model.elements).find((el) => rec(el).provenance?.importChoices !== undefined);
    if (!pipe) throw new Error("no pipe");
    expect(refusal(bare(model), pipes)).toContain("its product or size was chosen when it was imported");
    expect(textFrom(back(model, pipes))).toBe(pipes);
    expect(refusal(patched(model, pipe.id, { mark: "Mine" }), pipes, { keep: true })).toContain("Drain");
  });

  it("the add-ons: the report warns only when they changed", () => {
    const packs = [{ id: "someone.addon", version: "1.0.0" }];
    const { model } = importInto({ ...hostModel(), settings: { ...hostModel().settings, packs } }, text);
    expect(said(back(bare(model), text))).toContain("someone.addon");
    expect(said(back(model, text))).not.toContain("someone.addon");
    expect(said(back({ ...model, settings: { ...model.settings, packs: [{ id: "someone.addon", version: "1.1.0" }] } }, text))).toContain("someone.addon");
  });
});

it("the record is only read: neither the model nor the record changes", () => {
  const text = coloured();
  const { model } = importInto(hostModel(), text);
  const before = JSON.stringify(model);
  all(() => exportIfcOntoBase({ model, base: bytesOfText(text) }));
  expect(JSON.stringify(model)).toBe(before);
});
