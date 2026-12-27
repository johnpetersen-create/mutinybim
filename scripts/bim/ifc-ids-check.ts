import { createHash } from "node:crypto";
import { isIfcGuid, readStep, type ReadEntity, type StepFile, type StepToken } from "@permitzip/bim-ifc/step-reader";
import { SaxesParser } from "saxes";

const IDS_NS = "http://standards.buildingsmart.org/IDS";
const SCHEMA_HINT = "{http://www.w3.org/2001/XMLSchema-instance}schemaLocation";
const XMLNS = "http://www.w3.org/2000/xmlns/";
const IFC_SCHEMA = "IFC4X3_ADD2";
const IFC_ENTITY = "IFCDOOR";
const SAMPLE_LIMIT = 20;
export const MAX_PINNED_IFC_BYTES = 16 * 1024 * 1024;
export const MAX_PINNED_IDS_BYTES = 64 * 1024;
export const SHA256 = /^[\da-f]{64}$/i;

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
const TEXT_DATA_TYPES = ["IFCLABEL", "IFCIDENTIFIER", "IFCTEXT"] as const;
type TextDataType = (typeof TEXT_DATA_TYPES)[number];

interface RuleBase {
  readonly name: string;
  readonly identifier?: string;
  readonly expected: string;
}

/** Either the literal door Name rule or one literal, typed property in a named property set. */
type Rule =
  | RuleBase & { readonly facet: "attribute"; readonly attribute: "Name" }
  | RuleBase & { readonly facet: "property"; readonly propertySet: string; readonly baseName: string; readonly dataType: TextDataType };

function literalChild(node: Element | undefined): string | undefined {
  return structure(node, ["simpleValue"]) ? literal(node.children[0]) : undefined;
}

function boundedText(value: string | undefined): value is string {
  return !!value?.trim() && [...value].length <= 255;
}

