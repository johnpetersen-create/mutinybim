/**
 * @jest-environment node
 *
 * `exportIfcOntoBase` for a slab an earlier version squared off (it drew a floor with a slanted edge as a flat slab)
 * and this one keeps in its exact shape, as a part. Nobody edited it, so it doesn't stop the export; an edit to it still
 * does. Every file here is made up.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { keptSetsFingerprint, type BimElement, type Command, type ModelState } from "@permitzip/bim-kernel";
import { withoutGroupPhasesAndStage } from "../../bim-kernel/src/import/kept-sets";
import { IfcBaseRefusal, exportIfcOntoBase, type IfcBaseExportResult } from "../src";
import { bytesOfText, textOfBytes } from "../src/step-patch";
import { names, scene, type Unit } from "./base-fixtures";
import { hostModel, type IfcText } from "./i9-fixtures";
import { importInto, run } from "./record-fixtures";

beforeAll(() => installFirstPartyAddOns());

type P3 = readonly [number, number, number];
type Shape = "one edge" | "all edges";
/** A 6 x 4 m floor 200 thick, as one closed mesh, whose far edge (or every edge, which no prism has) leans in by 16 at the top. */
function floor(t: IfcText, k: number, shape: Shape): number {
  const low: P3[] = [[0, 0, 0], [6000, 0, 0], [6000, 4000, 0], [0, 4000, 0]];
  const high = low.map(([x, y]): P3 => (shape === "one edge" ? [x, y === 4000 ? 3984 : y, 200] : [x === 0 ? 16 : 5984, y === 0 ? 16 : 3984, 200]));
  const sides = low.map((p, i): P3[] => {
    const j = (i + 1) % 4;
    return [p, low[j] ?? p, high[j] ?? p, high[i] ?? p];
  });
  const faces = [[...low].reverse(), high, ...sides].map((loop) => `#${t.add("IFCFACE", `(#${t.add("IFCFACEOUTERBOUND", `#${t.add("IFCPOLYLOOP", `(${loop.map(([x, y, z]) => `#${t.pt(x * k, y * k, z * k)}`).join(",")})`)},.T.`)})`)}`);
  return t.body([t.add("IFCFACETEDBREP", `#${t.add("IFCCLOSEDSHELL", `(${faces.join(",")})`)}`)], "Body", "Brep");
}
/** Walls, doors and a table, with two such floors beside them. */
const file = (sets: boolean, unit: Unit = "mm", shape: Shape = "one edge"): string => scene(unit, (t, k) => {
  for (const [name, y] of [["Floor", 20_000], ["Floor 2", 30_000]] as const) {
    const slab = t.product("Level 1", "IFCSLAB", name, [0, y * k, 0], floor(t, k, shape), ".FLOOR.", { tag: name });
    if (sets) t.pset("Pset_SlabCommon", [slab], { Reference: name });
  }
});
const as = (el: object): BimElement => el as unknown as BimElement;
const without = (m: ModelState, drop: (el: BimElement) => boolean): ModelState => ({ ...m, elements: Object.fromEntries(Object.entries(m.elements).filter(([, el]) => !drop(el))) });

/** What an earlier version made of the floors: flat slabs, with no type and no mesh file. */
const squaredOff = (text: string) => (m: ModelState): ModelState => {
  const ids = names(text);
  const types = new Set<string>();
  const slabs = (["Floor", "Floor 2"] as const).map((name): BimElement => {
    const part = Object.values(m.elements).find((el) => el.kind === "part" && el.provenance?.ifcGlobalId === ids.get(name));
    if (part?.kind !== "part" || !part.provenance) throw new Error(`${name} didn't come in as a part`);
    types.add(part.typeId);
    const y = name === "Floor" ? 20_000 : 30_000;
    const outline = [{ x: 0, y: y + 4000 }, { x: 6000, y: y + 4000 }, { x: 6000, y }, { x: 0, y }];
    const { ifcSetsOf: mark, ...from } = part.provenance;
    const { id, version, authoredRev, groupId, phaseCreated, partition, levelId } = part;
    const slab = as({
      id, version, authoredRev, ...(groupId ? { groupId } : {}), ...(phaseCreated ? { phaseCreated } : {}), partition: { ...partition, discipline: "structure" }, kind: "slab", outline, thickness: 200,
      placement: { kind: "area", levelId, outline, offsetMm: 200, vertical: "top" }, classId: "arch.slab", classSource: "recognised", schemaVersion: 2,
      provenance: { ...from, ifcSubtype: { entity: "IfcSlab", predefinedType: "FLOOR", classId: "arch.slab" } },
    });
    return mark === undefined ? slab : as({ ...slab, provenance: { ...(Reflect.get(slab, "provenance") as object), ifcSetsOf: keptSetsFingerprint(withoutGroupPhasesAndStage(slab)) } });
  });
  const rest = without(m, (el) => types.has(el.id) || String(el.kind) === "mesh_file");
  return { ...rest, elements: { ...rest.elements, ...Object.fromEntries(slabs.map((el) => [el.id, el])) } };
};
const old = (sets: boolean, host: ModelState = hostModel(), unit: Unit = "mm", shape: Shape = "one edge") => {
  const text = file(sets, unit, shape);
  const { model, stored, read } = importInto(host, text, "v1", undefined, { meshFiles: true }, squaredOff(text));
  const idOf = (name: string): string => Object.values(model.elements).find((el) => "provenance" in el && el.provenance?.ifcGlobalId === names(text).get(name))?.id ?? "";
  return { text, model, stored, read, slab: idOf("Floor"), table: idOf("Table") };
};
const bare = (m: ModelState): ModelState => without(m, (el) => String(el.kind) === "ifc_import");
const patched = (m: ModelState, id: string, fields: object): ModelState => ({ ...m, elements: { ...m.elements, [id]: as({ ...m.elements[id], ...fields }) } });
const cmd = (command: object): Command => command as Command;
const back = (m: ModelState, text: string, keep = false): IfcBaseExportResult => exportIfcOntoBase({ model: JSON.parse(JSON.stringify(m)) as ModelState, base: bytesOfText(text), ...(keep ? { keepOriginal: true } : {}) });
function refusal(m: ModelState, text: string, keep = false): string {
  try {
    back(m, text, keep);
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
    for (const since of [{ groupId: undefined }, { phaseCreated: undefined }, { phaseDemolished: "later" }, { constructionStageId: "shell" }]) expect(refusal(patched(model, slab, since), text, true)).toContain('IfcSlab "Floor" (');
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
