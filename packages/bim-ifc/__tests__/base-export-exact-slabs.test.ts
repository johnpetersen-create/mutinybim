/**
 * @jest-environment node
 *
 * `exportIfcOntoBase` for a slab an earlier version squared off (it drew a floor with a slanted edge as a flat slab)
 * and this one keeps in its exact shape, as a part. Nobody edited it, so it doesn't stop the export; an edit to it still
 * does. Every file here is made up.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { keptSetsFingerprint, meshFileIdsOf, type BimElement, type Command, type ModelState } from "@permitzip/bim-kernel";
import { withoutGroupPhasesAndStage } from "../../bim-kernel/src/import/kept-sets";
import { IfcBaseRefusal, exportIfcOntoBase, type BasePlacement, type IfcBaseExportResult } from "../src";
import { bytesOfText, textOfBytes } from "../src/step-patch";
import { LINK, names, scene, type Unit } from "./base-fixtures";
import { hostModel, type IfcText } from "./i9-fixtures";
import { importInto, run } from "./record-fixtures";

beforeAll(() => installFirstPartyAddOns());

type P3 = readonly [number, number, number];
type Shape = "one edge" | "all edges" | "none";
/** What another version of the file has otherwise for the first floor, mm. */
interface Other { readonly y?: number; readonly z?: number; readonly wide?: number; readonly thick?: number }

