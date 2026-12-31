// SPDX-License-Identifier: Apache-2.0
import { SaxesParser } from "saxes";
import { isIfcGuid } from "./guid";
import { readStepSubset, type ReadEntity, type StepFile, type StepToken } from "./read";
import { ifcEntityName, ownAttributes } from "./schema-ifc4x3";
import { isRootedEntity } from "./schema-ifc4x3-rooted";

/**
 * Check IFC STEP text against a buildingSMART IDS 1.0 document, for the rule shapes this reader supports (#408, #2146).
 * Pure: no file, clock or network. The offline command in scripts/bim pins both files by digest before calling it;
 * the script kit's `ifc.checkIds` calls it on the export it writes in process. Anything outside the supported shapes
 * is refused as a whole, never passed. It imports the STEP reader only, not the exporter, so a bounded worker can load it.
 */

const IDS_NS = "http://standards.buildingsmart.org/IDS";
const SCHEMA_HINT = "{http://www.w3.org/2001/XMLSchema-instance}schemaLocation";
const XMLNS = "http://www.w3.org/2000/xmlns/";
const IFC_SCHEMA = "IFC4X3_ADD2";
const VALID_IDS_IFC_VERSIONS = new Set(["IFC2X3", "IFC4", "IFC4X3_ADD2"]);
/** How many failing elements a result names by default. `failed` always counts them all. */
export const IDS_FINDINGS_LIMIT = 20;
/** The largest IFC file and IDS document this reader takes. */
export const MAX_IDS_CHECK_IFC_BYTES = 16 * 1024 * 1024;
export const MAX_IDS_CHECK_IDS_BYTES = 64 * 1024;

interface Element {
  readonly name: string;
  readonly attributes: ReadonlyMap<string, string>;
  readonly children: Element[];
  text: string;
}

class OutsideProfile extends Error {}

function readIdsXml(text: string): Element {
  const parser = new SaxesParser({ xmlns: true });
  let root: Element | undefined;
  const parents: Element[] = [];
  let elements = 0;
  const addText = (content: string) => {
    const node = parents.at(-1);
    if (node) node.text += content;
  };
  // Saxes receives already-decoded text. A different declaration can change the required value for other readers.
  parser.on("xmldecl", ({ encoding }) => {
    if (encoding !== undefined && encoding.toUpperCase() !== "UTF-8") {
      throw new OutsideProfile("Only UTF-8 IDS XML is checked. Supply a UTF-8 document and its matching recorded hash.");
    }
  });
  parser.on("doctype", () => { throw new OutsideProfile("DTD and external entity declarations are not checked."); });
  parser.on("opentag", (tag) => {
    if (parents.length >= 12 || ++elements > 250) throw new OutsideProfile("The IDS exceeds this check's XML limits.");
    if (tag.uri !== IDS_NS) throw new OutsideProfile("Only the IDS namespace and literal facets are checked.");
    const attributes = new Map(Object.values(tag.attributes).filter((attr) => attr.uri !== XMLNS)
      .map((attr) => [attr.uri ? `{${attr.uri}}${attr.local}` : attr.local, attr.value]));
    const node: Element = { name: tag.local, attributes, children: [], text: "" };
    const parent = parents.at(-1);
    if (parent) parent.children.push(node);
    else root = node;
    parents.push(node);
  });
  parser.on("text", addText);
  parser.on("cdata", addText);
  parser.on("closetag", () => { parents.pop(); });
  parser.write(text).close();
  if (!root) throw new Error("Missing IDS root.");
  return root;
}

function structure(node: Element | undefined, children: readonly string[], attributes: readonly string[] = []): node is Element {
  return !!node && !node.text.trim() && node.children.length === children.length && node.children.every((item, index) => item.name === children[index])
    && [...node.attributes.keys()].every((key) => attributes.includes(key));
}

function onlyAttributes(node: Element, attributes: readonly string[]): boolean {
  return !node.text.trim() && [...node.attributes.keys()].every((key) => attributes.includes(key));
}

function literal(node: Element | undefined): string | undefined {
  return node?.name === "simpleValue" && !node.attributes.size && node.children.length === 0 ? node.text : undefined;
}

/** Text-valued IFC measure types a property requirement may name. Other data types are refused, not guessed. */
export const IDS_TEXT_DATA_TYPES = ["IFCLABEL", "IFCIDENTIFIER", "IFCTEXT"] as const;
export type IdsTextDataType = (typeof IDS_TEXT_DATA_TYPES)[number];

/** Cardinalities supported on classification, material, and partOf requirements. `optional` is outside this profile. */
export const IDS_CARDINALITIES = ["required", "prohibited"] as const;
export type IdsCardinality = (typeof IDS_CARDINALITIES)[number];

/** IFC relationship names supported by the IDS 1.0 `partOf` facet. */
export const IDS_PART_OF_RELATIONS = [
  "IFCRELAGGREGATES",
  "IFCRELCONTAINEDINSPATIALSTRUCTURE",
  "IFCRELNESTS",
  "IFCRELASSIGNSTOGROUP",
  "IFCRELVOIDSELEMENT",
  "IFCRELFILLSELEMENT",
] as const;
export type IdsPartOfRelation = (typeof IDS_PART_OF_RELATIONS)[number];

const PART_OF_RELATION_SET: ReadonlySet<string> = new Set(IDS_PART_OF_RELATIONS);
/** Relations traversed transitively when explicitly named in `partOf` per buildingSMART IDS 1.0. */
const TRANSITIVE_PART_OF_RELATIONS: ReadonlySet<IdsPartOfRelation> = new Set([
  "IFCRELAGGREGATES",
  "IFCRELNESTS",
  "IFCRELASSIGNSTOGROUP",
]);

/** One applicability facet inside `<applicability>` (in addition to the required `<entity>`). */
export type IdsApplicabilityFacet =
  | { readonly facet: "entity"; readonly entity: string; readonly predefinedType?: string }
  | { readonly facet: "classification"; readonly system?: string; readonly value?: string }
  | { readonly facet: "material"; readonly value?: string }
  | { readonly facet: "partOf"; readonly relation?: IdsPartOfRelation; readonly entity: string; readonly predefinedType?: string };

/** One requirement facet inside `<requirements>`. */
export type IdsRequirementFacet =
  | { readonly facet: "attribute"; readonly attribute: "Name"; readonly expected: string; readonly cardinality: "required" }
  | { readonly facet: "property"; readonly propertySet: string; readonly baseName: string; readonly dataType: IdsTextDataType; readonly expected: string; readonly cardinality: "required" }
  | { readonly facet: "classification"; readonly system: string; readonly value?: string; readonly cardinality: IdsCardinality }
  | { readonly facet: "material"; readonly value?: string; readonly cardinality: IdsCardinality }
  | { readonly facet: "partOf"; readonly relation?: IdsPartOfRelation; readonly parentEntity: string; readonly parentPredefinedType?: string; readonly cardinality: IdsCardinality };

export interface IdsRuleHeader {
  readonly name: string;
  readonly identifier?: string;
  readonly entity: string;
  readonly predefinedType?: string;
  readonly applicability?: readonly IdsApplicabilityFacet[];
}

export interface IdsRuleBase extends IdsRuleHeader {
  readonly expected: string;
}

