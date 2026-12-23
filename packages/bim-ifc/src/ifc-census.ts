import { schemaEntity } from "./import";
import { isIfcGuid } from "./guid";
import { fileObjects, isObjectEntity } from "./import-score";
import { readStep, type ReadEntity, type StepFile, type StepToken } from "./read";
import { isInstantiableEntity } from "./schema-ifc4x3";

/**
 * What an IFC file holds, read from its STEP text alone and not through our importer: every object with what hangs on
 * it (its name, a type, sets, materials, classifications, groups, layers, a colour, openings, room boundaries), the ids
 * of its project, site, buildings, storeys and types, and how many entities of each sort. The round-trip score takes one of the
 * original and one of our export and compares them.
 *
 * Facts are kept as names, so a file can be read, reduced to this and let go. Values and shapes are not read.
 */

/** What can hang on an object, in the order a report lists it. */
export const IFC_ASPECTS = [
  "names", "types", "propertySets", "properties", "quantitySets", "quantities", "materials", "classifications", "groups", "layers", "colours", "openings", "roomBoundaries",
] as const;
export type IfcAspect = (typeof IFC_ASPECTS)[number];

/** Things whose GlobalId a round trip should keep but which are not objects. */
export const IFC_ID_KINDS = ["project", "site", "building", "storey", "type"] as const;
export type IfcIdKind = (typeof IFC_ID_KINDS)[number];

export interface IfcCensusObject {
  readonly stepId: number;
  readonly globalId: string;
  readonly entity: string;
  /** The entity its type makes it (an IFC2X3 IfcFlowTerminal typed IfcSanitaryTerminalType is an IfcSanitaryTerminal). */
  readonly readAs: string;
  readonly name: string | null;
  /** It, its type or one of its parts has a 3D body (an axis or footprint alone is not one). */
  readonly body: boolean;
  /** It or its type has one, whatever its parts have. */
  readonly ownBody: boolean;
  /** The GlobalIds of its parts, at any depth, that have a body of their own. */
  readonly bodyParts: readonly string[];
  /** What hangs on it, by name. A type and a colour are one entry each ("a type", "a colour"), and openings are numbered: which one is which isn't known. */
  readonly facts: Readonly<Partial<Record<IfcAspect, ReadonlySet<string>>>>;
}

export interface IfcCensusId {
  readonly kind: IfcIdKind;
  readonly globalId: string;
  readonly entity: string;
  readonly name: string | null;
}

export interface IfcCensus {
  readonly schema: string;
  readonly objects: readonly IfcCensusObject[];
  readonly ids: readonly IfcCensusId[];
  /** Entities in the file, by sort (`RAW_COUNTS`). */
  readonly counts: Readonly<Record<string, number>>;
  /** Elements whose GlobalId is missing or not a GlobalId, by entity: they can't be followed. */
  readonly withoutId: Readonly<Record<string, number>>;
  /** Projects, sites, buildings, storeys and types whose GlobalId is missing or not a GlobalId, by entity. */
  readonly idsWithoutId: Readonly<Record<string, number>>;
  /** Products with a GlobalId but no placement, of a class that is only counted when placed (`PLACED_ONLY`), by entity. */
  readonly unplaced: Readonly<Record<string, number>>;
}

/** Entity counts shown before and after. Never judged: one set shared by many objects may be written once for each. */
const RAW_COUNTS: readonly (readonly [string, RegExp])[] = [
  ["propertySets", /^IFCPROPERTYSET$/],
  ["quantitySets", /^IFCELEMENTQUANTITY$/],
  ["materials", /^IFCMATERIAL$/],
  ["classifications", /^IFCCLASSIFICATIONREFERENCE$/],
  ["groups", /^IFC(GROUP|ZONE|SYSTEM|DISTRIBUTIONSYSTEM|DISTRIBUTIONCIRCUIT|BUILDINGSYSTEM|BUILTSYSTEM|ELECTRICALCIRCUIT)$/],
  ["layers", /^IFCPRESENTATIONLAYER(ASSIGNMENT|WITHSTYLE)$/],
  ["colours", /^IFC(STYLEDITEM|INDEXEDCOLOURMAP)$/],
  ["openings", /^IFCOPENING(ELEMENT|STANDARDCASE)$/],
  ["roomBoundaries", /^IFCRELSPACEBOUNDARY/],
  ["ports", /^IFCDISTRIBUTIONPORT$/],
  ["grids", /^IFCGRID$/],
  ["documents", /^IFCRELASSOCIATESDOCUMENT$/],
  ["mapConversions", /^IFCMAPCONVERSION/],
];