/** `low` joined to `high` as one closed mesh. */
function solid(t: IfcText, k: number, low: readonly P3[], high: readonly P3[]): number {
  const sides = low.map((p, i): P3[] => {
    const j = (i + 1) % low.length;
    return [p, low[j] ?? p, high[j] ?? p, high[i] ?? p];
  });
  const faces = [[...low].reverse(), high, ...sides].map((loop) => `#${t.add("IFCFACE", `(#${t.add("IFCFACEOUTERBOUND", `#${t.add("IFCPOLYLOOP", `(${loop.map(([x, y, z]) => `#${t.pt(x * k, y * k, z * k)}`).join(",")})`)},.T.`)})`)}`);
  return t.body([t.add("IFCFACETEDBREP", `#${t.add("IFCCLOSEDSHELL", `(${faces.join(",")})`)}`)], "Body", "Brep");
}
/** A 6 x 4 m floor 200 thick whose far edge (or every edge, which no prism has) leans in by 16 at the top. */
function floor(t: IfcText, k: number, shape: Shape, { wide = 0, thick = 0 }: Other): number {
  const [w, h] = [6000 + wide, 200 + thick];
  const low: P3[] = [[0, 0, 0], [w, 0, 0], [w, 4000, 0], [0, 4000, 0]];
  const lean = shape === "none" ? 0 : 16;
  return solid(t, k, low, low.map(([x, y]): P3 => (shape === "all edges" ? [x === 0 ? lean : w - lean, y === 0 ? lean : 4000 - lean, h] : [x, y === 4000 ? 4000 - lean : y, h])));
}
/** Walls, doors and a table, with two such floors beside them, and a lump that comes in as a mesh file. */
const file = (sets: boolean, unit: Unit = "mm", shape: Shape = "one edge", other: Other = {}): string => scene(unit, (t, k) => {
  for (const [name, y] of [["Floor", 20_000], ["Floor 2", 30_000]] as const) {
    const o = name === "Floor" ? other : {};
    const slab = t.product("Level 1", "IFCSLAB", name, [0, (y + (o.y ?? 0)) * k, (o.z ?? 0) * k], floor(t, k, shape, o), ".FLOOR.", { tag: name });
    if (sets) t.pset("Pset_SlabCommon", [slab], { Reference: name });
  }
  t.product("Level 1", "IFCBUILDINGELEMENTPROXY", "Lump", [40_000 * k, 0, 0], solid(t, k, [[0, 0, 0], [900, 0, 0], [900, 700, 0], [0, 700, 0]], [[100, 90, 400], [700, 150, 400], [650, 500, 400], [120, 430, 400]]), "$");
});
const as = (el: object): BimElement => el as unknown as BimElement;
const without = (m: ModelState, drop: (el: BimElement) => boolean): ModelState => ({ ...m, elements: Object.fromEntries(Object.entries(m.elements).filter(([, el]) => !drop(el))) });

const placed = (p: { readonly x: number; readonly y: number }, link: BasePlacement = { dx: 0, dy: 0, dz: 0, rotationDeg: 0 }) => {
  const a = (link.rotationDeg * Math.PI) / 180;
  return { x: Math.round((link.dx + p.x * Math.cos(a) - p.y * Math.sin(a)) * 10) / 10, y: Math.round((link.dy + p.x * Math.sin(a) + p.y * Math.cos(a)) * 10) / 10 };
};
/** What an earlier version made of the floors: flat slabs, with no type and no mesh file. */
const squaredOff = (text: string, link?: BasePlacement) => (m: ModelState): ModelState => {
  const ids = names(text);
  const drop = new Set<string>();
  const slabs = (["Floor", "Floor 2"] as const).map((name): BimElement => {
    const part = Object.values(m.elements).find((el) => el.kind === "part" && el.provenance?.ifcGlobalId === ids.get(name));
    if (part?.kind !== "part" || !part.provenance) throw new Error(`${name} didn't come in as a part`);
    const type = m.elements[part.typeId];
    for (const id of [part.typeId, ...(type?.kind === "part_type" ? meshFileIdsOf(type.definition) : [])]) drop.add(id);
    const y = name === "Floor" ? 20_000 : 30_000;
    const outline = [{ x: 0, y: y + 4000 }, { x: 6000, y: y + 4000 }, { x: 6000, y }, { x: 0, y }].map((p) => placed(p, link));
    const { ifcSetsOf: mark, ...from } = part.provenance;
    const { id, version, authoredRev, groupId, phaseCreated, partition, levelId } = part;
    const slab = as({
      id, version, authoredRev, ...(groupId ? { groupId } : {}), ...(phaseCreated ? { phaseCreated } : {}), partition: { ...partition, discipline: "structure" }, kind: "slab", outline, thickness: 200,
      placement: { kind: "area", levelId, outline, offsetMm: 200, vertical: "top" }, classId: "arch.slab", classSource: "recognised", schemaVersion: 2,
      provenance: { ...from, ifcSubtype: { entity: "IfcSlab", predefinedType: "FLOOR", classId: "arch.slab" } },
    });
    return mark === undefined ? slab : as({ ...slab, provenance: { ...(Reflect.get(slab, "provenance") as object), ifcSetsOf: keptSetsFingerprint(withoutGroupPhasesAndStage(slab)) } });
  });
  const rest = without(m, (el) => drop.has(el.id));
  return { ...rest, elements: { ...rest.elements, ...Object.fromEntries(slabs.map((el) => [el.id, el])) } };
};
const old = (sets: boolean, host: ModelState = hostModel(), unit: Unit = "mm", shape: Shape = "one edge", link?: BasePlacement) => {
  const text = file(sets, unit, shape);
  const { model, stored, read } = importInto(host, text, "v1", link, { meshFiles: true }, squaredOff(text, link));
  const idOf = (name: string): string => Object.values(model.elements).find((el) => "provenance" in el && el.provenance?.ifcGlobalId === names(text).get(name))?.id ?? "";
  return { text, model, stored, read, slab: idOf("Floor"), table: idOf("Table") };
};
const bare = (m: ModelState): ModelState => without(m, (el) => String(el.kind) === "ifc_import");
const patched = (m: ModelState, id: string, fields: object): ModelState => ({ ...m, elements: { ...m.elements, [id]: as({ ...m.elements[id], ...fields }) } });
const cmd = (command: object): Command => command as Command;
const back = (m: ModelState, text: string, keep = false, placement?: BasePlacement): IfcBaseExportResult => exportIfcOntoBase({ model: JSON.parse(JSON.stringify(m)) as ModelState, base: bytesOfText(text), ...(keep ? { keepOriginal: true } : {}), ...(placement ? { placement } : {}) });
function refusal(m: ModelState, text: string, keep = false, placement?: BasePlacement): string {
  try {
    back(m, text, keep, placement);
  } catch (err) {
    if (err instanceof IfcBaseRefusal) return [err.message, ...err.objects.map((o) => `${o.object}: ${o.why}`)].join("\n");
    throw err;
  }
  return "it went through";
}

describe.each([["with", true], ["without", false]] as const)("a slab that was squared off, %s property sets", (_name, sets) => {
  it.each<[Unit, Shape]>([["mm", "one edge"], ["mm", "all edges"], ["in", "one edge"], ["in", "all edges"]])("goes through by the import's record, and the report names it (%s, %s slanted)", (unit, shape) => {
    const { text, model } = old(sets, hostModel(), unit, shape);
    const before = JSON.stringify(model);
    const r = back(model, text);
    expect(textOfBytes(r.bytes)).toBe(text);
    expect(r.report.warnings.join("\n")).toMatch(/Not edited since the import, but this version of MutinyBIM reads them otherwise: IfcSlab "Floor" \(\w+\), IfcSlab "Floor 2"/);
    expect([r.report.missing, r.report.missingRecords, r.report.keptOriginal]).toEqual([[], [], []]);
    // Again, from the same model and from the file that was written.
    expect(back(model, textOfBytes(r.bytes))).toEqual(r);
    expect(JSON.stringify(model)).toBe(before);
  });

  it("is only reported as missing when it was deleted, without a type the model never had", () => {
    const { text, model, slab } = old(sets, hostModel(), "mm", "all edges");
    const r = back(run(model, cmd({ type: "delete_elements", ids: [slab] })), text);
    expect([r.report.missing.map((o) => o.name), r.report.missingRecords]).toEqual([["Floor"], []]);
  });

  it("stays put when another object is moved", () => {
    const { text, model, table } = old(sets);
    const r = back(run(model, cmd({ type: "move_elements", ids: [table], delta: { x: 500, y: 0 } })), text);
    expect(r.report.moved.map((o) => o.name)).toEqual(["Table"]);
    expect(textOfBytes(r.bytes)).not.toBe(text);
  });

  it("goes through on a level that was renamed, and with a lock, which the report counts", () => {
    const { text, model, slab } = old(sets);
    const r = back(run(model, cmd({ type: "update_level", levelId: "L1", name: "Ground" }), cmd({ type: "set_element_locks", ids: [slab], locked: true })), text);
    expect(textOfBytes(r.bytes)).toBe(text);
    expect(r.report.warnings.join("\n")).toContain('renamed since the import, from "Level 1"');
    expect(r.report.warnings.join("\n")).toMatch(/lock/i);
  });

  it("goes through with the phase and group that were active at the import, and not with another since", () => {
    const host = run(hostModel(), cmd({ type: "create_group", groupId: "east", name: "East" }), cmd({ type: "create_phase", phaseId: "later", name: "Later" }), cmd({ type: "set_active_group", groupId: "east" }), cmd({ type: "set_active_phase", phaseId: "later" }));
    const { text, model, slab } = old(sets, host);
    expect(model.elements[slab]).toMatchObject({ groupId: "east", phaseCreated: "later" });
    expect(textOfBytes(back(model, text).bytes)).toBe(text);
    for (const since of [{ groupId: undefined }, { phaseCreated: undefined }, { phaseDemolished: "later" }, { constructionStageId: "shell" }]) {
      expect(refusal(patched(model, slab, since), text, true)).toMatch(new RegExp(`IfcSlab "Floor" \\(\\w+\\): apart from [A-Za-z, ]*${Object.keys(since).join("")}[A-Za-z, ]* it is as it was imported`));
    }
    // Without the record nothing says which were active then.
    expect(refusal(bare(model), text, true)).toContain(sets ? "apart from groupId, phaseCreated it is as it was imported" : "differs in: groupId, phaseCreated");
  });

  it("still stops when it was edited, with --keep-original too, and names that one and not the other", () => {
    const { text, model, slab } = old(sets);
    const held = model.elements[slab];
    const get = (key: string): object => Reflect.get(held ?? {}, key) as object;
    const from = get("provenance");
    const edits: Readonly<Record<string, ModelState>> = {
      thicker: run(model, cmd({ type: "set_element_thickness", elementIds: [slab], thicknessMm: 260 })),
      "given a mark": run(model, cmd({ type: "set_element_values", elementIds: [slab], values: { mark: "Mine" } })),
      "given a material": run(model, cmd({ type: "set_element_values", elementIds: [slab], values: { "material.id": "architecture.wood_oak" } })),
      "given a class": run(model, cmd({ type: "set_element_class", elementIds: [slab], classId: "arch.slab" })),
      "given a type": patched(model, slab, { typeId: "my.type" }),
      "a thicker edge": run(model, cmd({ type: "set_slab_edge_thickening", slabId: slab, thickeningId: "e1", thickening: { edge: 0, widthMm: 300, depthMm: 200 } })),
      "on another level": patched(run(model, cmd({ type: "create_level", levelId: "L9", name: "Roof", elevationMm: 9000 })), slab, { placement: { ...get("placement"), levelId: "L9" } }),
      "in another zone": patched(model, slab, { partition: { ...get("partition"), zone: "Z2" } }),
      "other property sets": patched(model, slab, { provenance: { ...from, ifcSets: [{ name: "Mine", kind: "properties", properties: [{ name: "A", value: { kind: "single", value: 1 } }] }] } }),
      "a shared property set that isn't there": patched(model, slab, { provenance: { ...from, ifcSets: [...((Reflect.get(from, "ifcSets") as object[] | undefined) ?? []), { shared: "imp.v1.nothing" }] } }),
      "from another object": patched(model, slab, { provenance: { ...from, ifcGlobalId: "0000000000000000000zzz" } }),
      "with a hole in it": patched(model, slab, { placement: { ...get("placement"), holes: [[{ x: 1000, y: 21_000 }, { x: 1000, y: 21_500 }, { x: 1500, y: 21_500 }, { x: 1500, y: 21_000 }]] } }),
    };
    for (const [what, m] of Object.entries(edits)) {
      const said = refusal(m, text, true);
      expect([what, said]).toEqual([what, expect.stringContaining('IfcSlab "Floor" (')]);
      // Where its source or property sets differ, the record can't be gone by, and the other needs the option too.
      if (!/set|object/.test(what)) expect(said.split("\n").slice(1)).toEqual([expect.stringMatching(/^IfcSlab "Floor" \(\w+\): no longer as it was imported: it was edited here$/)]);
      expect([what, refusal(bare(m), text, true)]).toEqual([what, expect.stringContaining('IfcSlab "Floor" (')]);
    }
  });

  it("stops when its level was raised, by less than places are rounded to as well", () => {
    const { text, model } = old(sets);
    for (const elevationMm of [300, 0.05]) {
      const said = refusal(patched(model, "L1", { elevationMm }), text, true);
      expect(said).toContain(`level "Level 1": raised since the import, from 0 to ${elevationMm} mm`);
    }
    expect(refusal(bare(run(model, cmd({ type: "update_level", levelId: "L1", elevationMm: 300 }))), text, true)).not.toBe("it went through");
  });

  it("with a record that has its level twice, in either order, goes as without one", () => {
    const { text, model, stored, read } = old(sets);
    const met = read.met ?? [];
    const level = met.find((el) => el.id === "L1");
    if (!level) throw new Error("no copy of the level");
    const raised = run(model, cmd({ type: "update_level", levelId: "L1", elevationMm: 300 }));
    for (const copies of [[...met, { ...level, elevationMm: 300 }], [{ ...level, elevationMm: 300 }, ...met]]) {
      expect(refusal(patched(model, stored.id, { met: copies }), text)).toContain("record of this import is damaged");
      expect(refusal(patched(raised, stored.id, { met: copies }), text, true)).not.toBe("it went through");
    }
  });
});

it("a fingerprint of the slab that doesn't fit, or none, is no proof", () => {
  const { text, model, stored, read, slab } = old(false);
  const { [slab]: own, ...others } = read.made ?? {};
  expect(own).toBeDefined();
  for (const made of [others, { ...others, [slab]: "another" }]) expect(refusal(patched(model, stored.id, { made }), text, true)).toContain('IfcSlab "Floor" (');
});

it.each<Shape>(["one edge", "all edges"])("without the import's record it needs --keep-original, and only with property sets (%s slanted)", (shape) => {
  const { text, model } = old(true, hostModel(), "mm", shape);
  expect(refusal(bare(model), text)).toMatch(/add --keep-original[^]*IfcSlab "Floor" \(/);
  const r = back(bare(model), text, true);
  expect(textOfBytes(r.bytes)).toBe(text);
  expect(r.report.keptOriginal).toEqual([expect.stringContaining('IfcSlab "Floor" ('), expect.stringContaining('IfcSlab "Floor 2" (')]);
  const plain = old(false, hostModel(), "mm", shape);
  expect(refusal(bare(plain.model), plain.text, true)).toContain('IfcSlab "Floor" (');
});

describe.each<[Unit, Shape]>([["mm", "one edge"], ["mm", "all edges"], ["in", "one edge"], ["in", "all edges"]])("without the import's record, in another version of the file (%s, %s slanted)", (unit, shape) => {
  it.each<[string, Other]>([["moved", { y: 5000 }], ["moved a little", { y: 0.3 }], ["wider", { wide: 3000 }], ["raised", { z: 150 }], ["thicker", { thick: 50 }]])("a squared-off slab that is %s there stops, with --keep-original too", (_what, other) => {
    const { model } = old(true, hostModel(), unit, shape);
    const said = refusal(bare(model), file(true, unit, shape, other), true);
    expect(said).toContain("this isn't the file that was imported, or it was edited since");
    expect(said).toMatch(/IfcSlab "Floor" \(\w+\): its box in the file is up to [\d.]+ mm from the slab's/);
    expect(said).not.toContain('IfcSlab "Floor 2"');
  });
});

it("without the record, only the box of a slab is compared, and the report says so", () => {
  const { text, model } = old(true);
  const nudged = file(true, "mm", "one edge", { y: 0.05 });
  // A floor that was flat at the import and has a slant now has the same box.
  const flat = importInto(hostModel(), file(true, "mm", "none"), "v1", undefined, { meshFiles: true }).model;
  expect(Object.values(flat.elements).filter((el) => el.kind === "slab")).toHaveLength(2);
  for (const [m, base] of [[model, text], [model, nudged], [flat, text]] as const) {
    const r = back(bare(m), base, true);
    expect(textOfBytes(r.bytes)).toBe(base);
    expect(r.report.keptOriginal).toEqual([1, 2].map(() => expect.stringContaining("only the box round it was compared with the file")));
  }
  // The record shows it is another file.
  expect(refusal(flat, text, true)).toContain("This isn't the file that was imported");
});

describe.each<Shape>(["one edge", "all edges"])("when only squared-off slabs are left of an import whose link was moved and turned (%s slanted)", (shape) => {
  const left = () => {
    const { text, model, stored } = old(true, hostModel(), "mm", shape, LINK);
    return { text, stored, model: { ...without(model, (el) => el.id.startsWith("imp.") && !["slab", "mesh_file", "part_type", "ifc_import"].includes(String(el.kind)) && el.kind !== "service_catalog"), connections: [] } };
  };
  it("they show where it sat: no place or another one stops, and the error gives the right one", () => {
    const { text, model } = left();
    const right = "--base-placement 12.3456,-7.0123,0,30";
    expect(refusal(bare(model), text, true)).toContain(right);
    expect(refusal(bare(model), text, true, { ...LINK, dx: LINK.dx + 700 })).toContain(right);
    expect(textOfBytes(back(bare(model), text, true, LINK).bytes)).toBe(text);
  });
  it("the record's place is checked against them", () => {
    const { text, model, stored } = left();
    expect(textOfBytes(back(model, text).bytes)).toBe(text);
    const record = Reflect.get(stored, "file") as object;
    expect(refusal(patched(model, stored.id, { file: { ...record, placement: { ...LINK, dx: LINK.dx + 700 } } }), text, true)).toContain("not one object is where the file has it with the link there");
  });
});
