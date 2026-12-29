/**
 * @jest-environment node
 *
 * IFC of chosen pieces (#2382): an `elements` scope writes exactly the chosen slabs, walls with what is cut in them,
 * parts, run segments and fittings, their storeys and the site, read back by the importer's own reader, and a
 * whole-model export through the format point stays byte-identical to `exportIfc`. Anything the selection can't write
 * is refused in words before a byte is written.
 *
 * The walls, parts and fittings cases fail without the second step: the IFC target refused every id but a slab's or a
 * run segment's.
 */
import { IFC_CHOSEN_SAMPLES, createShowcaseDemoModel, showcaseIfcChosenRows } from "@permitzip/bim-first-party/seed";
import { activeClassRegistry, asElementId, hostIdOf, hostVoidsOf, typicalOfGroup, withPackClasses, type BimElement, type ImportProduct, type ModelState } from "@permitzip/bim-kernel";
import { modelInForce, withModelInForce } from "@permitzip/bim-kernel/packs";
import { ExportTargetError, exportTo } from "@permitzip/bim-kernel/formats";
import { IFC_EXPORT_TARGET, danglingReferences, entityCounts, exportIfc, exportIfcSelection, readIfcSource, readStep, rootedEntities } from "../src";
import { ofType, ref, refs, text } from "./a13a-ifc-support";

const project = { id: "proj-chosen", name: "Showcase", number: "SC-1" };
const TIME_STAMP = "2026-12-24T00:00:00Z";
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

let model: ModelState;
let full: ReturnType<typeof exportIfc>;
beforeAll(() => {
  model = createShowcaseDemoModel("ifc-chosen");
  full = exportIfc({ model, project, timeStamp: TIME_STAMP });
}, 240_000);

const chosen = (ids: readonly string[], on: ModelState = model) =>
  exportTo("ifc", { model: on, project, timeStamp: TIME_STAMP, scope: { kind: "elements", ids: ids.map(asElementId) } });

it("writes a whole model through the format point byte for byte as exportIfc does", () => {
  const via = exportTo("ifc", { model, project, timeStamp: TIME_STAMP, scope: { kind: "model" } });
  expect(decode(via.bytes)).toBe(full.text);
});

it("keeps each ceiling's assigned material in both the whole model and a selection", () => {
  const expected = [
    ["clg-l1-studio", "Acoustic Ceiling Tile (2x4)"],
    ["clg-l1-reception", "Gypsum Board"],
  ] as const;
  const selection = chosen(expected.map(([id]) => id));
  for (const source of [full.text, decode(selection.bytes)]) {
    const file = readStep(source);
    const coverings = ofType(file, "IFCCOVERING");
    const links = ofType(file, "IFCRELASSOCIATESMATERIAL");
    for (const [id, name] of expected) {
      const board = coverings.find((e) => text(e, 0) === full.report.globalIds[id]);
      if (!board) throw new Error(`Missing ceiling ${id}`);
      const materials = links.filter((e) => refs(e, 4).includes(board.id)).map((e) => file.entities.get(ref(e, 5)));
      expect(materials.map((m) => [m?.type, text(m, 0)])).toEqual([["IFCMATERIAL", name]]);
    }
  }
});