/** One checked IDS 1.0 specification: single requirement facet or multiple combined requirements. */
export type IdsRule =
  | IdsRuleBase & { readonly facet: "attribute"; readonly attribute: "Name" }
  | IdsRuleBase & { readonly facet: "property"; readonly propertySet: string; readonly baseName: string; readonly dataType: IdsTextDataType }
  | IdsRuleHeader & { readonly facet: "classification"; readonly system: string; readonly value?: string; readonly cardinality: IdsCardinality }
  | IdsRuleHeader & { readonly facet: "material"; readonly value?: string; readonly cardinality: IdsCardinality }
  | IdsRuleHeader & { readonly facet: "partOf"; readonly relation?: IdsPartOfRelation; readonly parentEntity: string; readonly parentPredefinedType?: string; readonly cardinality: IdsCardinality }
  | IdsRuleHeader & { readonly facet: "multiple"; readonly requirements: readonly IdsRequirementFacet[] };

function literalChild(node: Element | undefined): string | undefined {
  return structure(node, ["simpleValue"]) ? literal(node.children[0]) : undefined;
}

function boundedText(value: string | undefined): value is string {
  return !!value?.trim() && [...value].length <= 255;
}

function parseRootedEntityName(value: string | undefined, unsupported: string): string {
  if (!boundedText(value) || value !== value.toUpperCase() || !isRootedEntity(value)) {
    throw new OutsideProfile(unsupported);
  }
  return value;
}

function readEntityFacet(node: Element, unsupported: string): { readonly entity: string; readonly predefinedType?: string } {
  if (node.name !== "entity" || !onlyAttributes(node, [])) throw new OutsideProfile(unsupported);
  const childNames = node.children.map((c) => c.name);
  if (childNames.length < 1 || childNames.length > 2 || childNames[0] !== "name" || (childNames.length === 2 && childNames[1] !== "predefinedType")) {
    throw new OutsideProfile(unsupported);
  }
  const entity = parseRootedEntityName(literalChild(node.children[0]), unsupported);
  const predefinedType = node.children[1] ? literalChild(node.children[1]) : undefined;
  if (node.children[1] && !boundedText(predefinedType)) throw new OutsideProfile(unsupported);
  return { entity, ...(predefinedType !== undefined ? { predefinedType } : {}) };
}

function readCardinality(node: Element, allowProhibited: boolean, unsupported: string): IdsCardinality {
  const raw = node.attributes.get("cardinality") ?? "required";
  if (raw === "required") return "required";
  if (allowProhibited && raw === "prohibited") return "prohibited";
  throw new OutsideProfile(unsupported);
}

function readClassificationChildren(node: Element, requireSystem: boolean, unsupported: string): { readonly system?: string; readonly value?: string } {
  let system: string | undefined;
  let value: string | undefined;
  for (const child of node.children) {
    if (child.name === "system") {
      if (system !== undefined) throw new OutsideProfile(unsupported);
      const parsed = literalChild(child);
      if (!boundedText(parsed)) throw new OutsideProfile(unsupported);
      system = parsed;
    } else if (child.name === "value") {
      if (value !== undefined) throw new OutsideProfile(unsupported);
      const parsed = literalChild(child);
      if (!boundedText(parsed)) throw new OutsideProfile(unsupported);
      value = parsed;
    } else {
      throw new OutsideProfile(unsupported);
    }
  }
  if (requireSystem && system === undefined) throw new OutsideProfile("A classification requirement must name a classification system.");
  return { ...(system !== undefined ? { system } : {}), ...(value !== undefined ? { value } : {}) };
}

function readMaterialValue(node: Element, unsupported: string): string | undefined {
  if (node.children.length === 0) return undefined;
  if (node.children.length !== 1 || node.children[0]?.name !== "value") throw new OutsideProfile(unsupported);
  const value = literalChild(node.children[0]);
  if (!boundedText(value)) throw new OutsideProfile(unsupported);
  return value;
}

function readPartOfRelation(node: Element): IdsPartOfRelation | undefined {
  const raw = node.attributes.get("relation");
  if (raw === undefined) return undefined;
  if (!PART_OF_RELATION_SET.has(raw)) {
    throw new OutsideProfile(`A partOf facet must name one of these IFC relationships: ${IDS_PART_OF_RELATIONS.join(", ")}.`);
  }
  return raw as IdsPartOfRelation;
}

function readRequirementFacet(node: Element, unsupported: string): IdsRequirementFacet {
  if (node.name === "attribute") {
    if (!structure(node, ["name", "value"], ["cardinality", "instructions"])) throw new OutsideProfile(unsupported);
    readCardinality(node, false, unsupported);
    if (literalChild(node.children[0]) !== "Name") throw new OutsideProfile(unsupported);
    const expected = literalChild(node.children[1]);
    if (!boundedText(expected)) throw new OutsideProfile(unsupported);
    return { facet: "attribute", attribute: "Name", expected, cardinality: "required" };
  }
  if (node.name === "property") {
    // A property facet without dataType, with a URI, or with optional/prohibited cardinality is outside this profile.
    if (!structure(node, ["propertySet", "baseName", "value"], ["dataType", "cardinality", "instructions"])) throw new OutsideProfile(unsupported);
    readCardinality(node, false, unsupported);
    const dataType = node.attributes.get("dataType");
    const propertySet = literalChild(node.children[0]);
    const baseName = literalChild(node.children[1]);
    const expected = literalChild(node.children[2]);
    if (!IDS_TEXT_DATA_TYPES.some((type) => type === dataType)) {
      throw new OutsideProfile(`A property requirement must name one of these data types: ${IDS_TEXT_DATA_TYPES.join(", ")}.`);
    }
    if (!boundedText(propertySet) || !boundedText(baseName) || !boundedText(expected)) throw new OutsideProfile(unsupported);
    return { facet: "property", propertySet, baseName, dataType: dataType as IdsTextDataType, expected, cardinality: "required" };
  }
  if (node.name === "classification") {
    if (!onlyAttributes(node, ["cardinality", "instructions"])) throw new OutsideProfile(unsupported);
    const cardinality = readCardinality(node, true, unsupported);
    const { system, value } = readClassificationChildren(node, true, unsupported);
    if (system === undefined) throw new OutsideProfile("A classification requirement must name a classification system.");
    return { facet: "classification", system, ...(value !== undefined ? { value } : {}), cardinality };
  }
  if (node.name === "material") {
    if (!onlyAttributes(node, ["cardinality", "instructions"])) throw new OutsideProfile(unsupported);
    const cardinality = readCardinality(node, true, unsupported);
    const value = readMaterialValue(node, unsupported);
    return { facet: "material", ...(value !== undefined ? { value } : {}), cardinality };
  }
  if (node.name === "partOf") {
    if (!structure(node, ["entity"], ["relation", "cardinality", "instructions"])) throw new OutsideProfile(unsupported);
    const relation = readPartOfRelation(node);
    const cardinality = readCardinality(node, true, unsupported);
    const entityChild = node.children[0];
    if (!entityChild) throw new OutsideProfile(unsupported);
    const target = readEntityFacet(entityChild, unsupported);
    return {
      facet: "partOf",
      ...(relation !== undefined ? { relation } : {}),
      parentEntity: target.entity,
      ...(target.predefinedType !== undefined ? { parentPredefinedType: target.predefinedType } : {}),
      cardinality,
    };
  }
  throw new OutsideProfile(unsupported);
}