const ID_KINDS: Readonly<Record<string, IfcIdKind>> = { IFCPROJECT: "project", IFCSITE: "site", IFCBUILDING: "building", IFCBUILDINGSTOREY: "storey" };
/** Representations that are not a body: a line, a plan symbol, a box or a point about it. */
const NOT_BODY = /^(axis|footprint|plan|annotation|box|cog|clearance|profile|lighting|surveypoints)$/i;

/** Products of other IFC versions that `isInstantiableEntity` doesn't know, by STEP name: `fileObjects` counts them only when placed. */
const PLACED_ONLY: ReadonlyMap<string, string> = new Map([
  "IfcProxy", "IfcEquipmentElement", "IfcElectricalElement", "IfcElectricDistributionPoint", "IfcChamferEdgeFeature", "IfcRoundedEdgeFeature",
  "IfcLinearElement", "IfcSolidStratum", "IfcVoidStratum", "IfcWaterStratum",
].map((name) => [name.toUpperCase(), name]));

function text(t: StepToken | undefined): string | null {
  if (t?.kind === "string") return t.value.trim() || null;
  return t?.kind === "typed" ? text(t.value) : null;
}

/** Every reference in a value, also inside lists and typed values (an IfcPropertySetDefinitionSet). */
function refs(t: StepToken | undefined, out: number[] = []): number[] {
  if (t?.kind === "ref") out.push(t.id);
  else if (t?.kind === "typed") refs(t.value, out);
  else if (t?.kind === "list") for (const item of t.items) refs(item, out);
  return out;
}

const put = <K, V>(map: Map<K, Set<V>>, key: K, value: V): void => {
  const set = map.get(key);
  if (set) set.add(value);
  else map.set(key, new Set([value]));
};

/** The entities reachable from `from` through entities whose type matches `through`, each once: a loop ends, a dangling reference is passed over. */
function reach(step: StepFile, from: readonly number[], through: RegExp): ReadEntity[] {
  const seen = new Set<number>();
  const found: ReadEntity[] = [];
  const todo = [...from];
  for (let id = todo.pop(); id !== undefined; id = todo.pop()) {
    if (seen.has(id)) continue;
    seen.add(id);
    const e = step.entities.get(id);
    if (!e || !through.test(e.type)) continue;
    found.push(e);
    for (const arg of e.args) for (const next of refs(arg)) todo.push(next);
  }
  return found;
}

/** The layers and colour a representation's items carry, its mapped shapes' and boolean operands' included. */
interface Look {
  readonly layers: ReadonlySet<string>;
  readonly coloured: boolean;
}