it.each(IFC_CHOSEN_SAMPLES.map((s) => [s.name, s] as const))("writes the %s sample as G-926 says: its pieces, their storey and the site", (_name, sample) => {
  const out = chosen(sample.elements);
  const text = decode(out.bytes);
  const file = readStep(text);
  expect(danglingReferences(file)).toEqual([]);
  const counts = entityCounts(file);
  expect(counts.IFCSITE).toBe(1);
  expect(counts.IFCBUILDINGSTOREY).toBe(1);
  expect(counts.IFCSPACE ?? 0).toBe(0);
  // The products are the chosen ones, with the GlobalIds a whole-model export gives them. A segment or fitting brings
  // its two ports and the group it belongs to, and a window the hole it fills; none is a product of the building.
  const ids = full.report.globalIds;
  const products = rootedEntities(file).filter((e) => !/^IFC(PROJECT|SITE|BUILDING|BUILDINGSTOREY|REL.*|.*TYPE|PROPERTYSET|ELEMENTQUANTITY|COVERING|DISTRIBUTIONPORT|GROUP|OPENINGELEMENT)$/.test(e.type));
  expect(products.map((e) => e.globalId).sort()).toEqual(sample.elements.map((id) => ids[id]).sort());
  if (sample.name === "studio-fit-out") {
    expect(counts.IFCSLAB ?? 0).toBe(0);
    expect(counts.IFCWALL).toBe(1);
    expect(counts.IFCWINDOW).toBe(1);
    // The window's hole is cut in the wall it fills, as in a whole-model file.
    expect(counts.IFCOPENINGELEMENT).toBe(1);
    expect(counts.IFCRELVOIDSELEMENT).toBe(1);
    expect(counts.IFCRELFILLSELEMENT).toBe(1);
    expect(counts.IFCDUCTFITTING).toBe(1);
    expect(counts.IFCCOVERING).toBe(1);
    expect(counts.IFCDISTRIBUTIONPORT).toBe(2);
    expect(out.row.summary).toMatch(/^4 chosen products and 1 covering they carry on 1 storey, with the site/);
  } else {
    expect(counts.IFCSLAB).toBe(1);
    expect(counts.IFCWALL ?? 0).toBe(0);
    expect(counts[sample.name === "studio" ? "IFCDUCTSEGMENT" : "IFCCABLECARRIERSEGMENT"]).toBe(1);
    expect(counts.IFCCOVERING ?? 0).toBe(sample.name === "studio" ? 1 : 0);
    expect(counts.IFCDISTRIBUTIONPORT).toBe(2);
    expect(out.row.summary).toMatch(/^2 chosen products.* on 1 storey, with the site/);
  }
  // The sheet's rows are these files.
  expect(showcaseIfcChosenRows().find((r) => r.file === `${sample.name}-sample.ifc`)?.chosen).toBe(sample.elements.join(", "));
}, 120_000);

/**
 * What a smaller file can say the same way. Its storey has its own GlobalId, and what the piece joins is not in it: the
 * neighbours its ports connect to, the taps other runs make into it, and the system that groups them. The piece's own
 * two ends are compared on their own.
 */
const comparable = (p: ImportProduct | undefined) => p && { ...p, storeyId: undefined, ports: undefined, groupIds: undefined };
const ends = (p: ImportProduct | undefined) => p?.ports.filter((port) => port.name === "Start" || port.name === "End").map((port) => ({ ...port, connectedTo: undefined }));

it("reads back each chosen piece as the importer reads it from a whole-model file", () => {
  const read = (text: string) => readIfcSource(text, { sourceId: "chosen", label: "Chosen", disciplines: ["architecture"] });
  const whole = new Map(read(full.text).products.map((p) => [p.sourceId, p]));
  for (const sample of IFC_CHOSEN_SAMPLES) {
    const part = read(decode(chosen(sample.elements).bytes));
    expect(part.storeys.map((s) => [s.name, s.elevationMm])).toEqual([["Level 1", 0]]);
    for (const id of sample.elements) {
      const guid = full.report.globalIds[id];
      const mine = part.products.find((p) => p.sourceId === guid);
      const theirs = guid ? whole.get(guid) : undefined;
      expect(mine).toBeDefined();
      expect(comparable(mine)).toEqual(comparable(theirs));
      expect(ends(mine)).toEqual(ends(theirs));
      expect(mine?.groupIds.every((g) => theirs?.groupIds.includes(g))).toBe(true);
    }
  }
}, 240_000);

it("counts the chosen hole separately from the insulation a fitting carries", () => {
  const out = chosen(["showcase-hardware-wall", "showcase-hardware-hole", "sa-main-f2"]);
  const file = readStep(decode(out.bytes));
  expect(danglingReferences(file)).toEqual([]);
  expect(entityCounts(file)).toMatchObject({ IFCOPENINGELEMENT: 1, IFCWALL: 1, IFCDUCTFITTING: 1, IFCCOVERING: 1 });
  expect(out.row.summary).toMatch(/^3 chosen products and 1 covering they carry on /);
});

