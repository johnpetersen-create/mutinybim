// SPDX-License-Identifier: Apache-2.0
import { SaxesParser } from "saxes";
import { isIfcGuid } from "./guid";
import { readStepSubset, type ReadEntity, type StepFile, type StepToken } from "./read";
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
const IFC_ENTITY = "IFCDOOR";
/** How many failing doors a result names by default. `failed` always counts them all. */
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
  // Saxes receives already-decoded text. A different declaration can change the required Name for other readers.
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

function literal(node: Element | undefined): string | undefined {
  return node?.name === "simpleValue" && !node.attributes.size && node.children.length === 0 ? node.text : undefined;
}

/** Text-valued IFC measure types a property requirement may name. Other data types are refused, not guessed. */
export const IDS_TEXT_DATA_TYPES = ["IFCLABEL", "IFCIDENTIFIER", "IFCTEXT"] as const;
export type IdsTextDataType = (typeof IDS_TEXT_DATA_TYPES)[number];

export interface IdsRuleBase {
  readonly name: string;
  readonly identifier?: string;
  readonly expected: string;
}

/** Either the literal door Name rule or one literal, typed property in a named property set. */
export type IdsRule =
  | IdsRuleBase & { readonly facet: "attribute"; readonly attribute: "Name" }
  | IdsRuleBase & { readonly facet: "property"; readonly propertySet: string; readonly baseName: string; readonly dataType: IdsTextDataType };

function literalChild(node: Element | undefined): string | undefined {
  return structure(node, ["simpleValue"]) ? literal(node.children[0]) : undefined;
}

function boundedText(value: string | undefined): value is string {
  return !!value?.trim() && [...value].length <= 255;
}