/** Deliberately rejects the whole document outside this shape, rather than passing on a partial rule. */
function readRule(root: Element): IdsRule {
  const unsupported = "This verifier checks one IFC4X3_ADD2 specification with required rooted-entity applicability and literal Name, text property, classification, material, or partOf requirements.";
  if (root.name !== "ids" || !structure(root, ["info", "specifications"], [SCHEMA_HINT])) throw new OutsideProfile(unsupported);
  const schemaHint = root.attributes.get(SCHEMA_HINT)?.trim();
  if (schemaHint !== undefined && !/^http:\/\/standards\.buildingsmart\.org\/IDS\s+https?:\/\/standards\.buildingsmart\.org\/IDS\/1\.0\/ids\.xsd$/.test(schemaHint)) {
    throw new OutsideProfile("The document does not name the IDS 1.0 schema.");
  }
  const [info, specs] = root.children;
  const infoNames = ["title", "copyright", "version", "description", "author", "date", "purpose", "milestone"];
  if (!info || info.text.trim() || info.attributes.size || info.children[0]?.name !== "title" || info.children.some((item, i) =>
    item.attributes.size || item.children.length > 0 || !infoNames.includes(item.name)
    || (i > 0 && infoNames.indexOf(item.name) <= infoNames.indexOf(info.children[i - 1]?.name ?? "")))) throw new OutsideProfile(unsupported);
  if (!structure(specs, ["specification"])) throw new OutsideProfile(unsupported);
  const [spec] = specs.children;
  if (!structure(spec, ["applicability", "requirements"], ["name", "ifcVersion", "identifier", "description", "instructions"])) {
    throw new OutsideProfile(unsupported);
  }
  const versions = (spec.attributes.get("ifcVersion") ?? "").trim().split(/\s+/).filter(Boolean);
  if (versions.length === 0 || !versions.every((v) => VALID_IDS_IFC_VERSIONS.has(v)) || !versions.includes(IFC_SCHEMA)) {
    throw new OutsideProfile(unsupported);
  }
  const name = spec.attributes.get("name");
  const identifier = spec.attributes.get("identifier");
  if (!name?.trim() || name.length > 200 || (identifier !== undefined && identifier.length > 200)) throw new OutsideProfile(unsupported);
  const [applicability, requirements] = spec.children;
  if (!applicability || !onlyAttributes(applicability, ["minOccurs", "maxOccurs"])
    || applicability.attributes.get("minOccurs") !== "1" || applicability.attributes.get("maxOccurs") !== "unbounded"
    || applicability.children.length === 0) {
    throw new OutsideProfile(unsupported);
  }
  let entityFacet: { readonly entity: string; readonly predefinedType?: string } | undefined;
  const extraApplicability: IdsApplicabilityFacet[] = [];
  for (const child of applicability.children) {
    if (child.name === "entity") {
      if (entityFacet) throw new OutsideProfile(unsupported);
      entityFacet = readEntityFacet(child, unsupported);
    } else if (child.name === "classification") {
      if (!onlyAttributes(child, [])) throw new OutsideProfile(unsupported);
      extraApplicability.push({ facet: "classification", ...readClassificationChildren(child, false, unsupported) });
    } else if (child.name === "material") {
      if (!onlyAttributes(child, [])) throw new OutsideProfile(unsupported);
      const value = readMaterialValue(child, unsupported);
      extraApplicability.push({ facet: "material", ...(value !== undefined ? { value } : {}) });
    } else if (child.name === "partOf") {
      if (!structure(child, ["entity"], ["relation"])) throw new OutsideProfile(unsupported);
      const relation = readPartOfRelation(child);
      const entityChild = child.children[0];
      if (!entityChild) throw new OutsideProfile(unsupported);
      const target = readEntityFacet(entityChild, unsupported);
      extraApplicability.push({
        facet: "partOf",
        ...(relation !== undefined ? { relation } : {}),
        entity: target.entity,
        ...(target.predefinedType !== undefined ? { predefinedType: target.predefinedType } : {}),
      });
    } else {
      throw new OutsideProfile(unsupported);
    }
  }
  if (!entityFacet) throw new OutsideProfile(unsupported);

  if (!requirements || !onlyAttributes(requirements, ["description"]) || requirements.children.length === 0) {
    throw new OutsideProfile(unsupported);
  }
  const reqFacets = requirements.children.map((child) => readRequirementFacet(child, unsupported));
  const head: IdsRuleHeader = {
    name,
    ...(identifier !== undefined ? { identifier } : {}),
    entity: entityFacet.entity,
    ...(entityFacet.predefinedType !== undefined ? { predefinedType: entityFacet.predefinedType } : {}),
    ...(extraApplicability.length > 0 ? { applicability: extraApplicability } : {}),
  };
  const only = reqFacets.length === 1 ? reqFacets[0] : undefined;
  if (only) {
    if (only.facet === "attribute") return { ...head, facet: "attribute", attribute: "Name", expected: only.expected };
    if (only.facet === "property") {
      return { ...head, facet: "property", propertySet: only.propertySet, baseName: only.baseName, dataType: only.dataType, expected: only.expected };
    }
    if (only.facet === "classification") {
      return { ...head, facet: "classification", system: only.system, ...(only.value !== undefined ? { value: only.value } : {}), cardinality: only.cardinality };
    }
    if (only.facet === "material") {
      return { ...head, facet: "material", ...(only.value !== undefined ? { value: only.value } : {}), cardinality: only.cardinality };
    }
    return {
      ...head,
      facet: "partOf",
      ...(only.relation !== undefined ? { relation: only.relation } : {}),
      parentEntity: only.parentEntity,
      ...(only.parentPredefinedType !== undefined ? { parentPredefinedType: only.parentPredefinedType } : {}),
      cardinality: only.cardinality,
    };
  }
  return { ...head, facet: "multiple", requirements: reqFacets };
}

class NotCheckable extends Error {}

/** An unreadable link must not turn into an absent override and allow a type default. */
function refs(token: StepToken | undefined): number[] {
  if (token?.kind === "ref") return [token.id];
  if (token?.kind === "list" && token.items.length > 0) return token.items.map((item) => {
    if (item.kind !== "ref") throw new NotCheckable("An IFC relationship contains an unreadable reference.");
    return item.id;
  });
  throw new NotCheckable("An IFC relationship has no readable references.");
}

function optionalRefs(token: StepToken | undefined): number[] {
  if (!token || token.kind === "null") return [];
  if (token.kind === "list") return token.items.map((item) => {
    if (item.kind !== "ref") throw new NotCheckable("An IFC list contains an unreadable reference.");
    return item.id;
  });
  if (token.kind === "ref") return [token.id];
  throw new NotCheckable("An IFC relationship contains an unreadable reference list.");
}

function singleRef(token: StepToken | undefined, message: string): number {
  if (token?.kind !== "ref") throw new NotCheckable(message);
  return token.id;
}

function isTypeObjectEntity(type: string): boolean {
  return type.endsWith("TYPE") || type.endsWith("STYLE") || type === "IFCTYPEOBJECT" || type === "IFCTYPEPRODUCT";
}

/** Attribute index of `PredefinedType` on non-element rooted entities that carry one in IFC4X3_ADD2. */
const EXTRA_PREDEFINED_TYPE_INDEX: Readonly<Record<string, number>> = {
  IFCSPACE: 9,
  IFCDISTRIBUTIONSYSTEM: 6,
  IFCDISTRIBUTIONCIRCUIT: 6,
  IFCBUILTSYSTEM: 5,
  IFCBUILDINGSYSTEM: 5,
  IFCDISTRIBUTIONPORT: 8,
  IFCFACILITYPART: 9,
  IFCFACILITYPARTCOMMON: 9,
  IFCBRIDGE: 9,
  IFCBRIDGEPART: 9,
  IFCROAD: 9,
  IFCROADPART: 9,
  IFCRAILWAY: 9,
  IFCRAILWAYPART: 9,
  IFCMARINEFACILITY: 9,
  IFCMARINEPART: 9,
  IFCSPACETYPE: 9,
  IFCSPATIALZONETYPE: 9,
};

const predefinedTypeIndexCache = new Map<string, number | undefined>();