it.each([
  ["p001-valve-ordinary-valve", ["Start", "End"]],
  ["sa-studio-n-f1", ["Trunk"]],
] as const)("keeps %s's own port frames when its run is omitted", (id, names) => {
  const fitting = model.elements[id];
  if (fitting?.kind !== "run_fitting" || !fitting.host) throw new Error("Expected a hosted fitting");
  const ports = (ids: readonly string[]) => {
    const text = decode(chosen(ids).bytes);
    const file = readStep(text);
    expect(danglingReferences(file)).toEqual([]);
    if (ids.length === 1) expect(entityCounts(file).IFCRELCONNECTSPORTS ?? 0).toBe(0);
    const read = readIfcSource(text, { sourceId: "chosen", label: "Chosen", disciplines: ["mechanical"] });
    const product = read.products.find((p) => p.sourceId === full.report.globalIds[id]);
    if (!product) throw new Error("Missing fitting");
    return product.ports;
  };
  const joined = ports([id, fitting.host.segmentId]);
  const alone = ports([id]);
  expect(joined.filter((p) => p.connectedTo.length).map((p) => p.name).sort()).toEqual([...names].sort());
  expect(alone).toEqual(joined.map((p) => ({ ...p, connectedTo: [] })));
});

describe("whole-model identity in chosen exports", () => {
  function twoSlabs() {
    const source = model.elements["slab-dh-l1"];
    if (source?.kind !== "slab" || !source.placement?.levelId) throw new Error("Expected a placed slab");
    const level = model.elements[source.placement.levelId];
    if (level?.kind !== "level") throw new Error("Expected its storey");
    const type = { kind: "element_type" as const, id: asElementId("shared"), name: "Shared slab", version: 1, authoredRev: {}, forKinds: ["slab"] };
    const first = { ...source, id: asElementId("first"), typeId: type.id };
    const second = { ...source, id: asElementId("second"), typeId: type.id };
    return { first, second, type, level };
  }

  it("uses the selected model for both identity planning and writing, then restores the caller", () => {
    const { first, second, type, level } = twoSlabs();
    const scopes = new Set<string | null>();
    const elements = { [level.id]: level, shared: type, first, second };
    const selected: ModelState = { ...model, connections: [], get elements() { scopes.add(modelInForce()); return elements; } };
    withModelInForce("other-project", () => {
      const out = exportIfcSelection({ model: selected, project, timeStamp: TIME_STAMP }, [level, second]);
      expect(out.report.globalIds.second).toBeDefined();
      expect(scopes).toEqual(new Set([model.modelId]));
      expect(modelInForce()).toBe("other-project");
    });
  });

  it("keeps the selected bridge part without rejecting overrides for another valid level", () => {
    const { first, level } = twoSlabs();
    const other = { ...level, id: asElementId("other"), elevationMm: level.elevationMm + 5000 };
    const opts = {
      model: { ...model, connections: [], elements: { [level.id]: level, other, first } },
      project, timeStamp: TIME_STAMP,
      facility: { kind: "bridge" as const, parts: [
        { levelId: level.id, predefinedType: "SUPERSTRUCTURE" },
        { levelId: other.id, predefinedType: "SUBSTRUCTURE" },
      ] },
    };
    const chosenFile = readStep(exportIfcSelection(opts, [level, first]).text);
    expect(danglingReferences(chosenFile)).toEqual([]);
    const parts = rootedEntities(chosenFile).filter((e) => e.type === "IFCBRIDGEPART");
    expect(parts.map((e) => e.globalId)).toEqual([exportIfc(opts).report.globalIds[level.id]]);
    expect(chosenFile.entities.get(parts[0]?.id ?? -1)?.args.slice(9)).toEqual([{ kind: "enum", value: "LATERAL" }, { kind: "enum", value: "SUPERSTRUCTURE" }]);
    expect(() => exportIfcSelection({ ...opts, facility: { kind: "bridge", parts: [{ levelId: "missing" }] } }, [level, first])).toThrow(/Unknown facility level/);
  });

  it("retains the legacy wall type GlobalId when only the second imported subtype is selected", () => {
    const source = model.elements["w-l1-w"];
    const level = model.elements.L1;
    if (source?.kind !== "wall" || level?.kind !== "level") throw new Error("Expected a placed wall");
    const wall = (id: string, predefinedType: string) => ({
      ...source, id: asElementId(id), typeId: undefined, wallType: "Imported wall",
      provenance: { ifcSubtype: { classId: "arch.wall", entity: "IfcWall", predefinedType } },
    });
    const first = wall("first", "SOLIDWALL");
    const second = wall("second", "MOVABLE");
    const on = { ...model, connections: [], elements: { L1: level, second, first } };
    const types = (text: string) => {
      const file = readStep(text);
      return rootedEntities(file).filter((e) => e.type === "IFCWALLTYPE").map((e) => ({
        variant: file.entities.get(e.id)?.args[9], guid: e.globalId,
      }));
    };
    const both = types(exportIfc({ model: on, project, timeStamp: TIME_STAMP }).text);
    expect(both.map((t) => t.variant)).toEqual([{ kind: "enum", value: "SOLIDWALL" }, { kind: "enum", value: "MOVABLE" }]);
    expect(both[0]?.guid).not.toEqual(both[1]?.guid);
    expect(types(decode(chosen([second.id], on).bytes))).toEqual([both[1]]);
    expect(types(decode(chosen([first.id], on).bytes))).toEqual([both[0]]);
  });

  it("keeps the ROOF type GlobalId when a FLOOR of the same type sorts first", () => {
    const { first, second, type, level } = twoSlabs();
    const registry = withPackClasses(activeClassRegistry(), [
      { id: "sample.floor", label: "Floor slab", discipline: "architecture", ifc: { entity: "IfcSlab", typeEntity: "IfcSlabType", predefinedType: "FLOOR" } },
      { id: "sample.roof", label: "Roof slab", discipline: "architecture", ifc: { entity: "IfcSlab", typeEntity: "IfcSlabType", predefinedType: "ROOF" } },
    ]);
    const floor = { ...first, classId: "sample.floor" };
    const roof = { ...second, classId: "sample.roof" };
    const on: ModelState = { ...model, connections: [], elements: { [level.id]: level, shared: type, second: roof, first: floor } };
    const options = { model: on, project, registry, timeStamp: TIME_STAMP };
    const types = (text: string) => {
      const file = readStep(text);
      return rootedEntities(file).filter((e) => e.type === "IFCSLABTYPE").map((e) => ({
        variant: file.entities.get(e.id)?.args[9], guid: e.globalId,
      }));
    };
    const both = types(exportIfc(options).text);
    expect(both.map((t) => t.variant)).toEqual([{ kind: "enum", value: "FLOOR" }, { kind: "enum", value: "ROOF" }]);
    expect(both[0]?.guid).not.toEqual(both[1]?.guid);
    expect(types(exportIfcSelection(options, [level, roof]).text)).toEqual([both[1]]);
    expect(types(exportIfcSelection(options, [level, floor]).text)).toEqual([both[0]]);
    // A damaged floor that the full writer drops cannot own the unqualified type key.
    const skipped = { ...floor, outline: [{ x: Infinity, y: 0 }, ...floor.outline] };
    const damaged = { ...options, model: { ...on, elements: { ...on.elements, first: skipped } } };
    const afterSkip = exportIfc(damaged);
    expect(afterSkip.report.globalIds.first).toBeUndefined();
    expect(types(afterSkip.text)).toEqual([{ ...both[1], guid: both[0]?.guid }]);
    expect(types(exportIfcSelection(damaged, [level, roof]).text)).toEqual(types(afterSkip.text));
  });

  it("keeps a later slab's replacement GlobalId when the first claimant is omitted", () => {
    const { first, second, type, level } = twoSlabs();
    const provenance = { ifcGlobalId: "0YvctVUKr0kugbFTf53O9L" };
    const on: ModelState = { ...model, connections: [], elements: {
      [level.id]: level, shared: type, second: { ...second, provenance }, first: { ...first, provenance },
    } };
    const ids = exportIfc({ model: on, project, timeStamp: TIME_STAMP }).report.globalIds;
    expect(ids.first).toBe(provenance.ifcGlobalId);
    expect(ids.second).toBeDefined();
    expect(ids.second).not.toBe(ids.first);
    const part = readStep(decode(chosen([second.id], on).bytes));
    expect(rootedEntities(part).filter((e) => e.type === "IFCSLAB").map((e) => e.globalId)).toEqual([ids.second]);
    expect(danglingReferences(part)).toEqual([]);
  });

  it("preserves a native product's generated ID when an imported slab claims it", () => {
    const { first, second, level } = twoSlabs();
    const base = { ...model, connections: [], elements: { [level.id]: level, first } };
    const native = exportIfc({ model: base, project, timeStamp: TIME_STAMP }).report.globalIds.first;
    if (!native) throw new Error("Missing first slab");
    const on = { ...base, elements: { ...base.elements, second: { ...second, provenance: { ifcGlobalId: native } } } };
    const ids = exportIfc({ model: on, project, timeStamp: TIME_STAMP }).report.globalIds;
    expect(ids.first).toBe(native);
    expect(ids.second).not.toBe(native);
    const part = readStep(decode(chosen([second.id], on).bytes));
    expect(rootedEntities(part).filter(e => e.type === "IFCSLAB").map(e => e.globalId)).toEqual([ids.second]);
  });

  it("refuses a native slab when an earlier import owns its generated GlobalId", () => {
    const { first, second, level } = twoSlabs();
    const base = { ...model, connections: [], elements: { [level.id]: level, second } };
    const ids = (on: ModelState) => exportIfc({ model: on, project, timeStamp: TIME_STAMP }).report.globalIds;
    const generated = ids(base).second;
    if (!generated) throw new Error("Missing native slab");
    const imported = { ...first, provenance: { ifcGlobalId: generated } };
    const on = { ...base, elements: { ...base.elements, first: imported } };
    const whole = ids(on);
    expect(whole.first).toBe(generated);
    expect(whole.second).toBeUndefined();

    // A failed import releases its claim, so the native slab can still be selected.
    const damaged = { ...on, elements: { ...on.elements, first: { ...imported, outline: [{ x: Infinity, y: 0 }, ...first.outline] } } };
    expect(ids(damaged).second).toBe(generated);
    const part = readStep(decode(chosen([second.id], damaged).bytes));
    expect(rootedEntities(part).filter(e => e.type === "IFCSLAB").map(e => e.globalId)).toEqual([generated]);
    expect(() => chosen([second.id], on)).toThrow(ExportTargetError);
  });

  it("refuses that clash before writing, naming both slabs, only for the project that makes it (#2786)", () => {
    const { first, second, level } = twoSlabs();
    const base = { ...model, connections: [], elements: { [level.id]: level, second } };
    const generated = exportIfc({ model: base, project, timeStamp: TIME_STAMP }).report.globalIds.second;
    if (!generated) throw new Error("Missing native slab");
    const on: ModelState = { ...base, elements: { ...base.elements, first: { ...first, provenance: { ifcGlobalId: generated } } } };
    const scope = { kind: "elements" as const, ids: [asElementId(second.id)] };
    const check = (id: string) => () => IFC_EXPORT_TARGET.checkSelection?.({ model: on, scope, project: { id } });
    expect(check(project.id)).toThrow(ExportTargetError);
    expect(check(project.id)).toThrow(`IFC can't write "second": the GlobalId it would get, ${generated}, already belongs to "first".`);
    // Generated GlobalIds come from the project: under another project the same slabs don't clash, and the file is written.
    expect(check("proj-other")).not.toThrow();
    const other = { ...project, id: "proj-other" };
    const part = readStep(decode(exportTo("ifc", { model: on, project: other, timeStamp: TIME_STAMP, scope }).bytes));
    expect(rootedEntities(part).filter((e) => e.type === "IFCSLAB")).toHaveLength(1);
    for (const ids of [[first.id, second.id], [second.id, first.id]]) {
      const both = { kind: "elements" as const, ids };
      expect(() => IFC_EXPORT_TARGET.checkSelection?.({ model: on, scope: both, project })).toThrow(`IFC can't write "second": the GlobalId it would get, ${generated}, already belongs to "first".`);
      expect(() => chosen(ids, on)).toThrow(/could not assign a GlobalId to "second"/);
      expect(() => IFC_EXPORT_TARGET.checkSelection?.({ model: on, scope: both, project: other })).not.toThrow();
      const file = exportTo("ifc", { model: on, project: other, timeStamp: TIME_STAMP, scope: both });
      expect(rootedEntities(readStep(decode(file.bytes))).filter((e) => e.type === "IFCSLAB")).toHaveLength(2);
    }
    // Without a project the check can't work the IDs out; the writer still refuses.
    expect(() => IFC_EXPORT_TARGET.checkSelection?.({ model: on, scope })).not.toThrow();
    expect(() => chosen([second.id], on)).toThrow(/could not assign a GlobalId to "second"/);
  });

  const typesById = (text: string) => new Map(rootedEntities(readStep(text)).map((e) => [e.globalId, e.type]));
  /** Every rooted object of a chosen file but its relationships must be the same object in the full file. */
  const sameAsFull = (text: string, whole: ReadonlyMap<string, string>) => {
    return rootedEntities(readStep(text))
      .filter((e) => !e.type.startsWith("IFCREL") && e.type !== "IFCPROJECT" && whole.get(e.globalId) !== e.type)
      .map((e) => `${e.type} ${e.globalId}`);
  };
  const selectable = (on: ModelState) => Object.values(on.elements)
    .filter((e) => (e.kind === "slab" || e.kind === "run_segment") && !typicalOfGroup(on.elements, e.groupId))
    .sort((a, b) => (a.id < b.id ? -1 : 1));

  it("gives every Showcase slab and run segment, chosen together, the IDs a full export gives", () => {
    const pieces = selectable(model).filter((e) => full.report.globalIds[e.id]);
    expect(pieces.length).toBeGreaterThan(100);
    const text = decode(chosen(pieces.map((e) => e.id)).bytes);
    expect(sameAsFull(text, typesById(full.text))).toEqual([]);
    const products = new Set(rootedEntities(readStep(text)).map((e) => e.globalId));
    expect(pieces.filter((e) => !products.has(full.report.globalIds[e.id]!)).map((e) => e.id)).toEqual([]);
  }, 240_000);

  it("gives every Showcase wall with what is cut in it, placed part and fitting, chosen together, the IDs a full export gives", () => {
    const kinds = new Set(["wall", "opening", "part", "run_fitting"]);
    let pieces = Object.values(model.elements)
      .filter((e) => kinds.has(e.kind) && !typicalOfGroup(model.elements, e.groupId) && !(e.kind === "part" && e.planned) && full.report.globalIds[e.id])
      .sort((a, b) => (a.id < b.id ? -1 : 1));
    // Keep only hosts with all that is cut in them, and what is cut in a kept host, until nothing more drops out.
    for (let n = -1; n !== pieces.length;) {
      n = pieces.length;
      const kept = new Set<string>(pieces.map((e) => e.id));
      pieces = pieces.filter((e) => {
        const host = hostIdOf(e);
        const cutsIn = (id: string) => hostVoidsOf(model.elements, id).map((v) => v.elementId);
        return cutsIn(e.id).every((id) => kept.has(id)) && !(host && cutsIn(host).includes(e.id) && !kept.has(host));
      });
    }
    expect(new Set(pieces.map((e) => e.kind))).toEqual(kinds);
    expect(pieces.length).toBeGreaterThan(1000);
    const text = decode(chosen(pieces.map((e) => e.id)).bytes);
    expect(sameAsFull(text, typesById(full.text))).toEqual([]);
    const products = new Set(rootedEntities(readStep(text)).map((e) => e.globalId));
    expect(pieces.filter((e) => !products.has(full.report.globalIds[e.id]!)).map((e) => e.id)).toEqual([]);
  }, 240_000);

  it("matches a full export for each piece when imported IDs collide, in either order, and a claimant fails", () => {
    const pieces = selectable(model).filter((e) => e.kind === "slab").slice(0, 12);
    const generated = full.report.globalIds;
    const shared = "0YvctVUKr0kugbFTf53O9L";
    const elements: Record<string, BimElement> = { ...model.elements };
    const set = (el: BimElement, patch: Record<string, unknown>) => { elements[el.id] = { ...elements[el.id], ...patch } as BimElement; };
    // Four slabs share one imported ID; the first of them can't be drawn, so the full writer drops it.
    for (const el of pieces.slice(0, 4)) set(el, { provenance: { ifcGlobalId: shared } });
    set(pieces[0]!, { outline: [{ x: Infinity, y: 0 }, ...(pieces[0] as { outline: readonly unknown[] }).outline] });
    // A slab claims the generated ID of a slab sorting after it, and another of one sorting before it.
    set(pieces[5]!, { provenance: { ifcGlobalId: generated[pieces[9]!.id] } });
    set(pieces[11]!, { provenance: { ifcGlobalId: generated[pieces[6]!.id] } });
    const on: ModelState = { ...model, elements };
    const whole = exportIfc({ model: on, project, timeStamp: TIME_STAMP });
    const wholeTypes = typesById(whole.text);
    expect(whole.report.globalIds[pieces[0]!.id]).toBeUndefined();
    for (const el of pieces) {
      const want = whole.report.globalIds[el.id];
      if (!want) {
        expect(() => chosen([el.id], on)).toThrow(ExportTargetError);
        continue;
      }
      const text = decode(chosen([el.id], on).bytes);
      expect(sameAsFull(text, wholeTypes)).toEqual([]);
      // Written once, under the full file's ID and entity (a site surface slab is an IfcGeographicElement).
      expect(rootedEntities(readStep(text)).filter((e) => e.globalId === want).map((e) => e.type)).toEqual([wholeTypes.get(want)]);
    }
  }, 240_000);

  it("releases an imported ID when the first claimant fails and is skipped", () => {
    const { first, second, level } = twoSlabs();
    const provenance = { ifcGlobalId: "0YvctVUKr0kugbFTf53O9L" };
    const on: ModelState = { ...model, connections: [], elements: {
      [level.id]: level, first: { ...first, provenance, outline: [{ x: Infinity, y: 0 }, ...first.outline] },
      second: { ...second, provenance },
    } };
    const ids = exportIfc({ model: on, project, timeStamp: TIME_STAMP }).report.globalIds;
    expect(ids.first).toBeUndefined();
    expect(ids.second).toBe(provenance.ifcGlobalId);
    const part = readStep(decode(chosen([second.id], on).bytes));
    expect(rootedEntities(part).filter((e) => e.type === "IFCSLAB").map((e) => e.globalId)).toEqual([ids.second]);
  });
});

