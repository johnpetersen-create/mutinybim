/**
 * @jest-environment node
 *
 * `exportIfcOntoBase` for a model whose import left its record: the file by its digest, the link's place, what changed
 * since against what was there before, and that a record the model or the file doesn't bear out counts for nothing.
 * Every file here is made up.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, gatedRecordFeatures, hostedOpenings, importFingerprint, type BimElement, type Command, type ModelState } from "@permitzip/bim-kernel";
import { runScript, sliceModel } from "@permitzip/bim-script";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { IfcBaseRefusal, exportIfc, exportIfcOntoBase, type BasePlacement, type IfcBaseExportResult } from "../src";
import { bytesOfText, textOfBytes } from "../src/step-patch";
import { Log } from "../../bim-kernel/__tests__/a13a-fixtures";
import { hostedCuts, keptSetsFingerprint, withoutGroupPhasesAndStage } from "../../bim-kernel/src/import/kept-sets";
import rooftopUnit from "../../bim-script/examples/rooftop-unit";
import { LINK, names, scene, went } from "./base-fixtures";
import { IfcText, hostModel } from "./i9-fixtures";
import { all, coloured, importInto, run, sha384 } from "./record-fixtures";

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
    }
    // Without the record nothing shows it.
    expect(textFrom(back(bare(model), again))).toBe(again);
  });

  const sameOneElse = text.replace("ISO-10303-21;", "ISO-10303-21;\n");
  it.each<[string, object]>([
    ["no schema", { file: { digest: sha384(text) } }],
    ["a phase that isn't text", { phase: 3 }],
    ["copies that aren't a list", { met: "x" }],
    ["a tolerance that isn't a number", { toleranceMm: "5" }],
    ["no label", { label: undefined }],
    ["another version of the link", { provenance: { ifcReferenceId: "ref", source: "ver-v2" } }],
  ])("a damaged record still knows its file (%s): another one stops, the right one goes on without the rest", (_what, fields) => {
    const { model, stored } = importInto(hostModel(), text);
    const m = patched(model, stored.id, fields);
    for (const keep of [false, true]) {
      const words = refusal(m, sameOneElse, { keep });
      expect(words).toContain("This isn't the file that was imported.");
      expect(words).toContain(sha384(text));
      expect(words).toContain("The import's record couldn't be used for anything else: it is damaged, or it is of another version of the linked model.");
    }
    const r = back(m, text);
    expect(textFrom(r)).toBe(text);
    expect(r.report.sameFile).toBe(true);
    expect(said(r)).toContain("it is damaged, or it is of another version of the linked model. Only its digest was used, and it is this file's.");
  });

  it("a damaged record that has the link's place: the report says it couldn't be used, not that it doesn't have it", () => {
    const { model, stored } = importInto(hostModel(), text, "v1", LINK);
    const r = back(patched(model, stored.id, { phase: 3 }), text, { placement: LINK });
    expect(textFrom(r)).toBe(text);
    expect(said(r)).toContain("then degrees), because the import's record couldn't be used for that.");
  });

  it("a record without a digest that can be one says nothing about the file", () => {
    const { model, stored } = importInto(hostModel(), text);
    for (const digest of [undefined, 3, `sha256:${"0".repeat(64)}`, "sha384:0", sha384(text).toUpperCase()]) {
      const r = back(patched(model, stored.id, { file: { digest, schema: "IFC4" } }), sameOneElse);
      expect(textFrom(r)).toBe(sameOneElse);
      expect(r.report.sameFile).toBeUndefined();
      expect(said(r)).not.toContain("Only its digest was used");
    }
    expect(textFrom(back(patched(model, stored.id, { deleted: true }), sameOneElse))).toBe(sameOneElse);
  });

  it("a whole record of another file and a damaged one of this file: it is this file", () => {
    const { model, stored } = importInto(hostModel(), text);
    const other = as({ ...rec(stored), id: "imp.v1.import.0000000000000000", file: { ...(rec(stored).file as object), digest: sha384("another file") } });
    const m = patched(model, stored.id, { phase: 3 });
    const both = { ...m, elements: { ...m.elements, [other.id]: other } };
    expect(textFrom(back(both, text))).toBe(text);
    expect(said(back(both, text))).toContain("it is damaged, or it is of another version of the linked model. Only its digest was used");
    expect(refusal(both, sameOneElse)).toContain(sha384("another file"));
    expect(refusal(both, sameOneElse)).not.toContain("couldn't be used");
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

  it("another one given: says that untouched objects read back at the kept one only when one does", () => {
    const words = (m: ModelState) => refusal(m, text, { placement: { ...LINK, dx: LINK.dx + 2000 } });
    expect(words(model)).toContain("0,30 (x, y, z in metres, then degrees), and what nobody touched reads back there. --base-placement says");
    const ids = Object.values(model.elements).filter((el) => el.id.startsWith("imp.") && rec(el).provenance?.ifcGlobalId).map((el) => el.id);
    const only = (name: string): ModelState => run(model, cmd({ type: "delete_elements", ids: ids.filter((id) => id !== byName(model, text, name).id) }));
    expect(words(only("Table"))).toContain("what nobody touched reads back there");
    const none = [run(model, cmd({ type: "delete_elements", ids })), move(only("Table"), byName(model, text, "Table"), 500, 0)];
    for (const m of none) {
      expect(words(m)).toContain("The import kept where the link sat: 12.3456,-7.0123,0,30 (x, y, z in metres, then degrees). --base-placement says");
      expect(words(m)).not.toContain("nobody touched");
    }
  });

  it("every object moved by one shift isn't taken for a moved link", () => {
    const plain = (() => { const t = IfcText.start(); t.storey("Level 1", 0); for (const [n, x] of [["One", 0], ["Two", 4000]] as const) t.product("Level 1", "IFCFURNISHINGELEMENT", n, [x, 0, 0], t.body([t.extrude(t.rect(900, 600), 750)])); return t.text(); })();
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
    expect(said(r)).toContain("renamed since the import; it was");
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

  it("renamed by a version that left the marks as they were, under a wall that reads differently now: still untouched", () => {
    const older = reading((e) => (e.kind === "wall" ? { ...e, values: { ...e.values, extra: 1 } } : e));
    const { model } = importInto(TWO(), text, "v1", undefined, {}, older);
    const m = run(model, rename("L1", "Ground"));
    const marks: ModelState = { ...m, elements: Object.fromEntries(Object.entries(m.elements).map(([id, el]) => [id, rec(el).provenance ? as({ ...el, provenance: rec(model.elements[id]).provenance }) : el])) };
    expect(textFrom(back(marks, text, { keep: true }))).toBe(text);
  });

  it("no longer counted as a storey: goes through and is named", () => {
    const m = run(importInto(TWO(), text).model, cmd({ type: "update_level", levelId: "L1", buildingStory: false }));
    expect(said(back(m, text))).toContain('Level "Level 1" is not a building storey; the file has it as a building storey');
  });

  it("raised by less than a tenth of a millimetre: as without the record", () => {
    const m = patched(importInto(TWO(), text).model, "L1", { elevationMm: 0.05 });
    expect(textFrom(back(m, text))).toBe(text);
  });

  it("one the import made: a new name needs --keep-original and is named", () => {
    const { model } = importInto(hostModel(), text);
    const m = run(model, rename(madeLevel(model), "Upper"));
    expect(refusal(m, text)).toMatch(/1 edited since the import[^]*add --keep-original[^]*level "Upper".*: edited since the import: differs in name \(it was "Level 2"\)/);
    const r = back(m, text, { keep: true });
    expect(textFrom(r)).toBe(text);
    expect(r.report.keptOriginal.join()).toContain('level "Upper"');
  });

  it.each([["the model's own", "L1"], ["one the import made", ""]])("%s, raised under imported objects: stops with the option too, and says from where to where", (_what, own) => {
    const { model } = importInto(hostModel(), text);
    const m = run(model, cmd({ type: "update_level", levelId: own || madeLevel(model), elevationMm: own ? 120 : 3620 }));
    for (const keep of [false, true]) expect(refusal(m, text, { keep })).toMatch(own ? /level "Level 1": raised since the import, from 0 to 120 mm/ : /level "Level 2": raised since the import, from 3500 to 3620 mm/);
  });

  it.each<[string, object]>([["the record fits", {}], ["it doesn't", { leftOut: ["grids"] }]])("one nobody raised that this version reads at another height isn't called raised, and stops (%s)", (_what, fields) => {
    const its = importInto(hostModel(), text, "v1", undefined, {}, reading((e) => (e.kind === "level" && e.id !== "L1" ? { ...e, elevationMm: 3520 } : e)));
    const m = patched(its.model, its.stored.id, fields);
    const line = 'not raised or lowered since the import, but this version of MutinyBIM reads it at 3500 mm, and the import had it at 3520 mm, with imported objects on it';
    for (const keep of [false, true]) {
      const lines = refusal(m, text, { keep }).split("\n");
      expect(lines[1]).toBe(`level "Level 2": ${line}`);
      expect(lines.join("\n")).not.toMatch(/: (raised|lowered) since|that was raised or lowered/);
      expect(lines.filter((l) => l.startsWith('level "Level 2"'))).toHaveLength(1);
    }
    // Beside another change it isn't called raised either, also when a level that took its name keeps it from being made again.
    const moreOff = patched(m, byName(m, text, "Table").id, { width: 1 });
    expect(refusal(moreOff, text)).not.toContain("that was raised or lowered");
    expect(refusal(patched(m, "L1", { name: "Level 2" }), text)).toContain(`level "Level 2": ${line}`);
    if ("leftOut" in fields) expect(refusal(moreOff, text)).toContain("The level at another height comes first in the list");
    // A new name is no other height.
    expect(refusal(run(m, rename(madeLevel(m), "Upper")), text)).toContain(`level "Upper": ${line}`);
    // Raised or lowered as well: the record has a fingerprint only, so nothing says from where, or which way.
    for (const mm of [3510, 3600, 3400]) {
      const words = refusal(run(m, cmd({ type: "update_level", levelId: madeLevel(m), elevationMm: mm })), text);
      expect(words.split("\n")[1]).toBe(`level "Level 2": at ${mm} mm with imported objects on it, and the file has it at 3500 mm. The height it had when it was imported isn't known`);
      expect(words).not.toMatch(/raised|lowered/);
      const beside = refusal(run(moreOff, cmd({ type: "update_level", levelId: madeLevel(m), elevationMm: mm })), text);
      expect(beside).not.toMatch(/raised|lowered/);
      if ("leftOut" in fields) expect(beside).toContain("The level at another height comes first in the list");
    }
    // At the height the file has now nothing is lost.
    expect(textFrom(back(run(m, cmd({ type: "update_level", levelId: madeLevel(m), elevationMm: 3500 })), text))).toBe(text);
  });

  it("one the import made, renamed and raised: from where to where, as far as the record shows", () => {
    const { model, stored } = importInto(hostModel(), text);
    const m = run(model, rename(madeLevel(model), "Upper", { elevationMm: 3600 }));
    for (const fields of [{}, { leftOut: ["grids"] }]) expect(refusal(patched(m, stored.id, fields), text)).toContain('level "Upper": raised since the import, from 3500 to 3600 mm');
  });

  it("one that a second import of the file met, or whose fingerprint was left out: its name, its height and the file's", () => {
    const marked = scene("mm", (t) => t.product("Level 2", "IFCFURNISHINGELEMENT", "Desk", [4000, 3000, 0], t.body([t.extrude(t.rect(1200, 600), 750)])));
    const one = importInto(hostModel(), marked);
    const id = madeLevel(one.model);
    // Everything the import made is deleted but its level, and the file imported again beside that.
    const cleared = { ...one.model, elements: Object.fromEntries(Object.entries(one.model.elements).filter(([key]) => !key.startsWith("imp.") || key === id || key === one.stored.id)) };
    const again = importInto(cleared, marked);
    expect((rec(again.stored).met as Rec[]).map((el) => el.id)).toContain(id);
    expect(textFrom(back(again.model, marked))).toBe(marked);
    for (const m of [again.model, patched(one.model, one.stored.id, { made: undefined, leftOut: ["made"] })]) {
      for (const keep of [false, true]) {
        expect(refusal(run(m, cmd({ type: "update_level", levelId: id, elevationMm: 3600 })), marked, { keep })).toContain('changed: elevationMm (level "Level 2" is at 3600 mm, and the file has it at 3500 mm)');
        expect(refusal(run(m, rename(id, "Upper", { elevationMm: 3600 })), marked, { keep })).toMatch(/elevationMm \(level "Upper" is at 3600 mm, and the file has it at 3500 mm\)/);
      }
    }
  });

  it("one the import had nothing on may be raised", () => {
    const m = importInto(hostModel([{ id: "L1", name: "Level 1", elevationMm: 0 }, { id: "R", name: "Roof", elevationMm: 9000 }]), text).model;
    expect(textFrom(back(run(m, cmd({ type: "update_level", levelId: "R", elevationMm: 9500 })), text))).toBe(text);
  });
});

describe("materials, layer sets and types", () => {
  const text = coloured();
  it("the import made, edited: need the option, and are named as edited", () => {
    const m = recoloured(importInto(hostModel(), text).model, "Brick");
    const words = refusal(m, text);
    expect(words).toMatch(/1 difference can't be written .*: 1 edited since the import\. .*add --keep-original/);
    expect(words).toContain('material "Brick": edited since the import: differs in color');
    expect(textFrom(back(m, text, { keep: true }))).toBe(text);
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

  it("one the model had, deleted since though the import used it: needs the option", () => {
    const host = run(hostModel(), cmd({ type: "save_catalog_entry", entry: { type: "material", id: "project.brick", name: "Brick", color: "#222222" } }));
    const { model } = importInto(host, text);
    const { [entryNamed(model, "Brick").id]: _gone, ...rest } = model.elements;
    const m: ModelState = { ...model, elements: rest };
    expect(refusal(m, text)).toContain('material "Brick": the import used it, and it was deleted since');
    expect(textFrom(back(m, text, { keep: true }))).toBe(text);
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
    expect(refusal(model, text)).toMatch(/1 read differently by this version[^]*"Table".*untouched here/);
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

  it("every object in the other phases again: as without the record", () => {
    const flat: ModelState = { ...model, elements: Object.fromEntries(Object.entries(model.elements).map(([id, el]) => [id, "phaseCreated" in el || "groupId" in el ? as({ ...el, phaseCreated: undefined, groupId: undefined }) : el])) };
    expect(() => back(flat, text)).toThrow();
    expect(refusal(flat, text).split("\n").slice(1)).toEqual(refusal(bare(flat), text).split("\n").slice(1));
    expect(refusal(flat, text)).toContain("no object has the phase it says was active");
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
    const line = r.report.warnings.find((w) => w.startsWith("In the model since before the import"));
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
    const note = "Of the site, only the true north and shared coordinates were compared with the import.";
    const m = run(model, cmd(command));
    expect(m.elements.site).not.toEqual(model.elements.site);
    const r = back(m, text);
    expect(textFrom(r)).toBe(text);
    expect(said(r)).toContain(`${note} Its other settings, such as its location, coordinate system, survey point and working angle, weren't, and they aren't in the file.`);
    expect(said(back(importInto(hostModel(), text).model, text))).not.toContain(note);
  });

  it("a true north set since, in a model that had none: added", () => {
    expect(refusal(adding(importInto(hostModel(), text).model, site), text)).toMatch(/: added since the import/);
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

  const FLAT: BasePlacement = { dx: 0, dy: 0, dz: 0, rotationDeg: 0 };
  /** The same stop on the same objects as without a record, and why the record wasn't gone by. */
  const asWithout = (m: ModelState, why: string, options?: Options) => {
    const [mine = "", ...objects] = refusal(m, text).split("\n");
    const [plain = "", ...same] = refusal(bare(m), text, options).split("\n");
    expect(objects).toEqual(same);
    expect(mine.slice(0, 40)).toBe(plain.slice(0, 40));
    expect(mine).toContain(`The import's record doesn't fit, so the export went on without it: ${why}`);
    expect(mine).not.toMatch(/this isn't the file|the file was edited|it was edited since/);
  };

  it.each<[string, object, string]>([
    ["left something out", { leftOut: ["grids"] }, "it was too big to keep whole (left out: grids)."],
    ["a storey it doesn't know", { storeysUnknown: [first] }, "it doesn't know which level a storey"],
    ["puts a storey on another level", { storeys: { ...storeys, [first]: "elsewhere" } }, "the file's storeys don't go on the levels it says."],
    ["says the levels were higher", { met: met.map((el) => ({ ...el, elevationMm: Number(el.elevationMm) + 20 })) }, ""],
    ["a copy without a height", { met: met.map((el) => ({ ...el, elevationMm: undefined })) }, "its copies of the model's levels and materials are damaged."],
    ["the levels had names nobody can tell apart", { met: met.map((el) => ({ ...el, name: "Level 1" })) }, "two levels of the model had one name when"],
    ["another link", { provenance: { ifcReferenceId: "other", source: "ver-v1" } }, ""],
    ["another version of the link", { provenance: { ifcReferenceId: "ref", source: "ver-v2" } }, "it is damaged, or it is of another version of the linked model."],
    ["another phase was active", { phase: "phase-existing" }, "no object has the phase it says was active."],
    ["the link sat elsewhere", { file: { ...(rec(stored).file as object), placement: LINK } }, ""],
    ["damaged", { file: {} }, "it is damaged, or it is of another version of the linked model."],
  ])("%s: works as without one, and says why", (_what, fields, why) => {
    const place = "file" in fields && _what !== "damaged";
    asWithout(withRecord(fields), why, place ? { placement: LINK } : {});
    // And where the model alone is enough, it still is.
    const r = back(patched(model, stored.id, fields), text, place ? { placement: FLAT } : {});
    expect(textFrom(r)).toBe(text);
    // A height the record has otherwise is named, and stops nothing when all of it reads back.
    expect(said(r).includes("lowered since the import, from 20 to 0 mm")).toBe(_what === "says the levels were higher");
    expect(said(r)).toContain(`The import's record doesn't fit, so the export went on without it: ${why}`);
  });

  it("two records that put the link in two places", () => {
    const twin = as({ ...rec(stored), id: "imp.v1.import.0000000000000000", file: { ...(rec(stored).file as object), placement: LINK } });
    const r = back({ ...model, elements: { ...model.elements, [twin.id]: twin } }, text);
    expect(textFrom(r)).toBe(text);
    expect(said(r)).toContain("the model has 2 records of this import.");
    expect(said(r)).not.toContain("the link's place and later edits");
    // The digest shows it is the file, so nothing may say it might not be.
    const both = (m: ModelState) => ({ ...m, elements: { ...m.elements, [twin.id]: twin } });
    const given = back(both(model), text, { placement: FLAT });
    expect(textFrom(given)).toBe(text);
    expect(said(given)).toContain("Compared with the link placed at 0,0,0,0 (--base-placement: x, y, z in metres, then degrees), because the import's records disagree on where it sat.");
    expect(said(given)).not.toMatch(/isn't the file|edited since\./);
    // One of another file disagrees just the same.
    const other = as({ ...rec(twin), file: { ...(rec(twin).file as object), digest: sha384("another file") } });
    expect(said(back({ ...model, elements: { ...model.elements, [other.id]: other } }, text, { placement: FLAT }))).toContain("because the import's records disagree on where it sat.");
    const table = byName(model, text, "Table");
    const others = Object.values(model.elements).filter((el) => el.id.startsWith("imp.") && rec(el).provenance?.ifcGlobalId && el.id !== table.id).map((el) => el.id);
    const words = refusal(both(patched(run(model, cmd({ type: "delete_elements", ids: others })), table.id, { provenance: { ...rec(table).provenance, ifcSetsOf: undefined }, typeName: "Bench", rotationDeg: 45, position: { x: 1, y: 1 }, placement: { ...(rec(table).placement as object), position: { x: 1, y: 1 }, rotationDeg: 45 } })), text);
    expect(words).toContain("Not one object is where the file has it. It is the file that was imported, so the link was placed elsewhere (--base-placement), or every object was moved.");
    expect(words).not.toContain("Check the file");
  });

  it("two records of one import", () => {
    const twin = as({ ...rec(stored), id: "imp.v1.import.0000000000000000", label: "Twin" });
    const m = swapped({ ...model, elements: { ...model.elements, [twin.id]: twin } });
    asWithout(m, "the model has 2 records of this import.");
    expect(refusal(m, `${text} `)).toContain(sha384(text));
  });

  it("two levels of one name in the model now", () => {
    const m = patched(withRecord({}), "L9", { id: "L9", kind: "level", version: 0, authoredRev: {}, name: "Level 1", elevationMm: 20_000 });
    asWithout(m, "two levels of the model have one name now.");
  });
});