function predefinedTypeIndex(entityType: string): number | undefined {
  if (predefinedTypeIndexCache.has(entityType)) return predefinedTypeIndexCache.get(entityType);
  let index = EXTRA_PREDEFINED_TYPE_INDEX[entityType];
  if (index === undefined) {
    const canonical = ifcEntityName(entityType);
    if (canonical) {
      const own = ownAttributes(canonical);
      const pos = own.indexOf("PredefinedType");
      if (pos >= 0) {
        const prefix = canonical === "IfcSpatialZone" ? 7 : canonical.endsWith("Type") ? 9 : 8;
        index = prefix + pos;
      }
    }
  }
  predefinedTypeIndexCache.set(entityType, index);
  return index;
}

function directPredefinedType(entity: ReadEntity): string | undefined {
  const index = predefinedTypeIndex(entity.type);
  if (index === undefined) return undefined;
  const token = entity.args[index];
  if (!token || token.kind === "null") return undefined;
  if (token.kind !== "enum") throw new NotCheckable(`An entity's PredefinedType could not be read on ${entity.type}.`);
  if (token.value === "NOTDEFINED") return undefined;
  if (token.value === "USERDEFINED") {
    // Occurrence: ObjectType (args[4]); Type object: ElementType (args[8]).
    const custom = entity.args[isTypeObjectEntity(entity.type) ? 8 : 4];
    if (!custom || custom.kind === "null") return undefined;
    if (custom.kind !== "string") throw new NotCheckable(`A USERDEFINED entity's ObjectType/ElementType could not be read on ${entity.type}.`);
    return custom.value;
  }
  return token.value;
}

function buildTypeResolver(step: StepFile, typeLinks: readonly ReadEntity[]) {
  const byObject = new Map<number, (StepToken | undefined)[]>();
  for (const rel of typeLinks) {
    const target = rel.args[5];
    for (const object of refs(rel.args[4])) {
      const list = byObject.get(object);
      if (list) list.push(target);
      else byObject.set(object, [target]);
    }
  }
  return (objectId: number, ownerType?: string): ReadEntity | undefined => {
    const targets = byObject.get(objectId);
    if (!targets || targets.length === 0) return undefined;
    if (targets.length > 1) throw new NotCheckable("An element is assigned to more than one type.");
    const token = targets[0];
    if (token?.kind !== "ref") throw new NotCheckable("An element's type relationship cannot be read.");
    const type = step.entities.get(token.id);
    if (!type) throw new NotCheckable("An element's type refers to a missing record.");
    if (ownerType === "IFCDOOR" && type.type !== "IFCDOORTYPE" && type.type !== "IFCDOORSTYLE") {
      throw new NotCheckable("The assigned type is not a door type.");
    }
    if (!isTypeObjectEntity(type.type)) throw new NotCheckable("The assigned type is not an IFC type object.");
    return type;
  };
}

/**
 * The element's property sets the way IDS reads them: sets attached to the
 * occurrence, then sets attached to its type. A property on the occurrence
 * wins over one with the same set and name on the type. Anything ambiguous
 * (two sets or two properties with the same name in one place, a quantity set
 * with the requested name, a non-single value) is not checked.
 */
function buildPropertyIndex(
  step: StepFile,
  propLinks: readonly ReadEntity[],
  typeOf: ReturnType<typeof buildTypeResolver>,
) {
  const occurrenceLinks = new Map<number, (StepToken | undefined)[]>();
  const resolve = (id: number): ReadEntity => {
    const item = step.entities.get(id);
    if (!item) throw new NotCheckable("An element's property or type refers to a missing record.");
    return item;
  };
  for (const entity of propLinks) {
    const link = entity.args[5];
    for (const object of refs(entity.args[4])) {
      const items = occurrenceLinks.get(object);
      if (items) items.push(link);
      else occurrenceLinks.set(object, [link]);
    }
  }
  const occurrenceSetIds = (objectId: number): number[] => {
    const links = occurrenceLinks.get(objectId);
    if (!links) return [];
    const ids: number[] = [];
    for (const link of links) {
      if (link?.kind === "typed" && link.type === "IFCPROPERTYSETDEFINITIONSET") {
        for (const id of refs(link.value)) ids.push(id);
      } else if (link?.kind === "ref") {
        ids.push(link.id);
      } else {
        throw new NotCheckable("An element's property set cannot be read.");
      }
    }
    return ids;
  };
  const named = (setIds: readonly number[], setName: string) => {
    const hits = setIds.map(resolve).filter((set) => {
      if (set.args[2]?.kind !== "string") throw new NotCheckable("An element's property set name cannot be read.");
      return set.args[2].value === setName;
    });
    if (hits.some((set) => set?.type === "IFCELEMENTQUANTITY")) throw new NotCheckable("A quantity set has the required property set name. Quantities aren't checked.");
    if (hits.length > 1) throw new NotCheckable("An element has two property sets with the required name in one place.");
    if (hits[0] && hits[0].type !== "IFCPROPERTYSET") throw new NotCheckable("The named set is not an IFC property set.");
    return hits[0];
  };
  const propertyIn = (set: ReadEntity | undefined, baseName: string) => {
    if (!set) return undefined;
    const hits = refs(set.args[4]).map(resolve).filter((item) => {
      if (item.args[0]?.kind !== "string") throw new NotCheckable("An element's property name cannot be read.");
      return item.args[0].value === baseName;
    });
    if (hits.length > 1) throw new NotCheckable("A property set holds the required property twice.");
    if (hits[0] && hits[0].type !== "IFCPROPERTYSINGLEVALUE") throw new NotCheckable("The required property isn't a single value. Only single values are checked.");
    return hits[0];
  };
  return (objectId: number, ownerType: string, propertySet: string, baseName: string) => {
    const type = typeOf(objectId, ownerType);
    const typeSets = !type || type.args[5]?.kind === "null" ? [] : refs(type.args[5]);
    return propertyIn(named(occurrenceSetIds(objectId), propertySet), baseName)
      ?? propertyIn(named(typeSets, propertySet), baseName);
  };
}

interface ResolvedClassification {
  readonly system: string | undefined;
  readonly codes: readonly string[];
}

/**
 * Indexes `IfcRelAssociatesClassification` once per STEP file in O(N), resolving
 * `IfcClassificationReference` (Identification / ItemReference, falling back to Name when absent,
 * and walking ReferencedSource through parent references up to `IfcClassification.Name`) as well
 * as direct `IfcClassification` associations. Includes classifications inherited via `IfcRelDefinesByType`.
 */