it.each(["Level 2", "L2"])("places a legacy slab by its partition %s on the same storey as a full export", (name) => {
  const base = { version: 1, authoredRev: {} };
  const lower = { ...base, id: asElementId("L1"), kind: "level" as const, name: "Level 1", elevationMm: 0 };
  const upper = { ...lower, id: asElementId("L2"), name: "Level 2", elevationMm: 4000 };
  const slab = { ...base, id: asElementId("old"), kind: "slab" as const, thickness: 200,
    partition: { level: name, zone: "", discipline: "architecture" },
    outline: [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 3000 }, { x: 0, y: 3000 }] };
  const higher = { ...upper, id: asElementId("other"), elevationMm: 8000 };
  const on: ModelState = { ...model, connections: [], elements: { other: higher, L1: lower, L2: upper, old: slab } };
  const whole = exportIfc({ model: on, project, timeStamp: TIME_STAMP });
  const scope = { kind: "elements" as const, ids: [slab.id] };
  IFC_EXPORT_TARGET.checkSelection?.({ model: on, scope });
  const file = readIfcSource(decode(chosen([slab.id], on).bytes), { sourceId: "legacy", label: "Legacy", disciplines: ["architecture"] });
  expect(file.storeys).toMatchObject([{ sourceId: whole.report.globalIds.L2, name: "Level 2", elevationMm: 4000 }]);
  expect(file.products).toMatchObject([{
    sourceId: whole.report.globalIds.old, storeyId: whole.report.globalIds.L2,
    geometry: { bounds: { min: { z: 3800 }, max: { z: 4000 } } },
  }]);

  const direct = { ...slab, levelId: lower.id };
  const onLower = { ...on, elements: { ...on.elements, old: direct } };
  const moved = readIfcSource(decode(chosen([slab.id], onLower).bytes), { sourceId: "direct", label: "Direct", disciplines: ["architecture"] });
  expect(moved.products).toMatchObject([{ storeyId: whole.report.globalIds.L1, geometry: { bounds: { max: { z: 0 } } } }]);

  const placement = { kind: "area" as const, levelId: asElementId("gone"), vertical: "top" as const, offsetMm: 0, outline: slab.outline };
  const stale: ModelState = { ...on, elements: { ...on.elements, old: { ...slab, placement } } };
  expect(() => IFC_EXPORT_TARGET.checkSelection?.({ model: stale, scope })).toThrow(/no valid level/);
  expect(() => chosen([slab.id], stale)).toThrow(/no valid level/);
});