/** Deliberately rejects the whole document outside this shape, rather than passing on a partial rule. */
function readRule(root: Element): IdsRule {
  const unsupported = "This verifier checks one IFC4X3_ADD2 specification with required IFCDOOR applicability and either literal Name equality or one literal text property.";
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
  if (!structure(spec, ["applicability", "requirements"], ["name", "ifcVersion", "identifier", "description", "instructions"])
    || spec.attributes.get("ifcVersion") !== IFC_SCHEMA) throw new OutsideProfile(unsupported);
  const name = spec.attributes.get("name");
  const identifier = spec.attributes.get("identifier");
  if (!name?.trim() || name.length > 200 || (identifier !== undefined && identifier.length > 200)) throw new OutsideProfile(unsupported);
  const [applicability, requirements] = spec.children;
  if (!structure(applicability, ["entity"], ["minOccurs", "maxOccurs"]) || applicability.attributes.get("minOccurs") !== "1" || applicability.attributes.get("maxOccurs") !== "unbounded") {
    throw new OutsideProfile(unsupported);
  }
  const [entity] = applicability.children;
  if (!structure(entity, ["name"]) || literalChild(entity.children[0]) !== IFC_ENTITY) throw new OutsideProfile(unsupported);
  const head = { name, ...(identifier !== undefined ? { identifier } : {}) };
  // Checked as a plain boolean so the property branch below still sees `requirements` as unnarrowed.
  const attributeRule: boolean = structure(requirements, ["attribute"], ["description"]);
  if (attributeRule && requirements) {
    const [attribute] = requirements.children;
    if (!structure(attribute, ["name", "value"], ["cardinality", "instructions"]) || (attribute.attributes.get("cardinality") ?? "required") !== "required"
      || literalChild(attribute.children[0]) !== "Name") throw new OutsideProfile(unsupported);
    const expected = literalChild(attribute.children[1]);
    if (!boundedText(expected)) throw new OutsideProfile(unsupported);
    return { ...head, facet: "attribute", attribute: "Name", expected };
  }
  if (!structure(requirements, ["property"], ["description"])) throw new OutsideProfile(unsupported);
  const [property] = requirements.children;
  // A property facet without dataType, with a URI, or with optional/prohibited cardinality is outside this profile.
  if (!structure(property, ["propertySet", "baseName", "value"], ["dataType", "cardinality", "instructions"])
    || (property.attributes.get("cardinality") ?? "required") !== "required") throw new OutsideProfile(unsupported);
  const dataType = property.attributes.get("dataType");
  const propertySet = literalChild(property.children[0]);
  const baseName = literalChild(property.children[1]);
  const expected = literalChild(property.children[2]);
  if (!IDS_TEXT_DATA_TYPES.some((type) => type === dataType)) {
    throw new OutsideProfile(`A property requirement must name one of these data types: ${IDS_TEXT_DATA_TYPES.join(", ")}.`);
  }
  if (!boundedText(propertySet) || !boundedText(baseName) || !boundedText(expected)) throw new OutsideProfile(unsupported);
  return { ...head, facet: "property", propertySet, baseName, dataType: dataType as IdsTextDataType, expected };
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

/**
 * The door's property sets the way IDS reads them: sets attached to the
 * occurrence, then sets attached to its type. A property on the occurrence
 * wins over one with the same set and name on the type. Anything ambiguous
 * (two sets or two properties with the same name in one place, a quantity set
 * with the requested name, a non-single value) is not checked.
 */
function propertyIndex(step: StepFile, links: readonly ReadEntity[]) {
  const occurrenceSets = new Map<number, number[]>();
  const typeOf = new Map<number, number[]>();
  const resolve = (id: number): ReadEntity => {
    const item = step.entities.get(id);
    if (!item) throw new NotCheckable("A door's property or type refers to a missing record.");
    return item;
  };
  for (const entity of links) {
    const byType = entity.type === "IFCRELDEFINESBYTYPE";
    if (!byType && entity.type !== "IFCRELDEFINESBYPROPERTIES") continue;
    const index = byType ? typeOf : occurrenceSets;
    const link = entity.args[5];
    for (const object of refs(entity.args[4])) {
      if (step.entities.get(object)?.type !== IFC_ENTITY) continue;
      const items = index.get(object) ?? [];
      if (!byType && link?.kind === "typed" && link.type === "IFCPROPERTYSETDEFINITIONSET") {
        for (const id of refs(link.value)) items.push(id);
      } else if (link?.kind === "ref") items.push(link.id);
      else throw new NotCheckable("A door's property set or type cannot be read.");
      index.set(object, items);
    }
  }
  const named = (setIds: readonly number[], setName: string) => {
    const hits = setIds.map(resolve).filter((set) => {
      if (set.args[2]?.kind !== "string") throw new NotCheckable("A door's property set name cannot be read.");
      return set.args[2].value === setName;
    });
    if (hits.some((set) => set?.type === "IFCELEMENTQUANTITY")) throw new NotCheckable("A quantity set has the required property set name. Quantities aren't checked.");
    if (hits.length > 1) throw new NotCheckable("A door has two property sets with the required name in one place.");
    if (hits[0] && hits[0].type !== "IFCPROPERTYSET") throw new NotCheckable("The named set is not an IFC property set.");
    return hits[0];
  };
  const propertyIn = (set: ReadEntity | undefined, baseName: string) => {
    if (!set) return undefined;
    const hits = refs(set.args[4]).map(resolve).filter((item) => {
      if (item.args[0]?.kind !== "string") throw new NotCheckable("A door's property name cannot be read.");
      return item.args[0].value === baseName;
    });
    if (hits.length > 1) throw new NotCheckable("A property set holds the required property twice.");
    if (hits[0] && hits[0].type !== "IFCPROPERTYSINGLEVALUE") throw new NotCheckable("The required property isn't a single value. Only single values are checked.");
    return hits[0];
  };
  return (objectId: number, rule: Extract<IdsRule, { facet: "property" }>) => {
    const types = typeOf.get(objectId) ?? [];
    if (types.length > 1) throw new NotCheckable("A door is assigned to more than one type.");
    const type = types[0] === undefined ? undefined : resolve(types[0]);
    if (type && type.type !== "IFCDOORTYPE" && type.type !== "IFCDOORSTYLE") throw new NotCheckable("The assigned type is not a door type.");
    const typeSets = !type || type.args[5]?.kind === "null" ? [] : refs(type.args[5]);
    return propertyIn(named(occurrenceSets.get(objectId) ?? [], rule.propertySet), rule.baseName)
      ?? propertyIn(named(typeSets, rule.propertySet), rule.baseName);
  };
}

/** Why one applicable door failed. */
export type IdsFindingReason = "missing-name" | "different-name" | "missing-property" | "different-data-type" | "different-value";

function propertyFinding(property: ReadEntity | undefined, rule: Extract<IdsRule, { facet: "property" }>): IdsFindingReason | undefined {
  const value = property?.args[2];
  if (!value || value.kind === "null") return "missing-property";
  if (value.kind !== "typed" || value.type !== rule.dataType) return "different-data-type";
  if (value.value.kind !== "string") throw new NotCheckable("A text property's value could not be read.");
  return value.value.value === rule.expected ? undefined : "different-value";
}

/** Why a check gave no answer. */
export type IdsNotCheckedCode = "input-limit" | "unsupported-ids" | "unreadable-ids" | "unsupported-ifc" | "unreadable-ifc";

/** One applicable door that failed the requirement, by the GlobalId the file gives it. */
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
    /** Applicable doors in the file. */
    readonly checked: number;
    readonly passed: number;
    readonly failed: number;
    /** The first failing doors in file order, at most `findingsLimit`. */
    readonly findings: readonly IdsFinding[];
    /** The IDS requires at least one door and the file has none. */
    readonly reason?: "no-required-objects";
  };