function buildClassificationIndex(
  step: StepFile,
  classLinks: readonly ReadEntity[],
  typeOf: ReturnType<typeof buildTypeResolver>,
) {
  const directLinks = new Map<number, (StepToken | undefined)[]>();
  for (const rel of classLinks) {
    const target = rel.args[5];
    for (const object of refs(rel.args[4])) {
      const list = directLinks.get(object);
      if (list) list.push(target);
      else directLinks.set(object, [target]);
    }
  }
  const cache = new Map<number, ResolvedClassification>();
  const resolveTarget = (token: StepToken | undefined): ResolvedClassification => {
    const id = singleRef(token, "A classification relationship has an unreadable target.");
    const cached = cache.get(id);
    if (cached) return cached;
    const target = step.entities.get(id);
    if (!target) throw new NotCheckable("A classification relationship refers to a missing record.");
    let resolved: ResolvedClassification;
    if (target.type === "IFCCLASSIFICATION") {
      const nameToken = target.args[3];
      if (nameToken && nameToken.kind !== "string" && nameToken.kind !== "null") {
        throw new NotCheckable("An IfcClassification Name cannot be read.");
      }
      resolved = { system: nameToken?.kind === "string" ? nameToken.value : undefined, codes: [] };
    } else if (target.type === "IFCCLASSIFICATIONREFERENCE") {
      const codes: string[] = [];
      const visited = new Set<number>();
      let current: ReadEntity | undefined = target;
      let system: string | undefined;
      while (current) {
        if (visited.has(current.id)) throw new NotCheckable("A classification reference chain contains a cycle.");
        visited.add(current.id);
        if (current.type === "IFCCLASSIFICATION") {
          const nameToken = current.args[3];
          if (nameToken && nameToken.kind !== "string" && nameToken.kind !== "null") {
            throw new NotCheckable("An IfcClassification Name cannot be read.");
          }
          system = nameToken?.kind === "string" ? nameToken.value : undefined;
          break;
        }
        if (current.type !== "IFCCLASSIFICATIONREFERENCE") {
          throw new NotCheckable("A classification reference points to an unexpected entity.");
        }
        // IfcClassificationReference: Location, Identification (IFC2X3: ItemReference), Name, ReferencedSource, ...
        const ident = current.args[1];
        const name = current.args[2];
        if (ident && ident.kind !== "string" && ident.kind !== "null") {
          throw new NotCheckable("An IfcClassificationReference Identification cannot be read.");
        }
        if (name && name.kind !== "string" && name.kind !== "null") {
          throw new NotCheckable("An IfcClassificationReference Name cannot be read.");
        }
        const code = ident?.kind === "string" && ident.value.length > 0
          ? ident.value
          : name?.kind === "string" && name.value.length > 0 ? name.value : undefined;
        if (code !== undefined) codes.push(code);
        const source = current.args[3];
        if (!source || source.kind === "null") break;
        const nextId = singleRef(source, "A classification ReferencedSource cannot be read.");
        const next = step.entities.get(nextId);
        if (!next) throw new NotCheckable("A classification ReferencedSource refers to a missing record.");
        current = next;
      }
      resolved = { system, codes };
    } else {
      throw new NotCheckable("A classification relationship points to an unsupported entity.");
    }
    cache.set(id, resolved);
    return resolved;
  };
  return (objectId: number, ownerType: string): readonly ResolvedClassification[] => {
    const out: ResolvedClassification[] = [];
    for (const token of directLinks.get(objectId) ?? []) out.push(resolveTarget(token));
    const type = typeOf(objectId, ownerType);
    if (type) {
      for (const token of directLinks.get(type.id) ?? []) out.push(resolveTarget(token));
    }
    return out;
  };
}

interface ResolvedMaterial {
  readonly hasMaterial: boolean;
  readonly values: ReadonlySet<string>;
}

/**
 * Indexes `IfcRelAssociatesMaterial` once per STEP file in O(N), traversing all standard IFC4/IFC4X3
 * material representations (`IfcMaterial`, layer sets/usages, profile sets/usages, constituent sets,
 * and material lists). Occurrence assignments override type-level assignments; broken occurrence links
 * are never silently skipped to inherit from a type.
 */
function buildMaterialIndex(
  step: StepFile,
  matLinks: readonly ReadEntity[],
  typeOf: ReturnType<typeof buildTypeResolver>,
) {
  const directLinks = new Map<number, (StepToken | undefined)[]>();
  for (const rel of matLinks) {
    const target = rel.args[5];
    for (const object of refs(rel.args[4])) {
      const list = directLinks.get(object);
      if (list) list.push(target);
      else directLinks.set(object, [target]);
    }
  }
  const cache = new Map<number, ResolvedMaterial>();
  const addOptionalString = (token: StepToken | undefined, values: Set<string>, field: string): boolean => {
    if (!token || token.kind === "null") return false;
    if (token.kind !== "string") throw new NotCheckable(`A material ${field} could not be read.`);
    if (token.value.length > 0) {
      values.add(token.value);
      return true;
    }
    return false;
  };
  const walk = (id: number, visited: Set<number>): ResolvedMaterial => {
    const cached = cache.get(id);
    if (cached) return cached;
    if (visited.has(id)) throw new NotCheckable("A material definition contains a cycle.");
    visited.add(id);
    const entity = step.entities.get(id);
    if (!entity) throw new NotCheckable("A material relationship refers to a missing record.");
    const values = new Set<string>();
    let hasMaterial = false;
    const mergeChild = (childId: number) => {
      const child = walk(childId, visited);
      if (child.hasMaterial) hasMaterial = true;
      for (const v of child.values) values.add(v);
    };
    switch (entity.type) {
      case "IFCMATERIAL":
        hasMaterial = true;
        addOptionalString(entity.args[0], values, "Name");
        addOptionalString(entity.args[2], values, "Category");
        break;
      case "IFCMATERIALLAYERSETUSAGE":
      case "IFCMATERIALPROFILESETUSAGE":
      case "IFCMATERIALPROFILESETUSAGETAPERING":
        mergeChild(singleRef(entity.args[0], `A ${entity.type} refers to an unreadable set.`));
        break;
      case "IFCMATERIALLAYERSET":
        if (addOptionalString(entity.args[1], values, "LayerSetName")) hasMaterial = true;
        for (const layerId of optionalRefs(entity.args[0])) mergeChild(layerId);
        break;
      case "IFCMATERIALLAYER":
        if (addOptionalString(entity.args[3], values, "Name")) hasMaterial = true;
        if (addOptionalString(entity.args[5], values, "Category")) hasMaterial = true;
        if (entity.args[0] && entity.args[0].kind !== "null") {
          mergeChild(singleRef(entity.args[0], "An IfcMaterialLayer refers to an unreadable material."));
        }
        break;
      case "IFCMATERIALPROFILESET":
        if (addOptionalString(entity.args[0], values, "Name")) hasMaterial = true;
        for (const profileId of optionalRefs(entity.args[2])) mergeChild(profileId);
        break;
      case "IFCMATERIALPROFILE":
        if (addOptionalString(entity.args[0], values, "Name")) hasMaterial = true;
        if (addOptionalString(entity.args[5], values, "Category")) hasMaterial = true;
        if (entity.args[2] && entity.args[2].kind !== "null") {
          mergeChild(singleRef(entity.args[2], "An IfcMaterialProfile refers to an unreadable material."));
        }
        break;
      case "IFCMATERIALCONSTITUENTSET":
        if (addOptionalString(entity.args[0], values, "Name")) hasMaterial = true;
        for (const constituentId of optionalRefs(entity.args[2])) mergeChild(constituentId);
        break;
      case "IFCMATERIALCONSTITUENT":
        if (addOptionalString(entity.args[0], values, "Name")) hasMaterial = true;
        if (addOptionalString(entity.args[4], values, "Category")) hasMaterial = true;
        mergeChild(singleRef(entity.args[2], "An IfcMaterialConstituent refers to an unreadable material."));
        break;
      case "IFCMATERIALLIST":
        for (const matId of optionalRefs(entity.args[0])) mergeChild(matId);
        break;
      default:
        throw new NotCheckable(`Unsupported material representation: ${entity.type}.`);
    }
    visited.delete(id);
    const resolved: ResolvedMaterial = { hasMaterial, values };
    cache.set(id, resolved);
    return resolved;
  };
  const resolveList = (tokens: readonly (StepToken | undefined)[]): ResolvedMaterial => {
    const values = new Set<string>();
    let hasMaterial = false;
    for (const token of tokens) {
      const id = singleRef(token, "A material relationship has an unreadable target.");
      const item = walk(id, new Set());
      if (item.hasMaterial) hasMaterial = true;
      for (const v of item.values) values.add(v);
    }
    return { hasMaterial, values };
  };
  return (objectId: number, ownerType: string): ResolvedMaterial => {
    const own = directLinks.get(objectId);
    if (own && own.length > 0) return resolveList(own);
    const type = typeOf(objectId, ownerType);
    if (type) {
      const inherited = directLinks.get(type.id);
      if (inherited && inherited.length > 0) return resolveList(inherited);
    }
    return { hasMaterial: false, values: new Set() };
  };
}