/** Deliberately rejects the whole document outside this shape, rather than passing on a partial rule. */
function readRule(root: Element): Rule {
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
    || (i > 0 && infoNames.indexOf(item.name) <= infoNames.indexOf(info.children[i - 1]!.name)))) throw new OutsideProfile(unsupported);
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
  if (!TEXT_DATA_TYPES.some((type) => type === dataType)) {
    throw new OutsideProfile(`A property requirement must name one of these data types: ${TEXT_DATA_TYPES.join(", ")}.`);
  }
  if (!boundedText(propertySet) || !boundedText(baseName) || !boundedText(expected)) throw new OutsideProfile(unsupported);
  return { ...head, facet: "property", propertySet, baseName, dataType: dataType as TextDataType, expected };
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
function propertyIndex(step: StepFile) {
  const occurrenceSets = new Map<number, number[]>();
  const typeOf = new Map<number, number[]>();
  const resolve = (id: number): ReadEntity => {
    const item = step.entities.get(id);
    if (!item) throw new NotCheckable("A door's property or type refers to a missing record.");
    return item;
  };
  for (const entity of step.entities.values()) {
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
  return (objectId: number, rule: Extract<Rule, { facet: "property" }>) => {
    const types = typeOf.get(objectId) ?? [];
    if (types.length > 1) throw new NotCheckable("A door is assigned to more than one type.");
    const type = types[0] === undefined ? undefined : resolve(types[0]);
    if (type && type.type !== "IFCDOORTYPE" && type.type !== "IFCDOORSTYLE") throw new NotCheckable("The assigned type is not a door type.");
    const typeSets = !type || type.args[5]?.kind === "null" ? [] : refs(type.args[5]);
    return propertyIn(named(occurrenceSets.get(objectId) ?? [], rule.propertySet), rule.baseName)
      ?? propertyIn(named(typeSets, rule.propertySet), rule.baseName);
  };
}

type FindingReason = "missing-name" | "different-name" | "missing-property" | "different-data-type" | "different-value";

function propertyFinding(property: ReadEntity | undefined, rule: Extract<Rule, { facet: "property" }>): FindingReason | undefined {
  const value = property?.args[2];
  if (!value || value.kind === "null") return "missing-property";
  if (value.kind !== "typed" || value.type !== rule.dataType) return "different-data-type";
  if (value.value.kind !== "string") throw new NotCheckable("A text property's value could not be read.");
  return value.value.value === rule.expected ? undefined : "different-value";
}

function digest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

type NotChecked = "pin-mismatch" | "input-limit" | "unsupported-ids" | "unreadable-ids" | "unsupported-ifc" | "unreadable-ifc";

interface Receipt {
  readonly profile: "ids-1.0-ifc-door/v2";
  readonly pins: { readonly ifcSha256: string; readonly idsSha256: string };
}

export type IdsCheckResult = Receipt & (
  | { readonly status: "not-checked"; readonly code: NotChecked; readonly reason: string }
  | {
    readonly status: "pass" | "fail";
    readonly rule: Rule;
    readonly ifcSchema: typeof IFC_SCHEMA;
    readonly checked: number;
    readonly passed: number;
    readonly failed: number;
    readonly findings: readonly { readonly globalId: string; readonly reason: FindingReason }[];
    readonly reason?: "no-required-objects";
  }
);

/** Check the supplied, pinned bytes. Nothing is re-exported, looked up or uploaded. */
export function checkPinnedIfcIds(ifc: Uint8Array, ids: Uint8Array, pins: Receipt["pins"]): IdsCheckResult {
  const base = { profile: "ids-1.0-ifc-door/v2", pins: { ifcSha256: pins.ifcSha256.toLowerCase(), idsSha256: pins.idsSha256.toLowerCase() } } as const;
  const notChecked = (code: NotChecked, reason: string): IdsCheckResult => ({ ...base, status: "not-checked", code, reason });
  if (ifc.length > MAX_PINNED_IFC_BYTES || ids.length > MAX_PINNED_IDS_BYTES) return notChecked("input-limit", "The files exceed this verifier's 16 MiB IFC or 64 KiB IDS limit.");
  if (!SHA256.test(base.pins.ifcSha256) || digest(ifc) !== base.pins.ifcSha256) return notChecked("pin-mismatch", "The IFC bytes do not match the recorded SHA-256.");
  if (!SHA256.test(base.pins.idsSha256) || digest(ids) !== base.pins.idsSha256) return notChecked("pin-mismatch", "The IDS bytes do not match the recorded SHA-256.");

  const decoder = new TextDecoder("utf-8", { fatal: true });
  let rule: Rule;
  try { rule = readRule(readIdsXml(decoder.decode(ids))); }
  catch (error) {
    return error instanceof OutsideProfile ? notChecked("unsupported-ids", error.message) : notChecked("unreadable-ids", "The file is not well-formed UTF-8 XML.");
  }

  const findings: { globalId: string; reason: FindingReason }[] = [];
  const idsSeen = new Set<string>();
  const duplicates = new Set<string>();
  let checked = 0;
  let failed = 0;
  try {
    const text = decoder.decode(ifc);
    if (!/^\s*ISO-10303-21;/.test(text) || !/ENDSEC;\s*END-ISO-10303-21;\s*$/.test(text)) return notChecked("unreadable-ifc", "Expected one complete UTF-8 STEP file.");
    const step = readStep(text, true);
    if (step.schemas.length !== 1 || step.schemas[0] !== IFC_SCHEMA) return notChecked("unsupported-ifc", `This rule is checked only on ${IFC_SCHEMA}.`);
    const doorIds = new Set<string>();
    const propertyOf = rule.facet === "property" ? propertyIndex(step) : undefined;
    for (const entity of step.entities.values()) {
      const guid = entity.args[0];
      if (guid?.kind === "string" && isIfcGuid(guid.value)) {
        if (idsSeen.has(guid.value)) duplicates.add(guid.value);
        idsSeen.add(guid.value);
      }
      if (entity.type !== IFC_ENTITY) continue;
      const name = entity.args[2];
      if (guid?.kind !== "string" || !isIfcGuid(guid.value) || (name?.kind !== "string" && name?.kind !== "null")) {
        return notChecked("unreadable-ifc", "An applicable door's GlobalId or Name could not be read.");
      }
      doorIds.add(guid.value);
      checked += 1;
      const reason = rule.facet === "attribute"
        ? name.kind === "string" && name.value === rule.expected ? undefined : name.kind === "null" ? "missing-name" : "different-name"
        : propertyFinding(propertyOf?.(entity.id, rule), rule);
      if (!reason) continue;
      failed += 1;
      if (findings.length < SAMPLE_LIMIT) findings.push({ globalId: guid.value, reason });
    }
    if ([...doorIds].some((id) => duplicates.has(id))) return notChecked("unreadable-ifc", "A door GlobalId occurs more than once in the file.");
  } catch (error) {
    if (error instanceof NotCheckable) return notChecked("unsupported-ifc", error.message);
    return notChecked("unreadable-ifc", "The IFC contains data this STEP reader cannot verify.");
  }
  return {
    ...base, status: checked > 0 && failed === 0 ? "pass" : "fail",
    rule, ifcSchema: IFC_SCHEMA, checked, passed: checked - failed, failed, findings,
    ...(checked === 0 ? { reason: "no-required-objects" as const } : {}),
  };
}