export interface IfcIdsCheckOptions {
  /** How many failing doors to name. Default 20. */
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
    // Keep every possible GlobalId owner and all property kinds (including ambiguous or unsupported ones).
    // A full campus can otherwise retain millions of unrelated geometry tokens inside the script runner.
    const step = readStepSubset(text, (type) => isRootedEntity(type) || type.startsWith("IFCPROPERTY") || type === "IFCCOMPLEXPROPERTY");
    if (step.schemas.length !== 1 || step.schemas[0] !== IFC_SCHEMA) return { status: "not-checked", code: "unsupported-ifc", reason: `This rule is checked only on ${IFC_SCHEMA}.` };
    return { [READ]: step };
  } catch {
    return { status: "not-checked", code: "unreadable-ifc", reason: "The IFC contains data this STEP reader cannot verify." };
  }
}

// The opaque file owns its parsed STEP data. Keep only applicable objects and
// relationship records across rules, never the result of a particular rule.
interface DoorIndex {
  readonly doors: readonly ReadEntity[];
  readonly links: readonly ReadEntity[];
  readonly duplicate: boolean;
  propertyOf?: ReturnType<typeof propertyIndex>;
}
const doorIndexes = new WeakMap<StepFile, DoorIndex>();

function indexDoors(step: StepFile): DoorIndex {
  const existing = doorIndexes.get(step);
  if (existing) return existing;
  const doors: ReadEntity[] = [];
  const links: ReadEntity[] = [];
  const idsSeen = new Set<string>();
  const duplicates = new Set<string>();
  for (const entity of step.entities.values()) {
    if (entity.type === "IFCRELDEFINESBYTYPE" || entity.type === "IFCRELDEFINESBYPROPERTIES") links.push(entity);
    if (entity.type === IFC_ENTITY) doors.push(entity);
    const guid = entity.args[0];
    // A material or person can have a GUID-shaped name without being an IfcRoot.
    if (guid?.kind !== "string" || !isIfcGuid(guid.value) || !isRootedEntity(entity.type)) continue;
    if (idsSeen.has(guid.value)) duplicates.add(guid.value);
    idsSeen.add(guid.value);
  }
  const duplicate = doors.some(({ args: [guid] }) => guid?.kind === "string" && duplicates.has(guid.value));
  const index = { doors, links, duplicate };
  doorIndexes.set(step, index);
  return index;
}

/** Check one rule on a file already read. */
function evaluate(step: StepFile, rule: IdsRule, limit: number): IfcIdsCheck {
  const findings: IdsFinding[] = [];
  let checked = 0;
  let failed = 0;
  try {
    const index = indexDoors(step);
    if (rule.facet === "property") index.propertyOf ??= propertyIndex(step, index.links);
    const propertyOf = index.propertyOf;
    for (const entity of index.doors) {
      const guid = entity.args[0];
      const name = entity.args[2];
      if (guid?.kind !== "string" || !isIfcGuid(guid.value) || (name?.kind !== "string" && name?.kind !== "null")) {
        return notChecked("unreadable-ifc", "An applicable door's GlobalId or Name could not be read.");
      }
      checked += 1;
      const reason = rule.facet === "attribute"
        ? name.kind === "string" && name.value === rule.expected ? undefined : name.kind === "null" ? "missing-name" : "different-name"
        : propertyFinding(propertyOf?.(entity.id, rule), rule);
      if (!reason) continue;
      failed += 1;
      if (findings.length < limit) findings.push({ globalId: guid.value, reason });
    }
    if (index.duplicate) return notChecked("unreadable-ifc", "A door GlobalId occurs more than once in the file.");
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

/** Validate the XML before starting a potentially expensive export. Keep the parsed rule for the check. */
export function prepareIdsCheck(ids: Uint8Array | string, options: Pick<IfcIdsCheckOptions, "findingsLimit"> = {}) {
  const rule = readIdsRule(ids);
  if ("status" in rule) return rule;
  const limit = Math.max(0, Math.floor(options.findingsLimit ?? IDS_FINDINGS_LIMIT));
  Object.freeze(rule); // a returned result must not change the next check
  return { check: (file: IdsIfcFile): IfcIdsCheck => evaluate(file[READ], rule, limit) };
}

/** Check a file read with `readIfcForIds` against one IDS document. The file is not read again. */
export function checkIdsOnIfc(file: IdsIfcFile, ids: Uint8Array | string, options: Pick<IfcIdsCheckOptions, "findingsLimit"> = {}): IfcIdsCheck {
  const prepared = prepareIdsCheck(ids, options);
  return "status" in prepared ? prepared : prepared.check(file);
}

/**
 * Check one IFC file against one IDS document. Either may be given as UTF-8 bytes or as text. Nothing is re-exported,
 * looked up or uploaded. A pass needs at least one applicable door and no failure; an unsupported IDS, an unreadable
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