/**
 * Indexes parent relationships once per STEP file in O(N) for the IDS 1.0 `partOf` facet:
 * `IFCRELAGGREGATES`, `IFCRELCONTAINEDINSPATIALSTRUCTURE`, `IFCRELNESTS`, `IFCRELASSIGNSTOGROUP`
 * (including `IFCRELASSIGNSTOGROUPBYFACTOR`), `IFCRELVOIDSELEMENT`, and `IFCRELFILLSELEMENT`.
 *
 * Traversal semantics per IDS 1.0:
 * - `IFCRELAGGREGATES`, `IFCRELNESTS`, `IFCRELASSIGNSTOGROUP`: transitive ancestor walk (cycle-safe).
 * - `IFCRELCONTAINEDINSPATIALSTRUCTURE`, `IFCRELVOIDSELEMENT`, `IFCRELFILLSELEMENT`: direct parent check.
 * - Omitted `relation`: cycle-safe transitive walk across all six parent relationship types.
 */
function buildPartOfIndex(
  step: StepFile,
  partOfLinks: readonly ReadEntity[],
  effectivePredefinedType: (entity: ReadEntity) => string | undefined,
) {
  const byRel: Record<IdsPartOfRelation, Map<number, number[]>> = {
    IFCRELAGGREGATES: new Map(),
    IFCRELCONTAINEDINSPATIALSTRUCTURE: new Map(),
    IFCRELNESTS: new Map(),
    IFCRELASSIGNSTOGROUP: new Map(),
    IFCRELVOIDSELEMENT: new Map(),
    IFCRELFILLSELEMENT: new Map(),
  };
  const addEdge = (rel: IdsPartOfRelation, childId: number, parentId: number) => {
    const map = byRel[rel];
    const existing = map.get(childId);
    if (existing) existing.push(parentId);
    else map.set(childId, [parentId]);
  };
  for (const entity of partOfLinks) {
    if (entity.type === "IFCRELAGGREGATES" || entity.type === "IFCRELNESTS") {
      const parentId = singleRef(entity.args[4], `A ${entity.type} has an unreadable RelatingObject.`);
      for (const childId of refs(entity.args[5])) addEdge(entity.type, childId, parentId);
    } else if (entity.type === "IFCRELCONTAINEDINSPATIALSTRUCTURE") {
      const parentId = singleRef(entity.args[5], "An IFCRELCONTAINEDINSPATIALSTRUCTURE has an unreadable RelatingStructure.");
      for (const childId of refs(entity.args[4])) addEdge(entity.type, childId, parentId);
    } else if (entity.type === "IFCRELASSIGNSTOGROUP" || entity.type === "IFCRELASSIGNSTOGROUPBYFACTOR") {
      const parentId = singleRef(entity.args[6], "An IFCRELASSIGNSTOGROUP has an unreadable RelatingGroup.");
      for (const childId of refs(entity.args[4])) addEdge("IFCRELASSIGNSTOGROUP", childId, parentId);
    } else if (entity.type === "IFCRELVOIDSELEMENT" || entity.type === "IFCRELFILLSELEMENT") {
      const parentId = singleRef(entity.args[4], `A ${entity.type} has an unreadable relating element.`);
      const childId = singleRef(entity.args[5], `A ${entity.type} has an unreadable related element.`);
      addEdge(entity.type, childId, parentId);
    }
  }
  const parentsOf = (nodeId: number, relation: IdsPartOfRelation | undefined): number[] => {
    if (relation !== undefined) return byRel[relation].get(nodeId) ?? [];
    const out: number[] = [];
    for (const rel of IDS_PART_OF_RELATIONS) {
      const list = byRel[rel].get(nodeId);
      if (list) for (const id of list) out.push(id);
    }
    return out;
  };
  return (objectId: number, relation: IdsPartOfRelation | undefined, targetEntity: string, targetPredefinedType: string | undefined): boolean => {
    const transitive = relation === undefined || TRANSITIVE_PART_OF_RELATIONS.has(relation);
    const visited = new Set<number>([objectId]);
    const queue: number[] = [];
    for (const parentId of parentsOf(objectId, relation)) {
      if (!visited.has(parentId)) {
        visited.add(parentId);
        queue.push(parentId);
      }
    }
    let cursor = 0;
    while (cursor < queue.length) {
      const parentId = queue[cursor++];
      if (parentId === undefined) break;
      const parent = step.entities.get(parentId);
      if (!parent) throw new NotCheckable("A parent relationship refers to a missing record.");
      if (parent.type === targetEntity && (targetPredefinedType === undefined || effectivePredefinedType(parent) === targetPredefinedType)) {
        return true;
      }
      if (transitive) {
        for (const nextId of parentsOf(parentId, relation)) {
          if (!visited.has(nextId)) {
            visited.add(nextId);
            queue.push(nextId);
          }
        }
      }
    }
    return false;
  };
}

/** Why one applicable element failed. */
export type IdsFindingReason =
  | "missing-name"
  | "different-name"
  | "missing-property"
  | "different-data-type"
  | "different-value"
  | "missing-classification"
  | "different-classification-system"
  | "different-classification-value"
  | "prohibited-classification"
  | "missing-material"
  | "different-material"
  | "prohibited-material"
  | "not-part-of"
  | "prohibited-part-of";

function propertyFinding(property: ReadEntity | undefined, dataType: IdsTextDataType, expected: string): IdsFindingReason | undefined {
  const value = property?.args[2];
  if (!value || value.kind === "null") return "missing-property";
  if (value.kind !== "typed" || value.type !== dataType) return "different-data-type";
  if (value.value.kind !== "string") throw new NotCheckable("A text property's value could not be read.");
  return value.value.value === expected ? undefined : "different-value";
}

function matchesClassification(
  entries: readonly ResolvedClassification[],
  system: string | undefined,
  value: string | undefined,
): boolean {
  if (entries.length === 0) return false;
  return entries.some((entry) =>
    (system === undefined || entry.system === system)
    && (value === undefined || entry.codes.includes(value)));
}

function classificationFinding(
  entries: readonly ResolvedClassification[],
  system: string,
  value: string | undefined,
  cardinality: IdsCardinality,
): IdsFindingReason | undefined {
  const matched = matchesClassification(entries, system, value);
  if (cardinality === "prohibited") return matched ? "prohibited-classification" : undefined;
  if (matched) return undefined;
  if (entries.length === 0) return "missing-classification";
  if (!entries.some((entry) => entry.system === system)) return "different-classification-system";
  return "different-classification-value";
}

function matchesMaterial(material: ResolvedMaterial, value: string | undefined): boolean {
  if (!material.hasMaterial) return false;
  return value === undefined ? true : material.values.has(value);
}

function materialFinding(
  material: ResolvedMaterial,
  value: string | undefined,
  cardinality: IdsCardinality,
): IdsFindingReason | undefined {
  const matched = matchesMaterial(material, value);
  if (cardinality === "prohibited") return matched ? "prohibited-material" : undefined;
  if (matched) return undefined;
  return material.hasMaterial ? "different-material" : "missing-material";
}

function partOfFinding(matched: boolean, cardinality: IdsCardinality): IdsFindingReason | undefined {
  if (cardinality === "prohibited") return matched ? "prohibited-part-of" : undefined;
  return matched ? undefined : "not-part-of";
}

/** Why a check gave no answer. */
export type IdsNotCheckedCode = "input-limit" | "unsupported-ids" | "unreadable-ids" | "unsupported-ifc" | "unreadable-ifc";

/** One applicable element that failed the requirement, by the GlobalId the file gives it. */
export interface IdsFinding {
  readonly globalId: string;
  readonly reason: IdsFindingReason;
}