/** Reads looks off shapes. Each representation is read once, however many objects place it. */
function lookReader(step: StepFile, isColour: (styles: StepToken | undefined) => boolean): (representation: number) => Look {
  const layersOf = new Map<number, Set<string>>();
  const coloured = new Set<number>();
  for (const e of step.entities.values()) {
    if (e.type === "IFCPRESENTATIONLAYERASSIGNMENT" || e.type === "IFCPRESENTATIONLAYERWITHSTYLE") {
      const own = e.type === "IFCPRESENTATIONLAYERWITHSTYLE" && isColour(e.args[7]);
      for (const id of refs(e.args[2])) {
        put(layersOf, id, text(e.args[0]) ?? "(no name)");
        if (own) coloured.add(id);
      }
    } else if (e.type === "IFCSTYLEDITEM") {
      if (isColour(e.args[1])) for (const id of refs(e.args[0])) coloured.add(id);
    } else if (e.type === "IFCINDEXEDCOLOURMAP") for (const id of refs(e.args[0])) coloured.add(id);
  }
  const read = new Map<number, Look>();
  const nothing: Look = { layers: new Set(), coloured: false };
  const look = (representation: number): Look => {
    const known = read.get(representation);
    if (known) return known;
    // Set before its items are read, so a shape that maps itself ends here.
    read.set(representation, nothing);
    const layers = new Set(layersOf.get(representation));
    let colour = coloured.has(representation);
    const seen = new Set<number>();
    const todo = refs(step.entities.get(representation)?.args[3]);
    for (let id = todo.pop(); id !== undefined; id = todo.pop()) {
      if (seen.has(id)) continue;
      seen.add(id);
      for (const l of layersOf.get(id) ?? []) layers.add(l);
      colour ||= coloured.has(id);
      const item = step.entities.get(id);
      if (item?.type === "IFCMAPPEDITEM") {
        for (const map of refs(item.args[0])) for (const inner of refs(step.entities.get(map)?.args[1])) {
          const l = look(inner);
          for (const name of l.layers) layers.add(name);
          colour ||= l.coloured;
        }
      } else if (item?.type === "IFCBOOLEANRESULT" || item?.type === "IFCBOOLEANCLIPPINGRESULT") todo.push(...refs(item.args[1]), ...refs(item.args[2]));
      else if (item?.type === "IFCCSGSOLID") todo.push(...refs(item.args[0]));
    }
    const result = { layers, coloured: colour };
    read.set(representation, result);
    return result;
  };
  return look;
}