describe("what a record that doesn't fit still shows to be edited", () => {
  const text = coloured();
  const hosted = run(TWO(), cmd({ type: "save_catalog_entry", entry: { type: "material", id: "project.mine", name: "Brick", color: "#222222" } }));
  const { model, stored } = importInto(hosted, text);
  const twin = (m: ModelState) => ({ ...m, elements: { ...m.elements, "imp.v1.import.0000000000000000": as({ ...m.elements[stored.id], id: "imp.v1.import.0000000000000000", label: "Twin" }) } });
  /** Records the export can't go by: contradicted by the file, by the model, not whole, and two of them. */
  const unfit: ReadonlyArray<[string, (m: ModelState) => ModelState, string]> = [
    ["the phase", (m) => patched(m, stored.id, { phase: "phase-existing" }), "no object has the phase"],
    ["the storeys", (m) => patched(m, stored.id, { storeys: { ...(rec(stored).storeys as object), extra: "L1" } }), "the file's storeys don't go"],
    ["left out", (m) => patched(m, stored.id, { leftOut: ["grids"] }), "it was too big to keep whole"],
    ["two records", twin, "the model has 2 records"],
  ];

  describe.each(unfit)("%s", (_what, broken, why) => {
    it("nothing edited: goes through, and the report says why the record wasn't used", () => {
      const r = back(broken(model), text);
      expect(textFrom(r)).toBe(text);
      expect(said(r)).toContain(why);
      expect(r.report).toMatchObject({ sameFile: true, keptOriginal: [] });
    });

    it("a material of the model's own, edited or deleted: needs the option and is named", () => {
      const edited = broken(recoloured(model, "Brick"));
      // Without the record it goes through.
      expect(textFrom(back(bare(edited), text))).toBe(text);
      const words = refusal(edited, text);
      expect(words).toContain('material "Brick": edited since the import: differs in color');
      expect(words).toMatch(/1 edited since the import\. .*add --keep-original/);
      expect(words).toContain(why);
      const r = back(edited, text, { keep: true });
      expect(textFrom(r)).toBe(text);
      expect(r.report.keptOriginal.join()).toContain('material "Brick"');
      expect(said(r)).toContain(why);

      const { [entryNamed(model, "Brick").id]: _gone, ...rest } = model.elements;
      expect(refusal(broken({ ...model, elements: rest }), text)).toContain('material "Brick": the import used it, and it was deleted since');
    });

    it("a material the import made, edited, with nothing on it any more: the same", () => {
      const concrete = entryNamed(model, "Concrete");
      const using = Object.values(model.elements).filter((el) => JSON.stringify(rec(el).values ?? {}).includes(String(concrete.entry?.id))).map((el) => String(el.id));
      const left = { ...model, elements: Object.fromEntries(Object.entries(model.elements).filter(([id, el]) => !using.includes(id) && !using.includes(String(rec(el).hostId)))) };
      expect(refusal(broken(recoloured(left, "Concrete")), text)).toContain('material "Concrete": edited since the import');
      expect(textFrom(back(broken(left), text))).toBe(text);
    });

    it.each([["a little", 30], ["a lot", 300]])("a level of the model's own raised %s: stops with the option too, first in the list, with both heights", (_much, mm) => {
      const m = broken(run(model, cmd({ type: "update_level", levelId: "L1", elevationMm: mm })));
      for (const keep of [false, true]) {
        const [message = "", object] = refusal(m, text, { keep }).split("\n");
        expect(object).toBe(`level "Level 1": raised since the import, from 0 to ${mm} mm, with imported objects on it`);
        expect(message).toContain(why);
        expect(message).not.toMatch(/likely reason|Not one object|placed elsewhere/);
      }
    });

    it("a level the import made: raised it stops, once in the list; renamed as well, both are said", () => {
      const m = importInto(hostModel(), text);
      const its = (x: ModelState) => broken({ ...x, elements: { ...x.elements, [stored.id]: as({ ...m.stored, id: stored.id }), [m.stored.id]: as({ ...m.stored, deleted: true }) } });
      const id = madeLevel(m.model);
      const up = refusal(its(run(m.model, cmd({ type: "update_level", levelId: id, elevationMm: 3620 }))), text, { keep: true });
      expect(up.split("\n").filter((l) => l.startsWith('level "Level 2"'))).toEqual(['level "Level 2": raised since the import, from 3500 to 3620 mm, with imported objects on it']);
      const both = refusal(its(run(m.model, rename(id, "Upper", { elevationMm: 3620 }))), text, { keep: true });
      expect(both).toContain('level "Upper": raised since the import, from 3500 to 3620 mm');
      expect(both).toMatch(/level "Upper" \(.*: edited since the import: differs in .*name/);
    });

    it("a raised level nothing of the file stands on: goes through", () => {
      const roof = importInto(run(hosted, cmd({ type: "create_level", levelId: "R", name: "Roof", elevationMm: 9000 })), text);
      const m = run(roof.model, cmd({ type: "update_level", levelId: "R", elevationMm: 9500 }));
      expect(textFrom(back(broken({ ...m, elements: { ...m.elements, [stored.id]: as({ ...roof.stored, id: stored.id }), ...(roof.stored.id === stored.id ? {} : { [roof.stored.id]: as({ ...roof.stored, deleted: true }) }) } }), text))).toBe(text);
    });

    it("a --base-placement that differs from the recorded place: stops and gives both", () => {
      const linked = importInto(hosted, text, "v1", LINK);
      const its = broken({ ...linked.model, elements: { ...linked.model.elements, [stored.id]: as({ ...linked.stored, id: stored.id }), [linked.stored.id]: as({ ...linked.stored, deleted: true }) } });
      expect(textFrom(back(its, text))).toBe(text);
      for (const keep of [false, true]) {
        const words = refusal(its, text, { keep, placement: { ...LINK, dx: LINK.dx + 500 } });
        expect(words).toContain("The import kept where the link sat: 12.3456,-7.0123,0,30");
        expect(words).toContain("--base-placement says 12.8456,-7.0123,0,30, and no untouched object shows that it sat there");
        expect(words).toContain(why);
      }
    });

    it("a renamed level of the model's own still goes through and is named with its old name", () => {
      const r = back(broken(run(model, rename("L1", "Ground"))), text);
      expect(textFrom(r)).toBe(text);
      expect(said(r)).toContain('(renamed since the import; it was "Level 1")');
    });
  });

  it("every object moved by one shift: isn't taken for a moved link, with or without that shift given", () => {
    const plain = (() => { const t = IfcText.start(); t.storey("Level 1", 0); for (const [n, x] of [["One", 0], ["Two", 4000]] as const) t.product("Level 1", "IFCFURNISHINGELEMENT", n, [x, 0, 0], t.body([t.extrude(t.rect(900, 600), 750)])); return t.text(); })();
    const m = importInto(hostModel(), plain);
    const moved = patched(move(move(m.model, byName(m.model, plain, "One"), 300, 0), byName(m.model, plain, "Two"), 300, 0), m.stored.id, { leftOut: ["grids"] });
    const shift: BasePlacement = { dx: 300, dy: 0, dz: 0, rotationDeg: 0 };
    // Without the record that place is taken, and the edit is lost.
    expect(textFrom(back(bare(moved), plain, { placement: shift }))).toBe(plain);
    expect(refusal(moved, plain, { placement: shift })).toContain("The import kept where the link sat: 0,0,0,0");
    const words = refusal(moved, plain);
    expect(words).toContain("If you moved every object yourself");
    expect(words).not.toContain("Try --base-placement");
    const wrong = patched(m.model, m.stored.id, { file: { ...(rec(m.stored).file as object), placement: LINK } });
    expect(refusal(wrong, plain)).toContain("not one object is where the file has it, with the link where it says");
  });

  it("a recorded place that untouched objects disprove: the one they show is asked for, taken when given, and named", () => {
    const wrong = patched(model, stored.id, { file: { ...(rec(stored).file as object), placement: LINK } });
    expect(refusal(wrong, text)).toMatch(/elsewhere when it was imported than the import's record says: 12\.3456,-7\.0123,0,30\. Try --base-placement 0,0,0,0/);
    const r = back(wrong, text, { placement: { dx: 0, dy: 0, dz: 0, rotationDeg: 0 } });
    expect(textFrom(r)).toBe(text);
    expect(said(r)).toContain("The import's record has the link at 12.3456,-7.0123,0,30, but objects nobody touched read back with it at 0,0,0,0");
  });

  it("a level now at the height the file has: named, in the error when what stands on it no longer fits", () => {
    const near = importInto(hostModel([{ id: "L1", name: "Level 1", elevationMm: 30 }, { id: "L2", name: "Level 2", elevationMm: 3500 }]), text);
    const m = patched(run(near.model, cmd({ type: "update_level", levelId: "L1", elevationMm: 0 })), near.stored.id, { leftOut: ["grids"] });
    expect(refusal(m, text)).toMatch(/lowered since the import, from 30 to 0 mm, with imported objects on it\. The file has it at the height it has now/);
  });

  it("a level the import made that was renamed is given, where the reason is only guessed", () => {
    const m = importInto(hostModel(), text);
    const id = madeLevel(m.model);
    const swap = run(m.model, rename("L1", "x"), rename(id, "Level 1"), rename("L1", "Level 2"));
    const broken = (x: ModelState) => patched(x, m.stored.id, { leftOut: ["grids"] });
    // Reading the file again doesn't make that level, since the other has its name now.
    expect(refusal(broken(swap), text)).toMatch(/level "Level 1" \(.*\): edited since the import, and reading this file again doesn't give this object/);
    // With an object that doesn't read back, that alone would blame the other level.
    const marked = scene("mm", (t, _k, ids) => t.pset("Pset_Own", [ids.diffuser ?? 0], { Kind: "x" }));
    const its = importInto(hostModel(), marked);
    const off = refusal(patched(run(its.model, rename("L1", "x"), rename(madeLevel(its.model), "Level 1"), rename("L1", "Level 2")), its.stored.id, { leftOut: ["grids"] }), marked);
    expect(off).toContain("the likely reason is a level changed after the import");
    expect(off).toMatch(/The import's record shows this was edited since: level "Level 1" \(.*\) \(its storey in the file is "Level 2"\)\./);
    const up = refusal(broken(run(swap, cmd({ type: "update_level", levelId: id, elevationMm: 3620 }))), text, { keep: true });
    expect(up.split("\n")[1]).toBe('level "Level 1": raised since the import, from 3500 to 3620 mm, with imported objects on it');
  });

  it("another change stops it: the edits the record shows are given too", () => {
    const m = patched(patched(recoloured(model, "Brick"), byName(model, text, "Table").id, { width: 1 }), stored.id, { leftOut: ["grids"] });
    const words = refusal(m, text, { keep: true });
    expect(words).toMatch(/1 change can't be written.*The import's record shows this was edited since: material "Brick"/);
    expect(words).not.toContain("the file may have been edited");
  });

  const whole = (m: ModelState) => patched(m, stored.id, { leftOut: ["grids"] });
  /** A second record that has `el` in the model's levels and materials of then, with other `fields`. */
  const second = (m: ModelState, el: Rec, fields: object = {}) => {
    const first = rec(m.elements[stored.id]);
    const met = (first.met as Rec[]).map((was) => (was.id === el.id ? { ...was, ...(el.entry ? { entry: el.entry } : { name: el.name, elevationMm: el.elevationMm }) } : was));
    return { ...m, elements: { ...m.elements, "imp.v1.import.ffffffffffffffff": as({ ...first, id: "imp.v1.import.ffffffffffffffff", met, ...fields }) } };
  };
  const listedTimes = (words: string, start: string) => words.split("\n").filter((l) => l.startsWith(start)).length;

  it("two records that disagree on a material or a height: no edit is known", () => {
    const edited = recoloured(model, "Brick");
    expect(textFrom(back(second(edited, entryNamed(edited, "Brick")), text))).toBe(text);
    const raised = run(model, cmd({ type: "update_level", levelId: "L1", elevationMm: 30 }));
    expect(refusal(second(raised, rec(raised.elements.L1)), text)).not.toContain("raised since the import");
    // One of another file says nothing about this one.
    const other = { file: { ...(rec(stored).file as object), digest: sha384("another file") } };
    expect(refusal(second(edited, entryNamed(edited, "Brick"), other), text)).toContain('material "Brick": edited since the import');
  });

  /** The same import again, with the model's level at `mm` then. */
  const heights = (m: ModelState, ...mm: number[]) => mm.reduce((x, h, i) => (i === 0 ? patched(x, stored.id, { met: (rec(stored).met as Rec[]).map((was) => (was.id === "L1" ? { ...was, elevationMm: h } : was)) }) : second(x, { id: "L1", kind: "level", name: "Level 1", elevationMm: h } as Rec)), m);
  it.each([[30, "raised or lowered"], [60, "raised"], [-10, "lowered"]])("two records that disagree on a level's height, now at %s mm: both heights are given", (mm, how) => {
    const m = run(model, cmd({ type: "update_level", levelId: "L1", elevationMm: mm }));
    for (const [a, b] of [[0, 40], [40, 0]] as const) {
      expect(refusal(heights(m, a, b), text).split("\n")[1]).toBe(`level "Level 1": ${how} since the import, to ${mm} mm (the import's records disagree on where it was: ${a} and ${b} mm), with imported objects on it`);
    }
  });

  it("two records that disagree on a level's height, now at one of the two: named when the export stops", () => {
    const m = run(model, cmd({ type: "update_level", levelId: "L1", elevationMm: 40 }));
    const words = refusal(heights(m, 0, 40), text);
    expect(words).toContain(`The import's records disagree on a level's height: level "Level 1" at 0 and 40 mm, and it is at 40 mm now.`);
    expect(words).not.toMatch(/(raised|lowered) since/);
    // One that nothing of the file stands on can't be the reason.
    const roof = as({ id: "R", kind: "level", version: 0, authoredRev: {}, name: "Roof", elevationMm: 9000 });
    const withRoof = { ...m, elements: { ...m.elements, R: roof } };
    const knows = (x: ModelState, id: string, mm: number) => patched(x, id, { met: [...(rec(x.elements[id]).met as Rec[]), { id: "R", kind: "level", name: "Roof", elevationMm: mm }] });
    const roofs = refusal(knows(knows(heights(withRoof, 0, 40), stored.id, 9000), "imp.v1.import.ffffffffffffffff", 9500), text);
    expect(roofs).toContain('level "Level 1" at 0 and 40 mm');
    expect(roofs).not.toContain("Roof");
  });

  it("a level only one of two records knows: no height is taken for the one it had", () => {
    const m = heights(run(model, cmd({ type: "update_level", levelId: "L1", elevationMm: 60 })), 0, 40);
    const without = patched(m, "imp.v1.import.ffffffffffffffff", { met: (rec(m.elements["imp.v1.import.ffffffffffffffff"]).met as Rec[]).filter((el) => el.id !== "L1") });
    expect(refusal(without, text)).not.toMatch(/(raised|lowered) since/);
  });

  it("a level moved by a tenth of a millimetre or less: named beside another version of MutinyBIM", () => {
    const floor = scene("mm", (t) => t.pset("Pset_Slab", [t.product("Level 1", "IFCSLAB", "Floor", [0, 20_000, -250], t.body([t.extrude(t.polygon([[0, 0], [6000, 0], [6000, 5000], [0, 5000]]), 250)]), ".FLOOR.")], { FireRating: "1 HR" }));
    const own = importInto(TWO(), floor);
    const m = (mm: number) => patched(run(own.model, rename("L1", "Attic", { elevationMm: mm })), own.stored.id, { leftOut: ["grids"] });
    for (const mm of [0.05, 0.08, 0.1]) {
      const words = refusal(m(mm), floor);
      expect(words).toContain(`so another version of MutinyBIM read it, or a level was raised or lowered a little since: level "Attic", from 0 to ${mm} mm.`);
    }
    // Without the heights of then there is no level to name.
    expect(refusal(patched(m(0.1), own.stored.id, { leftOut: ["met"], met: undefined }), floor)).toContain("or a level was raised or lowered a little since. No file");
  });

  it("each edit is listed once, also when the file gives a material of that id, or reading it again doesn't lead to it", () => {
    const same = importInto(run(TWO(), cmd({ type: "save_catalog_entry", entry: { type: "material", id: "project.brick", name: "Brick", color: "#222222" } })), text);
    expect(listedTimes(refusal(patched(recoloured(same.model, "Brick"), same.stored.id, { leftOut: ["grids"] }), text), 'material "Brick"')).toBe(1);
    const brick = entryNamed(model, "Brick");
    const renamed = refusal(whole(patched(model, brick.id, { entry: { ...brick.entry, name: "Mine" } })), text);
    expect(listedTimes(renamed, 'material "Mine"')).toBe(1);
    expect(renamed).toContain('material "Mine": edited since the import: differs in name');
    expect(listedTimes(refusal(whole(recoloured(model, "Concrete")), text), 'material "Concrete"')).toBe(1);
  });

  it("a material of the model's own whose id the import only wanted may be edited", () => {
    const m = importInto(run(hosted, cmd({ type: "save_catalog_entry", entry: { type: "material", id: "project.concrete", name: "Old stuff", color: "#333333" } })), text);
    expect((m.read.met ?? []).map((el) => el.id)).toContain("etype:material:PROJECT.CONCRETE");
    const broken = patched(recoloured(m.model, "Old stuff"), m.stored.id, { leftOut: ["grids"] });
    expect(textFrom(back(broken, text))).toBe(text);
  });

  it("a type nobody edited that this version reads otherwise isn't called edited", () => {
    const typed = scene("mm", (t, _k, ids) => t.type("IFCAIRTERMINALTYPE", "Diffuser type", [ids.diffuser ?? 0]));
    const older = reading((e) => (e.kind === "part_type" ? { ...e, definition: { ...(e.definition as object), description: "Old" } } : e));
    const m = importInto(hostModel(), typed, "v1", undefined, {}, older);
    const words = refusal(patched(m.model, m.stored.id, { leftOut: ["grids"] }), typed);
    expect(words).toContain("1 that can't be told from an edit");
    expect(words).not.toContain("edited since the import");
    const type = Object.values(m.model.elements).find((e) => e.kind === "part_type");
    const edited = patched(m.model, type?.id ?? "", { definition: { ...(rec(type).definition as object), name: "Mine" } });
    expect(refusal(patched(edited, m.stored.id, { leftOut: ["grids"] }), typed)).toMatch(/1 edited since the import[^]*edited since the import: differs in definition/);
  });

  it("both ways stop: the edits the record shows are given with the other reason", () => {
    const m = patched(run(recoloured(model, "Brick"), rename("L1", "x"), rename("L2", "Level 1"), rename("L1", "Level 2")), stored.id, { leftOut: ["grids"] });
    const words = refusal(m, text);
    expect(words).toContain("the likely reason is a level changed after the import");
    expect(words).toContain('The import\'s record shows this was edited since: material "Brick"');
    expect(words).toContain("it was too big to keep whole");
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