export type IfcIdsCheck =
  | { readonly status: "not-checked"; readonly code: IdsNotCheckedCode; readonly reason: string }
  | {
    readonly status: "pass" | "fail";
    readonly rule: IdsRule;
    readonly ifcSchema: typeof IFC_SCHEMA;
    /** Applicable elements in the file. */
    readonly checked: number;
    readonly passed: number;
    readonly failed: number;
    /** The first failing elements in file order, at most `findingsLimit`. */
    readonly findings: readonly IdsFinding[];
    /** The IDS requires at least one applicable element and the file has none. */
    readonly reason?: "no-required-objects";
  };

export interface IfcIdsCheckOptions {
  /** How many failing elements to name. Default 20. */
  readonly findingsLimit?: number;
  /**
   * The largest IFC file to read, in bytes. Default 16 MiB, for a file someone hands over. A caller that wrote the
   * file itself in this process may allow more.
   */
  readonly maxIfcBytes?: number;
}

// Reject an already oversized string before allocating a UTF-8 copy of it.
const exceedsBytes = (value: Uint8Array | string, limit: number) =>
  value.length > limit || (typeof value === "string" && new TextEncoder().encode(value).length > limit);
const notChecked = (code: IdsNotCheckedCode, reason: string): IfcIdsCheck => ({ status: "not-checked", code, reason });

/** Read the IDS document's one rule, or say why it can't be checked, without any IFC file. */
function readIdsRule(ids: Uint8Array | string): IdsRule | Extract<IfcIdsCheck, { status: "not-checked" }> {
  if (exceedsBytes(ids, MAX_IDS_CHECK_IDS_BYTES)) return { status: "not-checked", code: "input-limit", reason: "The IDS exceeds this verifier's 64 KiB limit." };
  try { return readRule(readIdsXml(typeof ids === "string" ? ids : new TextDecoder("utf-8", { fatal: true }).decode(ids))); }
  catch (error) {
    return { status: "not-checked", ...(error instanceof OutsideProfile ? { code: "unsupported-ids", reason: error.message } : { code: "unreadable-ids", reason: "The file is not well-formed UTF-8 XML." }) };
  }
}

const READ = Symbol("ids-check-file");

/** An IFC file read once for IDS checks, as `readIfcForIds` gives it. Check it against any number of IDS documents. */
export interface IdsIfcFile {
  readonly [READ]: StepFile;
}

/** Read one IFC file for IDS checks: one complete STEP file in IFC4X3_ADD2, within the size limit. */
export function readIfcForIds(ifc: Uint8Array | string, options: Pick<IfcIdsCheckOptions, "maxIfcBytes"> = {}): IdsIfcFile | Extract<IfcIdsCheck, { status: "not-checked" }> {
  const maxIfc = options.maxIfcBytes ?? MAX_IDS_CHECK_IFC_BYTES;
  if (exceedsBytes(ifc, maxIfc)) return { status: "not-checked", code: "input-limit", reason: `The IFC exceeds this verifier's ${Math.floor(maxIfc / (1024 * 1024))} MiB limit.` };
  try {
    const text = typeof ifc === "string" ? ifc : new TextDecoder("utf-8", { fatal: true }).decode(ifc);
    if (!/^\s*ISO-10303-21;/.test(text) || !/ENDSEC;\s*END-ISO-10303-21;\s*$/.test(text)) return { status: "not-checked", code: "unreadable-ifc", reason: "Expected one complete UTF-8 STEP file." };
    // Keep every possible GlobalId owner, property kinds, classifications, and material definitions.
    // A full campus can otherwise retain millions of unrelated geometry tokens inside the script runner.
    const step = readStepSubset(
      text,
      (type) => isRootedEntity(type)
        || type.startsWith("IFCPROPERTY")
        || type === "IFCCOMPLEXPROPERTY"
        || type === "IFCCLASSIFICATION"
        || type === "IFCCLASSIFICATIONREFERENCE"
        || (type.startsWith("IFCMATERIAL") && type !== "IFCMATERIALDEFINITIONREPRESENTATION"),
    );
    if (step.schemas.length !== 1 || step.schemas[0] !== IFC_SCHEMA) return { status: "not-checked", code: "unsupported-ifc", reason: `This rule is checked only on ${IFC_SCHEMA}.` };
    return { [READ]: step };
  } catch {
    return { status: "not-checked", code: "unreadable-ifc", reason: "The IFC contains data this STEP reader cannot verify." };
  }
}

const PART_OF_STEP_TYPES = new Set([
  "IFCRELAGGREGATES",
  "IFCRELCONTAINEDINSPATIALSTRUCTURE",
  "IFCRELNESTS",
  "IFCRELASSIGNSTOGROUP",
  "IFCRELASSIGNSTOGROUPBYFACTOR",
  "IFCRELVOIDSELEMENT",
  "IFCRELFILLSELEMENT",
]);

// The opaque file owns its parsed STEP data. Keep only indexed entities and
// relationship buckets across rules, never the result of a particular rule.
interface StepIndex {
  readonly byType: ReadonlyMap<string, readonly ReadEntity[]>;
  readonly duplicateGuids: ReadonlySet<string>;
  readonly typeLinks: readonly ReadEntity[];
  readonly propLinks: readonly ReadEntity[];
  readonly classLinks: readonly ReadEntity[];
  readonly matLinks: readonly ReadEntity[];
  readonly partOfLinks: readonly ReadEntity[];
  typeOf?: ReturnType<typeof buildTypeResolver>;
  propertyOf?: ReturnType<typeof buildPropertyIndex>;
  classificationsOf?: ReturnType<typeof buildClassificationIndex>;
  materialsOf?: ReturnType<typeof buildMaterialIndex>;
  partOf?: ReturnType<typeof buildPartOfIndex>;
}
const stepIndexes = new WeakMap<StepFile, StepIndex>();

function indexStep(step: StepFile): StepIndex {
  const existing = stepIndexes.get(step);
  if (existing) return existing;
  const byType = new Map<string, ReadEntity[]>();
  const typeLinks: ReadEntity[] = [];
  const propLinks: ReadEntity[] = [];
  const classLinks: ReadEntity[] = [];
  const matLinks: ReadEntity[] = [];
  const partOfLinks: ReadEntity[] = [];
  const idsSeen = new Set<string>();
  const duplicateGuids = new Set<string>();
  for (const entity of step.entities.values()) {
    if (entity.type === "IFCRELDEFINESBYTYPE") typeLinks.push(entity);
    else if (entity.type === "IFCRELDEFINESBYPROPERTIES") propLinks.push(entity);
    else if (entity.type === "IFCRELASSOCIATESCLASSIFICATION") classLinks.push(entity);
    else if (entity.type === "IFCRELASSOCIATESMATERIAL") matLinks.push(entity);
    else if (PART_OF_STEP_TYPES.has(entity.type)) partOfLinks.push(entity);

    if (!isRootedEntity(entity.type)) continue;
    const bucket = byType.get(entity.type);
    if (bucket) bucket.push(entity);
    else byType.set(entity.type, [entity]);

    const guid = entity.args[0];
    // A material or person can have a GUID-shaped name without being an IfcRoot.
    if (guid?.kind !== "string" || !isIfcGuid(guid.value)) continue;
    if (idsSeen.has(guid.value)) duplicateGuids.add(guid.value);
    idsSeen.add(guid.value);
  }
  const index: StepIndex = { byType, duplicateGuids, typeLinks, propLinks, classLinks, matLinks, partOfLinks };
  stepIndexes.set(step, index);
  return index;
}

