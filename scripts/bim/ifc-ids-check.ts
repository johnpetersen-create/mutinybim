import { createHash } from "node:crypto";
import { isIfcGuid, readStep } from "@permitzip/bim-ifc";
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

interface Rule {
  readonly name: string;
  readonly identifier?: string;
  readonly expected: string;
}

/** Deliberately rejects the whole document outside this shape, rather than passing on a partial rule. */
function readRule(root: Element): Rule {
  const unsupported = "This verifier checks one IFC4X3_ADD2 specification with required IFCDOOR applicability and literal Name equality.";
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
  if (!structure(applicability, ["entity"], ["minOccurs", "maxOccurs"]) || applicability.attributes.get("minOccurs") !== "1" || applicability.attributes.get("maxOccurs") !== "unbounded"
    || !structure(requirements, ["attribute"], ["description"])) throw new OutsideProfile(unsupported);
  const [entity] = applicability.children;
  const [attribute] = requirements.children;
  if (!structure(entity, ["name"]) || !structure(entity.children[0], ["simpleValue"]) || literal(entity.children[0]?.children[0]) !== IFC_ENTITY
    || !structure(attribute, ["name", "value"], ["cardinality", "instructions"]) || (attribute.attributes.get("cardinality") ?? "required") !== "required"
    || !structure(attribute.children[0], ["simpleValue"]) || literal(attribute.children[0]?.children[0]) !== "Name"
    || !structure(attribute.children[1], ["simpleValue"])) throw new OutsideProfile(unsupported);
  const expected = literal(attribute.children[1]?.children[0]);
  if (!expected?.trim() || [...expected].length > 255) throw new OutsideProfile(unsupported);
  return { name, ...(identifier !== undefined ? { identifier } : {}), expected };
}

function digest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

type NotChecked = "pin-mismatch" | "input-limit" | "unsupported-ids" | "unreadable-ids" | "unsupported-ifc" | "unreadable-ifc";

interface Receipt {
  readonly profile: "ids-1.0-ifc-door-name/v1";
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
    readonly findings: readonly { readonly globalId: string; readonly reason: "missing-name" | "different-name" }[];
    readonly reason?: "no-required-objects";
  }
);

/** Check the supplied, pinned bytes. Nothing is re-exported, looked up or uploaded. */
export function checkPinnedIfcIds(ifc: Uint8Array, ids: Uint8Array, pins: Receipt["pins"]): IdsCheckResult {
  const base = { profile: "ids-1.0-ifc-door-name/v1", pins: { ifcSha256: pins.ifcSha256.toLowerCase(), idsSha256: pins.idsSha256.toLowerCase() } } as const;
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

  const findings: { globalId: string; reason: "missing-name" | "different-name" }[] = [];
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
      if (name.kind === "string" && name.value === rule.expected) continue;
      failed += 1;
      if (findings.length < SAMPLE_LIMIT) findings.push({ globalId: guid.value, reason: name.kind === "null" ? "missing-name" : "different-name" });
    }
    if ([...doorIds].some((id) => duplicates.has(id))) return notChecked("unreadable-ifc", "A door GlobalId occurs more than once in the file.");
  } catch {
    return notChecked("unreadable-ifc", "The IFC contains data this STEP reader cannot verify.");
  }
  return {
    ...base, status: checked > 0 && failed === 0 ? "pass" : "fail",
    rule, ifcSchema: IFC_SCHEMA, checked, passed: checked - failed, failed, findings,
    ...(checked === 0 ? { reason: "no-required-objects" as const } : {}),
  };
}