describe("refuses in words and writes nothing", () => {
  const refused = (ids: readonly string[], on?: ModelState) => {
    let error: unknown;
    try {
      chosen(ids, on);
    } catch (err) {
      error = err;
    }
    expect(error).toBeInstanceOf(ExportTargetError);
    return (error as Error).message;
  };

  it("an empty list, an unknown id, a level and an engineering space", () => {
    expect(refused([])).toMatch(/Select one or more slab, wall, opening, room, ceiling, part, run segment or fitting ids for IFC\. Nothing was written\./);
    const room = Object.values(model.elements).find((e) => e.kind === "space")!;
    for (const bad of ["no-such-id", "L1", room.id]) {
      expect(refused(["slab-dh-l1", bad])).toBe(`IFC can write chosen slabs, walls and what is cut in them, rooms, ceilings, parts, run segments and fittings only, for now. "${bad}" is not one. Nothing was written.`);
    }
  });

  it("a wall without what is cut in it, and a window without its wall", () => {
    expect(refused(["w-l1-w"])).toBe(`"w-l1-w" has "win-101" cut in it. Choose it too, so "w-l1-w" is written cut as it is in the model. Nothing was written.`);
    expect(refused(["w-l1-studio-div", "d-104"])).toBe(`"w-l1-studio-div" has "air-opening-w-l1-studio-div-3200", "air-opening-w-l1-studio-div-3780", "gas-opening-w-l1-studio-div" cut in it. Choose them too, so "w-l1-studio-div" is written cut as it is in the model. Nothing was written.`);
    expect(refused(["win-101"])).toBe(`"win-101" is cut in "w-l1-w", which isn't chosen. Choose "w-l1-w" too. Nothing was written.`);
  });

  it("a planned part", () => {
    const part = model.elements["tbl-studio-1"]!;
    const planned: ModelState = { ...model, elements: { ...model.elements, [part.id]: { ...part, planned: { levelHint: "L1" } } as BimElement } };
    expect(refused([part.id], planned)).toBe(`"tbl-studio-1" is planned and not placed yet, so it has no shape to write. Place it, then export again. Nothing was written.`);
  });

  it("a copy inside a repeated group", () => {
    const groupId = "grp-ifc-chosen-typical";
    const slab = model.elements["slab-dh-l1"]!;
    const group = { id: groupId, kind: "organization", entry: { type: "group", name: "Typical bay", typical: { basePoint: { x: 0, y: 0 }, copies: [{ id: "copy-1", offset: { x: 1000, y: 0 }, rotationDeg: 0 }] } } } as unknown as BimElement;
    const repeated: ModelState = { ...model, elements: { ...model.elements, [groupId]: group, [slab.id]: { ...slab, groupId } } };
    expect(refused([slab.id], repeated)).toMatch(/"slab-dh-l1" is a copy inside a repeated group\..*Nothing was written\./);
  });

  it("a chosen slab with no shape to write", () => {
    const slab = model.elements["slab-dh-l1"]!;
    const flat: ModelState = { ...model, elements: { ...model.elements, [slab.id]: { ...slab, outline: [] } as BimElement } };
    expect(refused([slab.id], flat)).toBe(`IFC could not write "slab-dh-l1". Nothing was written.`);
  });

  it("a piece with no valid level", () => {
    const seg = model.elements["show-hall-tray-s1"]!;
    const lost: ModelState = { ...model, elements: { ...model.elements, [seg.id]: { ...seg, levelId: asElementId("gone") } as BimElement } };
    expect(refused(["slab-dh-l1", seg.id], lost)).toBe(`"show-hall-tray-s1" has no valid level. Put it on a level, then export again. Nothing was written.`);
  });
});