/** Read `stepText` into what it holds. Throws the reader's own "STEP: …" error for text that isn't a STEP file. */
export function ifcCensus(stepText: string): IfcCensus {
  const step = readStep(stepText);
  const { objects, children } = fileObjects(step);

  const colourful = new Map<string, boolean>();
  const isColour = (styles: StepToken | undefined): boolean => {
    const from = refs(styles);
    const key = from.join(",");
    const known = colourful.get(key);
    if (known !== undefined) return known;
    const is = reach(step, from, /^IFC(PRESENTATIONSTYLEASSIGNMENT|SURFACESTYLE|SURFACESTYLESHADING|SURFACESTYLERENDERING)$/).some((e) => e.type === "IFCSURFACESTYLESHADING" || e.type === "IFCSURFACESTYLERENDERING");
    colourful.set(key, is);
    return is;
  };
  const look = lookReader(step, isColour);

  const typeOf = new Map<number, number>();
  const direct = new Map<IfcAspect, Map<number, Set<string>>>(IFC_ASPECTS.map((a) => [a, new Map<number, Set<string>>()]));
  const add = (aspect: IfcAspect, id: number, key: string): void => {
    const map = direct.get(aspect);
    if (map) put(map, id, key);
  };
  /** Put a set's names, and its members', on `ids`. */
  const addSet = (setId: number, ids: readonly number[]): void => {
    const set = step.entities.get(setId);
    if (!set) return;
    const quantity = set.type === "IFCELEMENTQUANTITY";
    // A set the schema defines (IfcDoorLiningProperties) is known by its entity; tools name it after the one door.
    const name = set.type === "IFCPROPERTYSET" || quantity ? text(set.args[2]) ?? "(no name)" : set.type;
    const members = set.type === "IFCPROPERTYSET" ? refs(set.args[4]) : quantity ? refs(set.args[5]) : [];
    const names = members.flatMap((m) => {
      const member = text(step.entities.get(m)?.args[0]);
      return member ? [`${name} / ${member}`] : [];
    });
    for (const id of ids) {
      add(quantity ? "quantitySets" : "propertySets", id, name);
      for (const n of names) add(quantity ? "quantities" : "properties", id, n);
    }
  };
  /** Materials with a colour of their own, by entity id. */
  const colouredMaterials = new Set<number>();
  const materialsOn = new Map<number, Set<number>>();
  const openingsIn = new Map<number, number>();
  const counts: Record<string, number> = Object.fromEntries(RAW_COUNTS.map(([k]) => [k, 0]));
  const withoutId: Record<string, number> = {};
  const idsWithoutId: Record<string, number> = {};
  const unplaced: Record<string, number> = {};
  const counted = new Set(objects.map((o) => o.e.id));
  const ids: IfcCensusId[] = [];

  for (const e of step.entities.values()) {
    for (const [key, is] of RAW_COUNTS) if (is.test(e.type)) counts[key] = (counts[key] ?? 0) + 1;
    // As written: a GlobalId with a space on its end isn't one, here as in `fileObjects`.
    const guid = e.args[0]?.kind === "string" ? e.args[0].value : null;
    const placedOnly = PLACED_ONLY.get(e.type);
    const kind = ID_KINDS[e.type] ?? (!e.type.startsWith("IFCREL") && /(TYPE|TYPEPRODUCT|TYPEOBJECT|DOORSTYLE|WINDOWSTYLE)$/.test(e.type) ? "type" : null);
    const entity = e.type === "IFCBUILDINGSTOREY" ? "IfcBuildingStorey" : placedOnly ?? schemaEntity(e.type);
    if (isIfcGuid(guid)) {
      if (placedOnly && !counted.has(e.id)) unplaced[placedOnly] = (unplaced[placedOnly] ?? 0) + 1;
      if (kind) ids.push({ kind, globalId: guid, entity, name: text(e.args[2]) });
    } else if (kind) idsWithoutId[entity] = (idsWithoutId[entity] ?? 0) + 1;
    else {
      if (placedOnly || (isObjectEntity(e.type) && (entity === "IfcSpace" || entity === "IfcAnnotation" || (isInstantiableEntity(entity) && !entity.endsWith("Type"))))) withoutId[entity] = (withoutId[entity] ?? 0) + 1;
    }
    const related = () => refs(e.args[4]);
    if (e.type === "IFCRELDEFINESBYTYPE") {
      const type = refs(e.args[5])[0];
      if (type !== undefined) for (const id of related()) typeOf.set(id, type);
    } else if (e.type === "IFCRELDEFINESBYPROPERTIES") {
      const on = related();
      for (const set of refs(e.args[5])) addSet(set, on);
    } else if (e.type === "IFCRELASSOCIATESMATERIAL") {
      const materials = reach(step, refs(e.args[5]), /^IFCMATERIAL(?!PROPERTIES|DEFINITIONREPRESENTATION)/).filter((m) => m.type === "IFCMATERIAL");
      for (const id of related()) for (const m of materials) {
        add("materials", id, text(m.args[0]) ?? "(no name)");
        put(materialsOn, id, m.id);
      }
    } else if (e.type === "IFCMATERIALDEFINITIONREPRESENTATION") {
      const styled = refs(e.args[2]).flatMap((r) => refs(step.entities.get(r)?.args[3]));
      if (styled.some((s) => isColour(step.entities.get(s)?.args[1]))) for (const m of refs(e.args[3])) colouredMaterials.add(m);
    } else if (e.type === "IFCRELASSOCIATESCLASSIFICATION") {
      const chain = reach(step, refs(e.args[5]), /^IFCCLASSIFICATION(REFERENCE)?$/);
      const own = chain[0];
      if (!own) continue;
      const system = chain.find((c) => c.type === "IFCCLASSIFICATION");
      const systemName = text(system?.args[3]) ?? "";
      const key = own.type === "IFCCLASSIFICATION" ? systemName || "(no name)" : `${systemName ? `${systemName}: ` : ""}${text(own.args[1]) ?? text(own.args[2]) ?? "(no name)"}`;
      for (const id of related()) add("classifications", id, key);
    } else if (e.type === "IFCRELASSIGNSTOGROUP" || e.type === "IFCRELASSIGNSTOGROUPBYFACTOR") {
      for (const g of refs(e.args[6])) {
        const group = step.entities.get(g);
        if (group) for (const id of related()) add("groups", id, text(group.args[2]) ?? "(no name)");
      }
    } else if (e.type === "IFCRELVOIDSELEMENT") {
      for (const host of related()) {
        const n = (openingsIn.get(host) ?? 0) + 1;
        openingsIn.set(host, n);
        add("openings", host, `opening ${n}`);
      }
    } else if (e.type.startsWith("IFCRELSPACEBOUNDARY")) {
      const element = refs(e.args[5])[0];
      const with_ = element === undefined ? null : text(step.entities.get(element)?.args[0]);
      for (const space of related()) add("roomBoundaries", space, with_ ? `with ${with_}` : "with nothing named");
    }
  }
  for (const type of new Set(typeOf.values())) for (const set of refs(step.entities.get(type)?.args[5])) addSet(set, [type]);

  /** Representations with items, of a product's shape or a type's shape maps. */
  const shapesOf = (e: ReadEntity | undefined, type: boolean): readonly number[] => {
    const shape = refs(e?.args[6]);
    const reps = type ? shape.flatMap((m) => refs(step.entities.get(m)?.args[1])) : shape.flatMap((s) => refs(step.entities.get(s)?.args[2]));
    return reps.filter((r) => refs(step.entities.get(r)?.args[3]).some((item) => step.entities.has(item)));
  };
  const isBody = (rep: number): boolean => {
    const args = step.entities.get(rep)?.args;
    return !NOT_BODY.test(text(args?.[1]) ?? "") && !/^(Curve2D|Annotation2D|BoundingBox)$/i.test(text(args?.[2]) ?? "");
  };

  const bodied = new Set<string>();
  const rows = objects.map((o) => {
    const typeId = typeOf.get(o.e.id);
    const own = shapesOf(o.e, false);
    const shapes = own.length > 0 || typeId === undefined ? own : shapesOf(step.entities.get(typeId), true);
    const ownBody = shapes.some(isBody);
    if (ownBody) bodied.add(o.globalId);
    const facts: Partial<Record<IfcAspect, Set<string>>> = {};
    for (const aspect of IFC_ASPECTS) {
      const mine = direct.get(aspect)?.get(o.e.id);
      const types = typeId === undefined ? undefined : direct.get(aspect)?.get(typeId);
      // A material on the object stands in for its type's; everything else is had from both.
      const all = aspect === "materials" && mine ? mine : new Set([...(mine ?? []), ...(types ?? [])]);
      if (all.size > 0) facts[aspect] = all;
    }
    const name = o.name?.trim();
    if (name) facts.names = new Set([name]);
    if (typeId !== undefined && step.entities.has(typeId)) facts.types = new Set(["a type"]);
    const looks = shapes.map(look);
    const layers = new Set(looks.flatMap((l) => [...l.layers]));
    if (layers.size > 0) facts.layers = layers;
    const materials = materialsOn.get(o.e.id) ?? (typeId === undefined ? undefined : materialsOn.get(typeId));
    if (looks.some((l) => l.coloured) || [...(materials ?? [])].some((m) => colouredMaterials.has(m))) facts.colours = new Set(["a colour"]);
    return { stepId: o.e.id, globalId: o.globalId, entity: o.entity, readAs: o.readAs, name: o.name, ownBody, facts };
  });
  /** An object with no body of its own has one when a part of it does (a roof drawn by its slab, a stair by its flights). */
  const bodyParts = (globalId: string): readonly string[] => {
    const seen = new Set([globalId]);
    const todo = [...(children.get(globalId) ?? [])];
    for (let id = todo.pop(); id !== undefined; id = todo.pop()) {
      if (seen.has(id)) continue;
      seen.add(id);
      todo.push(...(children.get(id) ?? []));
    }
    return [...seen].filter((id) => id !== globalId && bodied.has(id));
  };
  const withBody = rows.map((r) => {
    const parts = bodyParts(r.globalId);
    return { ...r, bodyParts: parts, body: r.ownBody || parts.length > 0 };
  });
  return { schema: step.schemas.join(", "), objects: withBody, ids, counts, withoutId, idsWithoutId, unplaced };
}