function ruleRequirements(rule: IdsRule): readonly IdsRequirementFacet[] {
  if (rule.facet === "multiple") return rule.requirements;
  if (rule.facet === "attribute") return [{ facet: "attribute", attribute: "Name", expected: rule.expected, cardinality: "required" }];
  if (rule.facet === "property") {
    return [{ facet: "property", propertySet: rule.propertySet, baseName: rule.baseName, dataType: rule.dataType, expected: rule.expected, cardinality: "required" }];
  }
  if (rule.facet === "classification") {
    return [{ facet: "classification", system: rule.system, ...(rule.value !== undefined ? { value: rule.value } : {}), cardinality: rule.cardinality }];
  }
  if (rule.facet === "material") {
    return [{ facet: "material", ...(rule.value !== undefined ? { value: rule.value } : {}), cardinality: rule.cardinality }];
  }
  return [{
    facet: "partOf",
    ...(rule.relation !== undefined ? { relation: rule.relation } : {}),
    parentEntity: rule.parentEntity,
    ...(rule.parentPredefinedType !== undefined ? { parentPredefinedType: rule.parentPredefinedType } : {}),
    cardinality: rule.cardinality,
  }];
}

/** Check one rule on a file already read. */
function evaluate(step: StepFile, rule: IdsRule, limit: number): IfcIdsCheck {
  const findings: IdsFinding[] = [];
  let checked = 0;
  let failed = 0;
  try {
    const index = indexStep(step);
    const requirements = ruleRequirements(rule);
    const extraApp = rule.applicability ?? [];
    const getType = () => (index.typeOf ??= buildTypeResolver(step, index.typeLinks));
    const effectivePredefinedType = (entity: ReadEntity): string | undefined => {
      const own = directPredefinedType(entity);
      if (own !== undefined) return own;
      if (isTypeObjectEntity(entity.type)) return undefined;
      const type = getType()(entity.id, entity.type);
      return type ? directPredefinedType(type) : undefined;
    };
    const getProperty = () => (index.propertyOf ??= buildPropertyIndex(step, index.propLinks, getType()));
    const getClassifications = () => (index.classificationsOf ??= buildClassificationIndex(step, index.classLinks, getType()));
    const getMaterials = () => (index.materialsOf ??= buildMaterialIndex(step, index.matLinks, getType()));
    const getPartOf = () => (index.partOf ??= buildPartOfIndex(step, index.partOfLinks, effectivePredefinedType));

    const candidates = index.byType.get(rule.entity) ?? [];
    let hasDuplicateGuid = false;
    for (const entity of candidates) {
      if (rule.predefinedType !== undefined && effectivePredefinedType(entity) !== rule.predefinedType) continue;
      let applicable = true;
      for (const filter of extraApp) {
        if (filter.facet === "classification") {
          if (!matchesClassification(getClassifications()(entity.id, entity.type), filter.system, filter.value)) {
            applicable = false;
            break;
          }
        } else if (filter.facet === "material") {
          if (!matchesMaterial(getMaterials()(entity.id, entity.type), filter.value)) {
            applicable = false;
            break;
          }
        } else if (filter.facet === "partOf") {
          if (!getPartOf()(entity.id, filter.relation, filter.entity, filter.predefinedType)) {
            applicable = false;
            break;
          }
        }
      }
      if (!applicable) continue;

      const guid = entity.args[0];
      const name = entity.args[2];
      if (guid?.kind !== "string" || !isIfcGuid(guid.value) || (name?.kind !== "string" && name?.kind !== "null")) {
        return notChecked("unreadable-ifc", "An applicable element's GlobalId or Name could not be read.");
      }
      if (index.duplicateGuids.has(guid.value)) hasDuplicateGuid = true;
      checked += 1;

      let reason: IdsFindingReason | undefined;
      for (const req of requirements) {
        if (req.facet === "attribute") {
          reason = name.kind === "string" && name.value === req.expected ? undefined : name.kind === "null" ? "missing-name" : "different-name";
        } else if (req.facet === "property") {
          reason = propertyFinding(getProperty()(entity.id, entity.type, req.propertySet, req.baseName), req.dataType, req.expected);
        } else if (req.facet === "classification") {
          reason = classificationFinding(getClassifications()(entity.id, entity.type), req.system, req.value, req.cardinality);
        } else if (req.facet === "material") {
          reason = materialFinding(getMaterials()(entity.id, entity.type), req.value, req.cardinality);
        } else {
          reason = partOfFinding(getPartOf()(entity.id, req.relation, req.parentEntity, req.parentPredefinedType), req.cardinality);
        }
        if (reason) break;
      }
      if (!reason) continue;
      failed += 1;
      if (findings.length < limit) findings.push({ globalId: guid.value, reason });
    }
    if (hasDuplicateGuid) return notChecked("unreadable-ifc", "An applicable element GlobalId occurs more than once in the file.");
  } catch (error) {
    if (error instanceof NotCheckable) return notChecked("unsupported-ifc", error.message);
    return notChecked("unreadable-ifc", "The IFC contains data this STEP reader cannot verify.");
  }
  return {
    status: checked > 0 && failed === 0 ? "pass" : "fail",
    rule, ifcSchema: IFC_SCHEMA, checked, passed: checked - failed, failed, findings,
    ...(checked === 0 ? { reason: "no-required-objects" as const } : {}),
  };
}

function freezeRule(rule: IdsRule): void {
  if (rule.applicability) {
    for (const facet of rule.applicability) Object.freeze(facet);
    Object.freeze(rule.applicability);
  }
  if (rule.facet === "multiple") {
    for (const req of rule.requirements) Object.freeze(req);
    Object.freeze(rule.requirements);
  }
  Object.freeze(rule);
}

/** Validate the XML before starting a potentially expensive export. Keep the parsed rule for the check. */
export function prepareIdsCheck(ids: Uint8Array | string, options: Pick<IfcIdsCheckOptions, "findingsLimit"> = {}) {
  const rule = readIdsRule(ids);
  if ("status" in rule) return rule;
  const limit = Math.max(0, Math.floor(options.findingsLimit ?? IDS_FINDINGS_LIMIT));
  freezeRule(rule); // a returned result must not change the next check
  return { check: (file: IdsIfcFile): IfcIdsCheck => evaluate(file[READ], rule, limit) };
}

/** Check a file read with `readIfcForIds` against one IDS document. The file is not read again. */
export function checkIdsOnIfc(file: IdsIfcFile, ids: Uint8Array | string, options: Pick<IfcIdsCheckOptions, "findingsLimit"> = {}): IfcIdsCheck {
  const prepared = prepareIdsCheck(ids, options);
  return "status" in prepared ? prepared : prepared.check(file);
}

/**
 * Check one IFC file against one IDS document. Either may be given as UTF-8 bytes or as text. Nothing is re-exported,
 * looked up or uploaded. A pass needs at least one applicable element and no failure; an unsupported IDS, an unreadable
 * file or a value that can't be pinned down is `not-checked`, never a pass. The IDS is read before the file.
 */
export function checkIfcIds(ifc: Uint8Array | string, ids: Uint8Array | string, options: IfcIdsCheckOptions = {}): IfcIdsCheck {
  const maxIfc = options.maxIfcBytes ?? MAX_IDS_CHECK_IFC_BYTES;
  if (exceedsBytes(ifc, maxIfc) || exceedsBytes(ids, MAX_IDS_CHECK_IDS_BYTES)) {
    return notChecked("input-limit", `The files exceed this verifier's ${Math.floor(maxIfc / (1024 * 1024))} MiB IFC or 64 KiB IDS limit.`);
  }
  const prepared = prepareIdsCheck(ids, options);
  if ("status" in prepared) return prepared;
  const file = readIfcForIds(ifc, options);
  return "status" in file ? file : prepared.check(file);
}
