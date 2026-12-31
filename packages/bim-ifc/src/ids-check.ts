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
const XSD_NS = "http://www.w3.org/2001/XMLSchema";
const SCHEMA_HINT = "{http://www.w3.org/2001/XMLSchema-instance}schemaLocation";
const XMLNS = "http://www.w3.org/2000/xmlns/";
const IFC_SCHEMA = "IFC4X3_ADD2";
const VALID_IDS_IFC_VERSIONS = new Set(["IFC2X3", "IFC4", "IFC4X3_ADD2"]);
/** How many failing elements a result names by default. `failed` always counts them all. */
export const IDS_FINDINGS_LIMIT = 20;
/** The largest IFC file and IDS document this reader takes. */
export const MAX_IDS_CHECK_IFC_BYTES = 16 * 1024 * 1024;
export const MAX_IDS_CHECK_IDS_BYTES = 64 * 1024;
/** Floating-point comparison tolerance used for XSD `decimal`, `double`, and `float` restrictions per IDS 1.0. */
export const IDS_FLOAT_TOLERANCE = 1e-6;

const MAX_PATTERN_LENGTH = 512;
const MAX_REGEX_DEPTH = 8;
const MAX_REGEX_QUANTIFIER = 255;
const MAX_UNBOUNDED_QUANTIFIERS = 8;
const MAX_QUANTIFIER_EXPANSION = 1024;

interface Element {
  readonly uri: string;
  readonly name: string;
  readonly ns: Readonly<Record<string, string>>;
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
    if (tag.uri !== IDS_NS && tag.uri !== XSD_NS) {
      throw new OutsideProfile("Only the IDS and XML Schema (XSD) namespaces are checked.");
    }
    const attributes = new Map(Object.values(tag.attributes).filter((attr) => attr.uri !== XMLNS)
      .map((attr) => [attr.uri ? `{${attr.uri}}${attr.local}` : attr.local, attr.value]));
    const node: Element = { uri: tag.uri, name: tag.local, ns: { ...tag.ns }, attributes, children: [], text: "" };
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
  return !!node && node.uri === IDS_NS && !node.text.trim() && node.children.length === children.length
    && node.children.every((item, index) => item.uri === IDS_NS && item.name === children[index])
    && [...node.attributes.keys()].every((key) => attributes.includes(key));
}

function onlyAttributes(node: Element, attributes: readonly string[]): boolean {
  return node.uri === IDS_NS && !node.text.trim() && [...node.attributes.keys()].every((key) => attributes.includes(key));
}

function literal(node: Element | undefined): string | undefined {
  return node?.uri === IDS_NS && node.name === "simpleValue" && !node.attributes.size && node.children.length === 0 ? node.text : undefined;
}

/** Text-valued IFC measure types a property requirement may name. Other data types are refused, not guessed. */
export const IDS_TEXT_DATA_TYPES = ["IFCLABEL", "IFCIDENTIFIER", "IFCTEXT"] as const;
export type IdsTextDataType = (typeof IDS_TEXT_DATA_TYPES)[number];

/** Cardinalities supported on IDS 1.0 requirements. */
export const IDS_CARDINALITIES = ["required", "optional", "prohibited"] as const;
export type IdsCardinality = (typeof IDS_CARDINALITIES)[number];

/** Supported XSD simple base types for `<xs:restriction base="...">`. */
export const IDS_RESTRICTION_BASES = ["string", "integer", "decimal", "double", "float", "boolean"] as const;
export type IdsRestrictionBase = (typeof IDS_RESTRICTION_BASES)[number];
const RESTRICTION_BASE_SET: ReadonlySet<string> = new Set(IDS_RESTRICTION_BASES);
const NUMERIC_RESTRICTION_BASES: ReadonlySet<IdsRestrictionBase> = new Set(["integer", "decimal", "double", "float"]);

/** Parsed XSD `<xs:restriction>` value constraint (immutable, JSON-serializable). */
export interface IdsValueRestriction {
  readonly kind: "restriction";
  readonly base: IdsRestrictionBase;
  readonly enumeration?: readonly string[];
  readonly pattern?: readonly string[];
  readonly minInclusive?: number;
  readonly maxInclusive?: number;
  readonly minExclusive?: number;
  readonly maxExclusive?: number;
  readonly length?: number;
  readonly minLength?: number;
  readonly maxLength?: number;
}

/** An IDS 1.0 value constraint: either an exact literal `<simpleValue>` or an XSD `<xs:restriction>`. */
export type IdsValueConstraint = string | IdsValueRestriction;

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
  | { readonly facet: "entity"; readonly entity: IdsValueConstraint; readonly predefinedType?: IdsValueConstraint }
  | { readonly facet: "attribute"; readonly attribute: IdsValueConstraint; readonly expected: IdsValueConstraint }
  | { readonly facet: "property"; readonly propertySet: IdsValueConstraint; readonly baseName: IdsValueConstraint; readonly dataType: IdsTextDataType; readonly expected: IdsValueConstraint }
  | { readonly facet: "classification"; readonly system?: IdsValueConstraint; readonly value?: IdsValueConstraint }
  | { readonly facet: "material"; readonly value?: IdsValueConstraint }
  | { readonly facet: "partOf"; readonly relation?: IdsPartOfRelation; readonly entity: IdsValueConstraint; readonly predefinedType?: IdsValueConstraint };

/** One requirement facet inside `<requirements>`. */
export type IdsRequirementFacet =
  | { readonly facet: "attribute"; readonly attribute: IdsValueConstraint; readonly expected: IdsValueConstraint; readonly cardinality: IdsCardinality }
  | { readonly facet: "property"; readonly propertySet: IdsValueConstraint; readonly baseName: IdsValueConstraint; readonly dataType: IdsTextDataType; readonly expected: IdsValueConstraint; readonly cardinality: IdsCardinality }
  | { readonly facet: "classification"; readonly system: IdsValueConstraint; readonly value?: IdsValueConstraint; readonly cardinality: IdsCardinality }
  | { readonly facet: "material"; readonly value?: IdsValueConstraint; readonly cardinality: IdsCardinality }
  | { readonly facet: "partOf"; readonly relation?: IdsPartOfRelation; readonly parentEntity: IdsValueConstraint; readonly parentPredefinedType?: IdsValueConstraint; readonly cardinality: IdsCardinality };

export interface IdsRuleHeader {
  readonly name: string;
  readonly identifier?: string;
  readonly entity: IdsValueConstraint;
  readonly predefinedType?: IdsValueConstraint;
  readonly minOccurs: number;
  readonly maxOccurs: number | "unbounded";
  readonly applicability?: readonly IdsApplicabilityFacet[];
}

export interface IdsRuleBase extends IdsRuleHeader {
  readonly expected: IdsValueConstraint;
  readonly cardinality?: IdsCardinality;
}

/** One checked IDS 1.0 specification: single requirement facet, multiple combined requirements, or none (prohibited applicability). */
export type IdsRule =
  | IdsRuleBase & { readonly facet: "attribute"; readonly attribute: IdsValueConstraint }
  | IdsRuleBase & { readonly facet: "property"; readonly propertySet: IdsValueConstraint; readonly baseName: IdsValueConstraint; readonly dataType: IdsTextDataType }
  | IdsRuleHeader & { readonly facet: "classification"; readonly system: IdsValueConstraint; readonly value?: IdsValueConstraint; readonly cardinality: IdsCardinality }
  | IdsRuleHeader & { readonly facet: "material"; readonly value?: IdsValueConstraint; readonly cardinality: IdsCardinality }
  | IdsRuleHeader & { readonly facet: "partOf"; readonly relation?: IdsPartOfRelation; readonly parentEntity: IdsValueConstraint; readonly parentPredefinedType?: IdsValueConstraint; readonly cardinality: IdsCardinality }
  | IdsRuleHeader & { readonly facet: "multiple"; readonly requirements: readonly IdsRequirementFacet[] }
  | IdsRuleHeader & { readonly facet: "none" };

// --- XSD restriction parsing, safe regex compilation, and matching ---

interface CompiledRestriction {
  readonly patterns?: readonly RegExp[];
  readonly stringEnum?: ReadonlySet<string>;
  readonly numericEnum?: readonly number[];
  readonly booleanEnum?: ReadonlySet<boolean>;
}

const compiledRestrictions = new WeakMap<IdsValueRestriction, CompiledRestriction>();

const INTEGER_RE = /^[+-]?\d+$/;
const DECIMAL_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;
const FLOAT_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const NON_NEGATIVE_INT_RE = /^\d+$/;

function parseStrictNumeric(raw: string, base: IdsRestrictionBase, forActual = false): number | undefined {
  if (base === "integer") {
    if (!INTEGER_RE.test(raw)) return undefined;
    const n = Number(raw);
    return Number.isSafeInteger(n) ? n : undefined;
  }
  const re = !forActual && base === "decimal" ? DECIMAL_RE : FLOAT_RE;
  if (!re.test(raw)) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

function parseStrictBoolean(raw: string): boolean | undefined {
  if (raw === "true" || raw === "1") return true;
  if (raw === "false" || raw === "0") return false;
  return undefined;
}

function parseNonNegativeInt(raw: string | undefined): number | undefined {
  if (raw === undefined || !NON_NEGATIVE_INT_RE.test(raw)) return undefined;
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : undefined;
}

interface RegexAnalysis {
  readonly translated: string;
  readonly nullable: boolean;
  readonly hasVariableQuantifier: boolean;
  readonly firstLiteralChar: string | null;
  readonly expansion: number;
}

/**
 * Translate and statically validate an XSD `<xs:pattern>` regular expression into a JS RegExp anchored
 * to the entire string (`^(?:...)$`). Rejects unsupported XSD features (character class subtraction,
 * `\i`/`\I`/`\c`/`\C`, `\p{Is...}` Unicode blocks, JS lookarounds/backreferences/word boundaries/lazy
 * quantifiers) and patterns with catastrophic backtracking risk (nested variable quantifiers, nullable
 * repeated groups, ambiguous repeated alternations, adjacent unbounded quantifiers, huge bounds).
 */
function compileXsdPattern(raw: string): RegExp {
  if (raw.length > MAX_PATTERN_LENGTH) {
    throw new OutsideProfile(`XSD pattern exceeds the ${MAX_PATTERN_LENGTH}-character limit.`);
  }
  let pos = 0;
  let totalUnbounded = 0;

  const parseCharClass = (): string => {
    let out = "[";
    pos += 1; // skip '['
    if (pos < raw.length && raw[pos] === "^") {
      out += "^";
      pos += 1;
    }
    if (pos >= raw.length || raw[pos] === "]") {
      throw new OutsideProfile("Invalid XSD pattern: empty or unclosed character class.");
    }
    let closed = false;
    while (pos < raw.length) {
      const ch = raw.charAt(pos);
      if (ch === "]") {
        out += "]";
        pos += 1;
        closed = true;
        break;
      }
      if (ch === "[") {
        throw new OutsideProfile("Unsupported unescaped '[' inside character class in xs:pattern.");
      }
      if (ch === "-" && raw[pos + 1] === "[") {
        throw new OutsideProfile("XSD character class subtraction in xs:pattern is not supported.");
      }
      if (ch === "\\") {
        if (pos + 1 >= raw.length) throw new OutsideProfile("Invalid XSD pattern: trailing backslash in character class.");
        const esc = raw.charAt(pos + 1);
        if (esc === "i" || esc === "I" || esc === "c" || esc === "C") {
          throw new OutsideProfile(`Unsupported XSD regex escape "\\${esc}" in xs:pattern.`);
        }
        if (esc === "p" || esc === "P") {
          const endBrace = raw.indexOf("}", pos + 2);
          if (raw[pos + 2] !== "{" || endBrace < 0) {
            throw new OutsideProfile("Invalid XSD pattern: malformed Unicode property escape.");
          }
          const prop = raw.slice(pos + 3, endBrace);
          if (prop.startsWith("Is")) {
            throw new OutsideProfile(`Unsupported XSD Unicode block escape "\\${esc}{${prop}}" in xs:pattern.`);
          }
          out += raw.slice(pos, endBrace + 1);
          pos = endBrace + 1;
          continue;
        }
        out += `\\${esc}`;
        pos += 2;
        continue;
      }
      out += ch;
      pos += 1;
    }
    if (!closed) throw new OutsideProfile("Invalid XSD pattern: unclosed character class.");
    return out;
  };

  const parseQuantifier = (): {
    readonly raw: string;
    readonly min: number;
    readonly max: number;
    readonly variable: boolean;
    readonly unbounded: boolean;
  } | undefined => {
    const ch = raw[pos];
    if (ch === "?") {
      pos += 1;
      if (raw[pos] === "?" || raw[pos] === "+" || raw[pos] === "*") {
        throw new OutsideProfile("Unsupported or unsafe quantifier sequence in xs:pattern.");
      }
      return { raw: "?", min: 0, max: 1, variable: true, unbounded: false };
    }
    if (ch === "*") {
      pos += 1;
      if (raw[pos] === "?" || raw[pos] === "+" || raw[pos] === "*") {
        throw new OutsideProfile("Unsupported or unsafe quantifier sequence in xs:pattern.");
      }
      return { raw: "*", min: 0, max: Infinity, variable: true, unbounded: true };
    }
    if (ch === "+") {
      pos += 1;
      if (raw[pos] === "?" || raw[pos] === "+" || raw[pos] === "*") {
        throw new OutsideProfile("Unsupported or unsafe quantifier sequence in xs:pattern.");
      }
      return { raw: "+", min: 1, max: Infinity, variable: true, unbounded: true };
    }
    if (ch === "{") {
      const end = raw.indexOf("}", pos + 1);
      if (end < 0) throw new OutsideProfile("Invalid XSD pattern: unclosed '{' quantifier.");
      const body = raw.slice(pos + 1, end);
      const match = /^(\d+)(?:,(\d*))?$/.exec(body);
      if (!match) throw new OutsideProfile(`Invalid XSD pattern quantifier "{${body}}".`);
      const min = Number(match[1]);
      const hasComma = body.includes(",");
      const max = !hasComma ? min : match[2] === "" ? Infinity : Number(match[2]);
      if (!Number.isSafeInteger(min) || min > MAX_REGEX_QUANTIFIER || (Number.isFinite(max) && max > MAX_REGEX_QUANTIFIER)) {
        throw new OutsideProfile(`XSD pattern quantifier "{${body}}" exceeds the ${MAX_REGEX_QUANTIFIER} bound.`);
      }
      if (max < min) throw new OutsideProfile(`Invalid XSD pattern quantifier "{${body}}": max < min.`);
      pos = end + 1;
      if (raw[pos] === "?" || raw[pos] === "+" || raw[pos] === "*") {
        throw new OutsideProfile("Unsupported or unsafe quantifier sequence in xs:pattern.");
      }
      return { raw: `{${body}}`, min, max, variable: min !== max, unbounded: !Number.isFinite(max) };
    }
    return undefined;
  };

  const parseExpr = (depth: number): RegexAnalysis & { readonly branchCount: number; readonly branches: readonly RegexAnalysis[] } => {
    if (depth > MAX_REGEX_DEPTH) {
      throw new OutsideProfile(`XSD pattern group nesting exceeds depth ${MAX_REGEX_DEPTH}.`);
    }
    const branches: RegexAnalysis[] = [];
    while (true) {
      branches.push(parseBranch(depth));
      if (raw[pos] === "|") {
        pos += 1;
        continue;
      }
      break;
    }
    const translated = branches.map((b) => b.translated).join("|");
    const nullable = branches.some((b) => b.nullable);
    const hasVariableQuantifier = branches.some((b) => b.hasVariableQuantifier);
    const firstLiteralChar = branches.length === 1 ? (branches[0]?.firstLiteralChar ?? null) : null;
    const expansion = Math.max(1, ...branches.map((b) => b.expansion));
    return { translated, nullable, hasVariableQuantifier, firstLiteralChar, expansion, branchCount: branches.length, branches };
  };

  const parseBranch = (depth: number): RegexAnalysis => {
    let translated = "";
    let nullable = true;
    let hasVariableQuantifier = false;
    let firstLiteralChar: string | null = null;
    let sawFirstNonNullable = false;
    let prevUnbounded = false;
    let expansion = 1;

    while (pos < raw.length) {
      const ch = raw.charAt(pos);
      if (ch === ")" || ch === "|") break;
      if (ch === "*" || ch === "+" || ch === "?" || ch === "{" || ch === "}" || ch === "]") {
        throw new OutsideProfile(`Invalid XSD pattern: unexpected "${ch}".`);
      }

      let atomTranslated: string;
      let atomNullable = false;
      let atomHasVarQuant = false;
      let atomFirstLiteral: string | null = null;
      let atomExpansion = 1;
      let groupBranches: readonly RegexAnalysis[] | undefined;

      if (ch === "(") {
        pos += 1;
        let prefix = "(";
        if (raw[pos] === "?") {
          if (raw[pos + 1] === ":") {
            prefix = "(?:";
            pos += 2;
          } else {
            throw new OutsideProfile("Unsupported regex group construct in xs:pattern.");
          }
        }
        const inner = parseExpr(depth + 1);
        if (raw[pos] !== ")") throw new OutsideProfile("Invalid XSD pattern: unclosed group '('.");
        pos += 1;
        atomTranslated = `${prefix}${inner.translated})`;
        atomNullable = inner.nullable;
        atomHasVarQuant = inner.hasVariableQuantifier;
        atomFirstLiteral = inner.firstLiteralChar;
        atomExpansion = inner.expansion;
        groupBranches = inner.branches;
      } else if (ch === "[") {
        atomTranslated = parseCharClass();
      } else if (ch === "\\") {
        if (pos + 1 >= raw.length) throw new OutsideProfile("Invalid XSD pattern: trailing backslash.");
        const esc = raw.charAt(pos + 1);
        if (esc >= "1" && esc <= "9") {
          throw new OutsideProfile("Backreferences are not supported in xs:pattern.");
        }
        if (esc === "b" || esc === "B") {
          throw new OutsideProfile("Word boundary escapes are not supported in xs:pattern.");
        }
        if (esc === "i" || esc === "I" || esc === "c" || esc === "C") {
          throw new OutsideProfile(`Unsupported XSD regex escape "\\${esc}" in xs:pattern.`);
        }
        if (esc === "p" || esc === "P") {
          const endBrace = raw.indexOf("}", pos + 2);
          if (raw[pos + 2] !== "{" || endBrace < 0) {
            throw new OutsideProfile("Invalid XSD pattern: malformed Unicode property escape.");
          }
          const prop = raw.slice(pos + 3, endBrace);
          if (prop.startsWith("Is")) {
            throw new OutsideProfile(`Unsupported XSD Unicode block escape "\\${esc}{${prop}}" in xs:pattern.`);
          }
          atomTranslated = raw.slice(pos, endBrace + 1);
          pos = endBrace + 1;
        } else if (esc === "-") {
          // XSD allows `\-` outside character classes, whereas JS RegExp `/u` rejects `\-` outside `[...]`.
          atomTranslated = "-";
          atomFirstLiteral = "-";
          pos += 2;
        } else if ("dDsSwW".includes(esc)) {
          atomTranslated = `\\${esc}`;
          pos += 2;
        } else if (esc === "n" || esc === "r" || esc === "t") {
          atomTranslated = `\\${esc}`;
          atomFirstLiteral = esc === "n" ? "\n" : esc === "r" ? "\r" : "\t";
          pos += 2;
        } else if ("^$\\.*+?()[]{}|/".includes(esc)) {
          atomTranslated = `\\${esc}`;
          atomFirstLiteral = esc;
          pos += 2;
        } else {
          throw new OutsideProfile(`Unsupported XSD regex escape "\\${esc}" in xs:pattern.`);
        }
      } else if (ch === ".") {
        atomTranslated = ".";
        pos += 1;
      } else if (ch === "^" || ch === "$") {
        // In XSD regex, `^` outside `[...]` and `$` are literal characters, not anchors.
        atomTranslated = `\\${ch}`;
        atomFirstLiteral = ch;
        pos += 1;
      } else {
        atomTranslated = ch;
        atomFirstLiteral = ch;
        pos += 1;
      }

      const quant = parseQuantifier();
      let pieceNullable = atomNullable;
      let pieceUnbounded = false;
      if (quant) {
        if (quant.unbounded) {
          totalUnbounded += 1;
          if (totalUnbounded > MAX_UNBOUNDED_QUANTIFIERS) {
            throw new OutsideProfile("Unsafe XSD pattern: too many unbounded quantifiers.");
          }
          if (prevUnbounded) {
            throw new OutsideProfile("Unsafe XSD pattern: adjacent unbounded quantifiers.");
          }
          pieceUnbounded = true;
        }
        if (quant.min === 0) pieceNullable = true;
        if (quant.variable) hasVariableQuantifier = true;
        if (quant.max > 1) {
          if (atomNullable) {
            throw new OutsideProfile("Unsafe XSD pattern: repeated group or atom can match empty string.");
          }
          if (atomHasVarQuant) {
            throw new OutsideProfile("Unsafe XSD pattern: nested variable quantifiers may cause catastrophic backtracking.");
          }
          if (groupBranches && groupBranches.length > 1) {
            // Only allow repeated alternation when branches have deterministically disjoint leading literal characters.
            const leading = new Set<string>();
            for (const branch of groupBranches) {
              if (branch.nullable || branch.firstLiteralChar === null || leading.has(branch.firstLiteralChar)) {
                throw new OutsideProfile("Unsafe XSD pattern: repeated alternation may cause catastrophic backtracking.");
              }
              leading.add(branch.firstLiteralChar);
            }
          }
        }
        const factor = Number.isFinite(quant.max) ? Math.max(1, quant.max) : 2;
        atomExpansion *= factor;
        if (atomExpansion > MAX_QUANTIFIER_EXPANSION) {
          throw new OutsideProfile("Unsafe XSD pattern: quantifier nesting expansion exceeds safe limit.");
        }
        atomTranslated += quant.raw;
      }

      if (atomHasVarQuant) hasVariableQuantifier = true;
      if (!sawFirstNonNullable) {
        if (nullable && firstLiteralChar === null && !pieceNullable) {
          firstLiteralChar = atomFirstLiteral;
        } else {
          firstLiteralChar = null;
        }
        if (!pieceNullable) sawFirstNonNullable = true;
      }
      if (!pieceNullable) nullable = false;
      prevUnbounded = pieceUnbounded;
      expansion = Math.max(expansion, atomExpansion);
      translated += atomTranslated;
    }

    return { translated, nullable, hasVariableQuantifier, firstLiteralChar, expansion };
  };

  const parsed = parseExpr(0);
  if (pos !== raw.length) {
    throw new OutsideProfile(`Invalid XSD pattern: unexpected "${raw[pos]}".`);
  }
  try {
    return new RegExp(`^(?:${parsed.translated})$`, "u");
  } catch {
    throw new OutsideProfile("Invalid XSD pattern regular expression.");
  }
}

function resolveXsdBase(node: Element): IdsRestrictionBase {
  const rawBase = node.attributes.get("base");
  if (!rawBase?.trim()) {
    throw new OutsideProfile('An XSD <restriction> must specify a supported base attribute (e.g. base="xs:string").');
  }
  const colon = rawBase.indexOf(":");
  const prefix = colon >= 0 ? rawBase.slice(0, colon) : "";
  const local = colon >= 0 ? rawBase.slice(colon + 1) : rawBase;
  const resolvedNs = node.ns[prefix];
  if (resolvedNs !== XSD_NS) {
    throw new OutsideProfile(`Unsupported XSD restriction base "${rawBase}": base type must be in the XML Schema namespace.`);
  }
  if (!RESTRICTION_BASE_SET.has(local)) {
    throw new OutsideProfile(`Unsupported XSD restriction base "${rawBase}". Supported bases are ${IDS_RESTRICTION_BASES.join(", ")}.`);
  }
  return local as IdsRestrictionBase;
}

function readXsdRestriction(node: Element): IdsValueRestriction {
  if (node.uri !== XSD_NS || node.name !== "restriction" || node.text.trim()
    || ![...node.attributes.keys()].every((key) => key === "base")) {
    throw new OutsideProfile("Invalid XSD <restriction> element.");
  }
  const base = resolveXsdBase(node);
  if (node.children.length === 0) {
    throw new OutsideProfile("An XSD <restriction> must contain at least one supported facet.");
  }

  const enumeration: string[] = [];
  const pattern: string[] = [];
  const compiledPatterns: RegExp[] = [];
  let minInclusive: number | undefined;
  let maxInclusive: number | undefined;
  let minExclusive: number | undefined;
  let maxExclusive: number | undefined;
  let length: number | undefined;
  let minLength: number | undefined;
  let maxLength: number | undefined;

  const isNumericBase = NUMERIC_RESTRICTION_BASES.has(base);

  for (const child of node.children) {
    if (child.uri !== XSD_NS) {
      throw new OutsideProfile(`Unsupported non-XSD child element "${child.name}" inside <restriction>.`);
    }
    const rawValue = child.attributes.get("value");
    if (child.children.length > 0 || child.text.trim()
      || ![...child.attributes.keys()].every((key) => key === "value")
      || rawValue === undefined) {
      throw new OutsideProfile(`Invalid XSD facet <${child.name}>: expected only a value attribute.`);
    }

    switch (child.name) {
      case "enumeration": {
        if ([...rawValue].length > 255) {
          throw new OutsideProfile("An XSD enumeration value exceeds the 255-character limit.");
        }
        if (isNumericBase) {
          if (parseStrictNumeric(rawValue, base) === undefined) {
            throw new OutsideProfile(`Invalid numeric enumeration value "${rawValue}" for base="xs:${base}".`);
          }
        } else if (base === "boolean") {
          if (parseStrictBoolean(rawValue) === undefined) {
            throw new OutsideProfile(`Invalid boolean enumeration value "${rawValue}" for base="xs:boolean".`);
          }
        }
        enumeration.push(rawValue);
        break;
      }
      case "pattern": {
        compiledPatterns.push(compileXsdPattern(rawValue));
        pattern.push(rawValue);
        break;
      }
      case "minInclusive":
      case "maxInclusive":
      case "minExclusive":
      case "maxExclusive": {
        if (!isNumericBase) {
          throw new OutsideProfile(`Numeric bound facet "${child.name}" is only supported on numeric XSD base types.`);
        }
        const parsed = parseStrictNumeric(rawValue, base);
        if (parsed === undefined) {
          throw new OutsideProfile(`Invalid numeric value "${rawValue}" in XSD facet "${child.name}".`);
        }
        if (child.name === "minInclusive") {
          if (minInclusive !== undefined) throw new OutsideProfile('Duplicate XSD facet "minInclusive".');
          minInclusive = parsed;
        } else if (child.name === "maxInclusive") {
          if (maxInclusive !== undefined) throw new OutsideProfile('Duplicate XSD facet "maxInclusive".');
          maxInclusive = parsed;
        } else if (child.name === "minExclusive") {
          if (minExclusive !== undefined) throw new OutsideProfile('Duplicate XSD facet "minExclusive".');
          minExclusive = parsed;
        } else {
          if (maxExclusive !== undefined) throw new OutsideProfile('Duplicate XSD facet "maxExclusive".');
          maxExclusive = parsed;
        }
        break;
      }
      case "length":
      case "minLength":
      case "maxLength": {
        if (base !== "string") {
          throw new OutsideProfile(`String length facet "${child.name}" is only supported on base="xs:string".`);
        }
        const parsed = parseNonNegativeInt(rawValue);
        if (parsed === undefined) {
          throw new OutsideProfile(`Invalid non-negative integer "${rawValue}" in XSD facet "${child.name}".`);
        }
        if (child.name === "length") {
          if (length !== undefined) throw new OutsideProfile('Duplicate XSD facet "length".');
          length = parsed;
        } else if (child.name === "minLength") {
          if (minLength !== undefined) throw new OutsideProfile('Duplicate XSD facet "minLength".');
          minLength = parsed;
        } else {
          if (maxLength !== undefined) throw new OutsideProfile('Duplicate XSD facet "maxLength".');
          maxLength = parsed;
        }
        break;
      }
      default:
        throw new OutsideProfile(
          `Unsupported XSD restriction facet "${child.name}". Supported facets are enumeration, pattern, minInclusive, maxInclusive, minExclusive, maxExclusive, length, minLength, and maxLength.`,
        );
    }
  }

  const restriction: IdsValueRestriction = {
    kind: "restriction",
    base,
    ...(enumeration.length > 0 ? { enumeration } : {}),
    ...(pattern.length > 0 ? { pattern } : {}),
    ...(minInclusive !== undefined ? { minInclusive } : {}),
    ...(maxInclusive !== undefined ? { maxInclusive } : {}),
    ...(minExclusive !== undefined ? { minExclusive } : {}),
    ...(maxExclusive !== undefined ? { maxExclusive } : {}),
    ...(length !== undefined ? { length } : {}),
    ...(minLength !== undefined ? { minLength } : {}),
    ...(maxLength !== undefined ? { maxLength } : {}),
  };

  const numericEnum: number[] = [];
  const booleanEnum = new Set<boolean>();
  if (enumeration.length > 0 && isNumericBase) {
    for (const v of enumeration) {
      const n = parseStrictNumeric(v, base);
      if (n !== undefined) numericEnum.push(n);
    }
  } else if (enumeration.length > 0 && base === "boolean") {
    for (const v of enumeration) {
      const b = parseStrictBoolean(v);
      if (b !== undefined) booleanEnum.add(b);
    }
  }

  const compiled: CompiledRestriction = {
    ...(compiledPatterns.length > 0 ? { patterns: compiledPatterns } : {}),
    ...(enumeration.length > 0 && base === "string" ? { stringEnum: new Set(enumeration) } : {}),
    ...(numericEnum.length > 0 ? { numericEnum } : {}),
    ...(booleanEnum.size > 0 ? { booleanEnum } : {}),
  };
  compiledRestrictions.set(restriction, compiled);
  return restriction;
}

function getCompiledRestriction(restriction: IdsValueRestriction): CompiledRestriction {
  const existing = compiledRestrictions.get(restriction);
  if (existing) return existing;
  const isNumericBase = NUMERIC_RESTRICTION_BASES.has(restriction.base);
  const numericEnum: number[] = [];
  const booleanEnum = new Set<boolean>();
  if (restriction.enumeration && isNumericBase) {
    for (const v of restriction.enumeration) {
      const n = parseStrictNumeric(v, restriction.base);
      if (n !== undefined) numericEnum.push(n);
    }
  } else if (restriction.enumeration && restriction.base === "boolean") {
    for (const v of restriction.enumeration) {
      const b = parseStrictBoolean(v);
      if (b !== undefined) booleanEnum.add(b);
    }
  }
  const compiled: CompiledRestriction = {
    ...(restriction.pattern ? { patterns: restriction.pattern.map(compileXsdPattern) } : {}),
    ...(restriction.enumeration && restriction.base === "string" ? { stringEnum: new Set(restriction.enumeration) } : {}),
    ...(numericEnum.length > 0 ? { numericEnum } : {}),
    ...(booleanEnum.size > 0 ? { booleanEnum } : {}),
  };
  compiledRestrictions.set(restriction, compiled);
  return compiled;
}

function matchesConstraint(constraint: IdsValueConstraint, actual: string): boolean {
  if (typeof constraint === "string") return actual === constraint;
  const compiled = getCompiledRestriction(constraint);
  const base = constraint.base;

  // String length facets (Unicode code-point length per XSD).
  if (constraint.length !== undefined || constraint.minLength !== undefined || constraint.maxLength !== undefined) {
    const len = [...actual].length;
    if (constraint.length !== undefined && len !== constraint.length) return false;
    if (constraint.minLength !== undefined && len < constraint.minLength) return false;
    if (constraint.maxLength !== undefined && len > constraint.maxLength) return false;
  }

  // Pattern facets: multiple <xs:pattern> inside one restriction are OR'd per W3C XSD §4.3.4.3.
  if (compiled.patterns && !compiled.patterns.some((re) => re.test(actual))) {
    return false;
  }

  // Enumeration and numeric bounds by base type.
  if (base === "string") {
    if (compiled.stringEnum && !compiled.stringEnum.has(actual)) return false;
    return true;
  }

  if (base === "boolean") {
    const parsed = parseStrictBoolean(actual);
    if (parsed === undefined) return false;
    if (compiled.booleanEnum && !compiled.booleanEnum.has(parsed)) return false;
    return true;
  }

  // Numeric base types: integer, decimal, double, float.
  const parsed = parseStrictNumeric(actual, base, true);
  if (parsed === undefined) return false;
  const tol = base === "integer" ? 0 : IDS_FLOAT_TOLERANCE;
  if (compiled.numericEnum && !compiled.numericEnum.some((v) => Math.abs(parsed - v) <= tol)) {
    return false;
  }
  if (constraint.minInclusive !== undefined && !(parsed >= constraint.minInclusive - tol)) return false;
  if (constraint.maxInclusive !== undefined && !(parsed <= constraint.maxInclusive + tol)) return false;
  if (constraint.minExclusive !== undefined && !(parsed > constraint.minExclusive + tol)) return false;
  if (constraint.maxExclusive !== undefined && !(parsed < constraint.maxExclusive - tol)) return false;
  return true;
}

function boundedText(value: string | undefined): value is string {
  return !!value?.trim() && [...value].length <= 255;
}

/** Read `<simpleValue>` or `<xs:restriction>` from an IDS value container node. */
function readValueConstraint(node: Element | undefined, unsupported: string): IdsValueConstraint {
  if (!node || node.uri !== IDS_NS || node.text.trim() || node.attributes.size > 0 || node.children.length !== 1) {
    throw new OutsideProfile(unsupported);
  }
  const child = node.children[0];
  if (!child) throw new OutsideProfile(unsupported);
  if (child.uri === IDS_NS && child.name === "simpleValue") {
    const value = literal(child);
    if (!boundedText(value)) throw new OutsideProfile(unsupported);
    return value;
  }
  if (child.uri === XSD_NS && child.name === "restriction") {
    return readXsdRestriction(child);
  }
  throw new OutsideProfile(unsupported);
}

/** Standard IFC attributes other than `Name` that must not be silently matched by an `<attribute><name>` restriction. */
const OTHER_IFC_ATTRIBUTES = [
  "GlobalId", "OwnerHistory", "Description", "ObjectType", "Tag", "LongName",
  "PredefinedType", "OverallHeight", "OverallWidth", "Elevation", "ElementType",
] as const;

function readAttributeNameConstraint(node: Element | undefined, unsupported: string): IdsValueConstraint {
  const constraint = readValueConstraint(node, unsupported);
  if (typeof constraint === "string") {
    if (constraint !== "Name") throw new OutsideProfile(unsupported);
    return constraint;
  }
  if (constraint.base !== "string") {
    throw new OutsideProfile("An attribute <name> restriction must have base=\"xs:string\".");
  }
  if (!matchesConstraint(constraint, "Name") || OTHER_IFC_ATTRIBUTES.some((attr) => matchesConstraint(constraint, attr))) {
    throw new OutsideProfile("Only the Name attribute is checked by this verifier.");
  }
  return constraint;
}

function readRootedEntityConstraint(node: Element | undefined, unsupported: string): IdsValueConstraint {
  const constraint = readValueConstraint(node, unsupported);
  if (typeof constraint === "string") {
    if (constraint !== constraint.toUpperCase() || !isRootedEntity(constraint)) {
      throw new OutsideProfile(unsupported);
    }
    return constraint;
  }
  if (constraint.base !== "string") {
    throw new OutsideProfile('An entity <name> restriction must have base="xs:string".');
  }
  if (constraint.enumeration) {
    for (const entry of constraint.enumeration) {
      if (!boundedText(entry) || entry !== entry.toUpperCase() || !isRootedEntity(entry)) {
        throw new OutsideProfile(`Entity enumeration value "${entry}" is not an uppercase IFC4X3_ADD2 rooted entity.`);
      }
    }
  }
  return constraint;
}

function readEntityFacet(node: Element, unsupported: string): { readonly entity: IdsValueConstraint; readonly predefinedType?: IdsValueConstraint } {
  if (node.uri !== IDS_NS || node.name !== "entity" || !onlyAttributes(node, [])) throw new OutsideProfile(unsupported);
  const childNames = node.children.map((c) => c.name);
  if (childNames.length < 1 || childNames.length > 2 || childNames[0] !== "name" || (childNames.length === 2 && childNames[1] !== "predefinedType")) {
    throw new OutsideProfile(unsupported);
  }
  const entity = readRootedEntityConstraint(node.children[0], unsupported);
  const predefinedType = node.children[1] ? readValueConstraint(node.children[1], unsupported) : undefined;
  return { entity, ...(predefinedType !== undefined ? { predefinedType } : {}) };
}

function readCardinality(node: Element, unsupported: string): IdsCardinality {
  const raw = node.attributes.get("cardinality") ?? "required";
  if (raw === "required" || raw === "optional" || raw === "prohibited") return raw;
  throw new OutsideProfile(unsupported);
}

function readClassificationChildren(
  node: Element,
  requireSystem: boolean,
  unsupported: string,
): { readonly system?: IdsValueConstraint; readonly value?: IdsValueConstraint } {
  let system: IdsValueConstraint | undefined;
  let value: IdsValueConstraint | undefined;
  for (const child of node.children) {
    if (child.uri !== IDS_NS) throw new OutsideProfile(unsupported);
    if (child.name === "system") {
      if (system !== undefined) throw new OutsideProfile(unsupported);
      system = readValueConstraint(child, unsupported);
    } else if (child.name === "value") {
      if (value !== undefined) throw new OutsideProfile(unsupported);
      value = readValueConstraint(child, unsupported);
    } else {
      throw new OutsideProfile(unsupported);
    }
  }
  if (requireSystem && system === undefined) throw new OutsideProfile("A classification requirement must name a classification system.");
  return { ...(system !== undefined ? { system } : {}), ...(value !== undefined ? { value } : {}) };
}

function readMaterialValue(node: Element, unsupported: string): IdsValueConstraint | undefined {
  if (node.children.length === 0) return undefined;
  if (node.children.length !== 1 || node.children[0]?.uri !== IDS_NS || node.children[0]?.name !== "value") {
    throw new OutsideProfile(unsupported);
  }
  return readValueConstraint(node.children[0], unsupported);
}

function readPartOfRelation(node: Element): IdsPartOfRelation | undefined {
  const raw = node.attributes.get("relation");
  if (raw === undefined) return undefined;
  if (!PART_OF_RELATION_SET.has(raw)) {
    throw new OutsideProfile(`A partOf facet must name one of these IFC relationships: ${IDS_PART_OF_RELATIONS.join(", ")}.`);
  }
  return raw as IdsPartOfRelation;
}

function readPropertyFacetData(node: Element, allowedAttributes: readonly string[], unsupported: string) {
  if (!structure(node, ["propertySet", "baseName", "value"], allowedAttributes)) throw new OutsideProfile(unsupported);
  const dataType = node.attributes.get("dataType");
  if (!IDS_TEXT_DATA_TYPES.some((type) => type === dataType)) {
    throw new OutsideProfile(`A property requirement must name one of these data types: ${IDS_TEXT_DATA_TYPES.join(", ")}.`);
  }
  const propertySet = readValueConstraint(node.children[0], unsupported);
  const baseName = readValueConstraint(node.children[1], unsupported);
  const expected = readValueConstraint(node.children[2], unsupported);
  return { propertySet, baseName, dataType: dataType as IdsTextDataType, expected };
}

function readRequirementFacet(node: Element, unsupported: string): IdsRequirementFacet {
  if (node.uri !== IDS_NS) throw new OutsideProfile(unsupported);
  if (node.name === "attribute") {
    if (!structure(node, ["name", "value"], ["cardinality", "instructions"])) throw new OutsideProfile(unsupported);
    const cardinality = readCardinality(node, unsupported);
    const attribute = readAttributeNameConstraint(node.children[0], unsupported);
    const expected = readValueConstraint(node.children[1], unsupported);
    return { facet: "attribute", attribute, expected, cardinality };
  }
  if (node.name === "property") {
    // A property facet without dataType or with a URI is outside this profile.
    const cardinality = readCardinality(node, unsupported);
    const { propertySet, baseName, dataType, expected } = readPropertyFacetData(node, ["dataType", "cardinality", "instructions"], unsupported);
    return { facet: "property", propertySet, baseName, dataType, expected, cardinality };
  }
  if (node.name === "classification") {
    if (!onlyAttributes(node, ["cardinality", "instructions"])) throw new OutsideProfile(unsupported);
    const cardinality = readCardinality(node, unsupported);
    const { system, value } = readClassificationChildren(node, true, unsupported);
    if (system === undefined) throw new OutsideProfile("A classification requirement must name a classification system.");
    return { facet: "classification", system, ...(value !== undefined ? { value } : {}), cardinality };
  }
  if (node.name === "material") {
    if (!onlyAttributes(node, ["cardinality", "instructions"])) throw new OutsideProfile(unsupported);
    const cardinality = readCardinality(node, unsupported);
    const value = readMaterialValue(node, unsupported);
    return { facet: "material", ...(value !== undefined ? { value } : {}), cardinality };
  }
  if (node.name === "partOf") {
    if (!structure(node, ["entity"], ["relation", "cardinality", "instructions"])) throw new OutsideProfile(unsupported);
    const relation = readPartOfRelation(node);
    const cardinality = readCardinality(node, unsupported);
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

function readOccurs(node: Element): { readonly minOccurs: number; readonly maxOccurs: number | "unbounded" } {
  const rawMin = node.attributes.get("minOccurs");
  const rawMax = node.attributes.get("maxOccurs");
  const minOccurs = rawMin === undefined ? 0 : parseNonNegativeInt(rawMin);
  if (minOccurs === undefined) {
    throw new OutsideProfile(`Invalid minOccurs "${rawMin}": expected a non-negative integer.`);
  }
  let maxOccurs: number | "unbounded";
  if (rawMax === undefined || rawMax === "unbounded") {
    maxOccurs = "unbounded";
  } else {
    const parsedMax = parseNonNegativeInt(rawMax);
    if (parsedMax === undefined) {
      throw new OutsideProfile(`Invalid maxOccurs "${rawMax}": expected a non-negative integer or "unbounded".`);
    }
    maxOccurs = parsedMax;
  }
  if (maxOccurs !== "unbounded" && minOccurs > maxOccurs) {
    throw new OutsideProfile(`Invalid applicability cardinality: minOccurs (${minOccurs}) exceeds maxOccurs (${maxOccurs}).`);
  }
  return { minOccurs, maxOccurs };
}

/** Deliberately rejects the whole document outside this shape, rather than passing on a partial rule. */
function readRule(root: Element): IdsRule {
  const unsupported = "This verifier checks one IFC4X3_ADD2 specification with rooted-entity applicability and Name, text property, classification, material, or partOf facets (literal values or supported XSD restrictions).";
  if (root.uri !== IDS_NS || root.name !== "ids" || !structure(root, ["info", "specifications"], [SCHEMA_HINT])) throw new OutsideProfile(unsupported);
  const schemaHint = root.attributes.get(SCHEMA_HINT)?.trim();
  if (schemaHint !== undefined && !/^http:\/\/standards\.buildingsmart\.org\/IDS\s+https?:\/\/standards\.buildingsmart\.org\/IDS\/1\.0\/ids\.xsd$/.test(schemaHint)) {
    throw new OutsideProfile("The document does not name the IDS 1.0 schema.");
  }
  const [info, specs] = root.children;
  const infoNames = ["title", "copyright", "version", "description", "author", "date", "purpose", "milestone"];
  if (!info || info.uri !== IDS_NS || info.text.trim() || info.attributes.size || info.children[0]?.name !== "title" || info.children.some((item, i) =>
    item.uri !== IDS_NS || item.attributes.size || item.children.length > 0 || !infoNames.includes(item.name)
    || (i > 0 && infoNames.indexOf(item.name) <= infoNames.indexOf(info.children[i - 1]?.name ?? "")))) throw new OutsideProfile(unsupported);
  if (!structure(specs, ["specification"])) throw new OutsideProfile(unsupported);
  const [spec] = specs.children;
  if (!spec || spec.uri !== IDS_NS || !onlyAttributes(spec, ["name", "ifcVersion", "identifier", "description", "instructions"])) {
    throw new OutsideProfile(unsupported);
  }
  const [applicability, requirements] = spec.children;
  const hasRequirements = spec.children.length === 2
    && applicability?.uri === IDS_NS && applicability.name === "applicability"
    && requirements?.uri === IDS_NS && requirements.name === "requirements";
  const applicabilityOnly = spec.children.length === 1
    && applicability?.uri === IDS_NS && applicability.name === "applicability";
  if ((!hasRequirements && !applicabilityOnly) || !applicability) {
    throw new OutsideProfile(unsupported);
  }
  const versions = (spec.attributes.get("ifcVersion") ?? "").trim().split(/\s+/).filter(Boolean);
  if (versions.length === 0 || !versions.every((v) => VALID_IDS_IFC_VERSIONS.has(v)) || !versions.includes(IFC_SCHEMA)) {
    throw new OutsideProfile(unsupported);
  }
  const name = spec.attributes.get("name");
  const identifier = spec.attributes.get("identifier");
  if (!name?.trim() || name.length > 200 || (identifier !== undefined && identifier.length > 200)) throw new OutsideProfile(unsupported);
  if (!onlyAttributes(applicability, ["minOccurs", "maxOccurs"]) || applicability.children.length === 0) {
    throw new OutsideProfile(unsupported);
  }
  const { minOccurs, maxOccurs } = readOccurs(applicability);

  let entityFacet: { readonly entity: IdsValueConstraint; readonly predefinedType?: IdsValueConstraint } | undefined;
  const extraApplicability: IdsApplicabilityFacet[] = [];
  for (const child of applicability.children) {
    if (child.uri !== IDS_NS) throw new OutsideProfile(unsupported);
    if (child.name === "entity") {
      if (entityFacet) throw new OutsideProfile(unsupported);
      entityFacet = readEntityFacet(child, unsupported);
    } else if (child.name === "attribute") {
      if (!structure(child, ["name", "value"], [])) throw new OutsideProfile(unsupported);
      const attribute = readAttributeNameConstraint(child.children[0], unsupported);
      const expected = readValueConstraint(child.children[1], unsupported);
      extraApplicability.push({ facet: "attribute", attribute, expected });
    } else if (child.name === "property") {
      const prop = readPropertyFacetData(child, ["dataType"], unsupported);
      extraApplicability.push({ facet: "property", ...prop });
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

  if (requirements && !onlyAttributes(requirements, ["description"])) {
    throw new OutsideProfile(unsupported);
  }
  const reqChildren = requirements?.children ?? [];
  if (reqChildren.length === 0 && maxOccurs !== 0) {
    throw new OutsideProfile(unsupported);
  }
  const reqFacets = reqChildren.map((child) => readRequirementFacet(child, unsupported));
  const head: IdsRuleHeader = {
    name,
    ...(identifier !== undefined ? { identifier } : {}),
    entity: entityFacet.entity,
    ...(entityFacet.predefinedType !== undefined ? { predefinedType: entityFacet.predefinedType } : {}),
    minOccurs,
    maxOccurs,
    ...(extraApplicability.length > 0 ? { applicability: extraApplicability } : {}),
  };
  if (reqFacets.length === 0) {
    return { ...head, facet: "none" };
  }
  const only = reqFacets.length === 1 ? reqFacets[0] : undefined;
  if (only) {
    if (only.facet === "attribute") {
      return { ...head, facet: "attribute", attribute: only.attribute, expected: only.expected, cardinality: only.cardinality };
    }
    if (only.facet === "property") {
      return {
        ...head,
        facet: "property",
        propertySet: only.propertySet,
        baseName: only.baseName,
        dataType: only.dataType,
        expected: only.expected,
        cardinality: only.cardinality,
      };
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
 * with a matching name, a non-single value) is not checked.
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
  const matchingSets = (setIds: readonly number[], setConstraint: IdsValueConstraint): { readonly setName: string; readonly set: ReadEntity }[] => {
    const seen = new Set<string>();
    const out: { readonly setName: string; readonly set: ReadEntity }[] = [];
    for (const id of setIds) {
      const set = resolve(id);
      if (set.args[2]?.kind !== "string") throw new NotCheckable("An element's property set name cannot be read.");
      const setName = set.args[2].value;
      if (!matchesConstraint(setConstraint, setName)) continue;
      if (set.type === "IFCELEMENTQUANTITY") throw new NotCheckable("A quantity set matches the required property set name. Quantities aren't checked.");
      if (set.type !== "IFCPROPERTYSET") throw new NotCheckable("The matching set is not an IFC property set.");
      if (seen.has(setName)) throw new NotCheckable("An element has two property sets with the same matching name in one place.");
      seen.add(setName);
      out.push({ setName, set });
    }
    return out;
  };
  const matchingPropsInSet = (set: ReadEntity, baseNameConstraint: IdsValueConstraint): { readonly propName: string; readonly prop: ReadEntity }[] => {
    const seen = new Set<string>();
    const out: { readonly propName: string; readonly prop: ReadEntity }[] = [];
    for (const id of refs(set.args[4])) {
      const item = resolve(id);
      if (item.args[0]?.kind !== "string") throw new NotCheckable("An element's property name cannot be read.");
      const propName = item.args[0].value;
      if (!matchesConstraint(baseNameConstraint, propName)) continue;
      if (seen.has(propName)) throw new NotCheckable("A property set holds a matching property twice.");
      if (item.type !== "IFCPROPERTYSINGLEVALUE") throw new NotCheckable("The required property isn't a single value. Only single values are checked.");
      seen.add(propName);
      out.push({ propName, prop: item });
    }
    return out;
  };
  return (objectId: number, ownerType: string, propertySet: IdsValueConstraint, baseName: IdsValueConstraint): readonly ReadEntity[] => {
    const type = typeOf(objectId, ownerType);
    const typeSets = !type || type.args[5]?.kind === "null" ? [] : refs(type.args[5]);
    if (typeof propertySet === "string" && typeof baseName === "string") {
      const prop = propertyIn(named(occurrenceSetIds(objectId), propertySet), baseName)
        ?? propertyIn(named(typeSets, propertySet), baseName);
      return prop ? [prop] : [];
    }
    const merged = new Map<string, ReadEntity>();
    for (const { setName, set } of matchingSets(occurrenceSetIds(objectId), propertySet)) {
      for (const { propName, prop } of matchingPropsInSet(set, baseName)) {
        merged.set(`${setName}\0${propName}`, prop);
      }
    }
    for (const { setName, set } of matchingSets(typeSets, propertySet)) {
      for (const { propName, prop } of matchingPropsInSet(set, baseName)) {
        const key = `${setName}\0${propName}`;
        if (!merged.has(key)) merged.set(key, prop);
      }
    }
    return [...merged.values()];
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
  return (
    objectId: number,
    relation: IdsPartOfRelation | undefined,
    targetEntity: IdsValueConstraint,
    targetPredefinedType: IdsValueConstraint | undefined,
  ): { readonly hasParent: boolean; readonly matched: boolean } => {
    const transitive = relation === undefined || TRANSITIVE_PART_OF_RELATIONS.has(relation);
    const visited = new Set<number>([objectId]);
    const queue: number[] = [];
    for (const parentId of parentsOf(objectId, relation)) {
      if (!visited.has(parentId)) {
        visited.add(parentId);
        queue.push(parentId);
      }
    }
    const hasParent = queue.length > 0;
    let cursor = 0;
    while (cursor < queue.length) {
      const parentId = queue[cursor++];
      if (parentId === undefined) break;
      const parent = step.entities.get(parentId);
      if (!parent) throw new NotCheckable("A parent relationship refers to a missing record.");
      const matchesPredefined = targetPredefinedType === undefined
        || (() => {
          const actual = effectivePredefinedType(parent);
          return actual !== undefined && matchesConstraint(targetPredefinedType, actual);
        })();
      if (matchesConstraint(targetEntity, parent.type) && matchesPredefined) {
        return { hasParent, matched: true };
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
    return { hasParent, matched: false };
  };
}

/** Why one applicable element failed. */
export type IdsFindingReason =
  | "missing-name"
  | "different-name"
  | "prohibited-name"
  | "missing-property"
  | "different-data-type"
  | "different-value"
  | "prohibited-property"
  | "missing-classification"
  | "different-classification-system"
  | "different-classification-value"
  | "prohibited-classification"
  | "missing-material"
  | "different-material"
  | "prohibited-material"
  | "not-part-of"
  | "prohibited-part-of"
  | "prohibited-object";

/** Why a specification failed on applicable-object count cardinality (`minOccurs` / `maxOccurs`). */
export type IdsSpecFailReason =
  | "no-required-objects"
  | "too-few-objects"
  | "too-many-objects"
  | "prohibited-objects";

function attributeFinding(
  name: Extract<StepToken, { readonly kind: "string" | "null" }>,
  expected: IdsValueConstraint,
  cardinality: IdsCardinality,
): IdsFindingReason | undefined {
  if (name.kind === "null") {
    return cardinality === "required" ? "missing-name" : undefined;
  }
  const matched = matchesConstraint(expected, name.value);
  if (cardinality === "prohibited") return matched ? "prohibited-name" : undefined;
  return matched ? undefined : "different-name";
}

function singlePropertyStatus(
  property: ReadEntity,
  dataType: IdsTextDataType,
  expected: IdsValueConstraint,
): "missing" | "different-data-type" | "different-value" | "match" {
  const value = property.args[2];
  if (!value || value.kind === "null") return "missing";
  if (value.kind !== "typed" || value.type !== dataType) return "different-data-type";
  if (value.value.kind !== "string") throw new NotCheckable("A text property's value could not be read.");
  return matchesConstraint(expected, value.value.value) ? "match" : "different-value";
}

function propertyFinding(
  properties: readonly ReadEntity[],
  dataType: IdsTextDataType,
  expected: IdsValueConstraint,
  cardinality: IdsCardinality,
): IdsFindingReason | undefined {
  if (cardinality === "prohibited") {
    for (const prop of properties) {
      if (singlePropertyStatus(prop, dataType, expected) === "match") return "prohibited-property";
    }
    return undefined;
  }
  if (properties.length === 0) {
    return cardinality === "required" ? "missing-property" : undefined;
  }
  let sawNonNull = false;
  for (const prop of properties) {
    const status = singlePropertyStatus(prop, dataType, expected);
    if (status === "missing") {
      if (cardinality === "required") return "missing-property";
      continue;
    }
    sawNonNull = true;
    if (status === "different-data-type") return "different-data-type";
    if (status === "different-value") return "different-value";
  }
  if (!sawNonNull && cardinality === "required") return "missing-property";
  return undefined;
}

function matchesClassification(
  entries: readonly ResolvedClassification[],
  system: IdsValueConstraint | undefined,
  value: IdsValueConstraint | undefined,
): boolean {
  if (entries.length === 0) return false;
  return entries.some((entry) =>
    (system === undefined || (entry.system !== undefined && matchesConstraint(system, entry.system)))
    && (value === undefined || entry.codes.some((code) => matchesConstraint(value, code))));
}

function classificationFinding(
  entries: readonly ResolvedClassification[],
  system: IdsValueConstraint,
  value: IdsValueConstraint | undefined,
  cardinality: IdsCardinality,
): IdsFindingReason | undefined {
  const matched = matchesClassification(entries, system, value);
  if (cardinality === "prohibited") return matched ? "prohibited-classification" : undefined;
  if (cardinality === "optional" && entries.length === 0) return undefined;
  if (matched) return undefined;
  if (entries.length === 0) return "missing-classification";
  if (!entries.some((entry) => entry.system !== undefined && matchesConstraint(system, entry.system))) {
    return "different-classification-system";
  }
  return "different-classification-value";
}

function matchesMaterial(material: ResolvedMaterial, value: IdsValueConstraint | undefined): boolean {
  if (!material.hasMaterial) return false;
  if (value === undefined) return true;
  for (const candidate of material.values) {
    if (matchesConstraint(value, candidate)) return true;
  }
  return false;
}

function materialFinding(
  material: ResolvedMaterial,
  value: IdsValueConstraint | undefined,
  cardinality: IdsCardinality,
): IdsFindingReason | undefined {
  const matched = matchesMaterial(material, value);
  if (cardinality === "prohibited") return matched ? "prohibited-material" : undefined;
  if (cardinality === "optional" && !material.hasMaterial) return undefined;
  if (matched) return undefined;
  return material.hasMaterial ? "different-material" : "missing-material";
}

function partOfFinding(
  result: { readonly hasParent: boolean; readonly matched: boolean },
  cardinality: IdsCardinality,
): IdsFindingReason | undefined {
  if (cardinality === "prohibited") return result.matched ? "prohibited-part-of" : undefined;
  if (cardinality === "optional" && !result.hasParent) return undefined;
  return result.matched ? undefined : "not-part-of";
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
    /** Set when applicable-object count violates `minOccurs` or `maxOccurs`. */
    readonly reason?: IdsSpecFailReason;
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
  readonly rooted: readonly ReadEntity[];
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
  const rooted: ReadEntity[] = [];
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
    rooted.push(entity);
    const bucket = byType.get(entity.type);
    if (bucket) bucket.push(entity);
    else byType.set(entity.type, [entity]);

    const guid = entity.args[0];
    // A material or person can have a GUID-shaped name without being an IfcRoot.
    if (guid?.kind !== "string" || !isIfcGuid(guid.value)) continue;
    if (idsSeen.has(guid.value)) duplicateGuids.add(guid.value);
    idsSeen.add(guid.value);
  }
  const index: StepIndex = { byType, rooted, duplicateGuids, typeLinks, propLinks, classLinks, matLinks, partOfLinks };
  stepIndexes.set(step, index);
  return index;
}

function ruleRequirements(rule: IdsRule): readonly IdsRequirementFacet[] {
  if (rule.facet === "none") return [];
  if (rule.facet === "multiple") return rule.requirements;
  if (rule.facet === "attribute") {
    return [{ facet: "attribute", attribute: rule.attribute, expected: rule.expected, cardinality: rule.cardinality ?? "required" }];
  }
  if (rule.facet === "property") {
    return [{
      facet: "property",
      propertySet: rule.propertySet,
      baseName: rule.baseName,
      dataType: rule.dataType,
      expected: rule.expected,
      cardinality: rule.cardinality ?? "required",
    }];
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

    const candidates = typeof rule.entity === "string"
      ? (index.byType.get(rule.entity) ?? [])
      : index.rooted.filter((entity) => matchesConstraint(rule.entity, entity.type));
    let hasDuplicateGuid = false;
    for (const entity of candidates) {
      if (rule.predefinedType !== undefined) {
        const actualPt = effectivePredefinedType(entity);
        if (actualPt === undefined || !matchesConstraint(rule.predefinedType, actualPt)) continue;
      }
      let applicable = true;
      for (const filter of extraApp) {
        if (filter.facet === "attribute") {
          const attrName = entity.args[2];
          if (attrName?.kind !== "string" && attrName?.kind !== "null") {
            return notChecked("unreadable-ifc", "An entity's Name could not be read.");
          }
          if (attrName.kind !== "string" || !matchesConstraint(filter.expected, attrName.value)) {
            applicable = false;
            break;
          }
        } else if (filter.facet === "property") {
          const props = getProperty()(entity.id, entity.type, filter.propertySet, filter.baseName);
          if (propertyFinding(props, filter.dataType, filter.expected, "required") !== undefined) {
            applicable = false;
            break;
          }
        } else if (filter.facet === "classification") {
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
          if (!getPartOf()(entity.id, filter.relation, filter.entity, filter.predefinedType).matched) {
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
      if (rule.maxOccurs === 0) {
        reason = "prohibited-object";
      } else {
        for (const req of requirements) {
          if (req.facet === "attribute") {
            reason = attributeFinding(name, req.expected, req.cardinality);
          } else if (req.facet === "property") {
            reason = propertyFinding(getProperty()(entity.id, entity.type, req.propertySet, req.baseName), req.dataType, req.expected, req.cardinality);
          } else if (req.facet === "classification") {
            reason = classificationFinding(getClassifications()(entity.id, entity.type), req.system, req.value, req.cardinality);
          } else if (req.facet === "material") {
            reason = materialFinding(getMaterials()(entity.id, entity.type), req.value, req.cardinality);
          } else {
            reason = partOfFinding(getPartOf()(entity.id, req.relation, req.parentEntity, req.parentPredefinedType), req.cardinality);
          }
          if (reason) break;
        }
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

  let specFailReason: IdsSpecFailReason | undefined;
  if (checked < rule.minOccurs) {
    specFailReason = checked === 0 ? "no-required-objects" : "too-few-objects";
  } else if (rule.maxOccurs !== "unbounded" && checked > rule.maxOccurs) {
    specFailReason = rule.maxOccurs === 0 ? "prohibited-objects" : "too-many-objects";
  }
  const status = specFailReason === undefined && failed === 0 ? "pass" : "fail";
  return {
    status,
    rule,
    ifcSchema: IFC_SCHEMA,
    checked,
    passed: checked - failed,
    failed,
    findings,
    ...(specFailReason !== undefined ? { reason: specFailReason } : {}),
  };
}

function freezeConstraint(constraint: IdsValueConstraint | undefined): void {
  if (!constraint || typeof constraint === "string") return;
  if (constraint.enumeration) Object.freeze(constraint.enumeration);
  if (constraint.pattern) Object.freeze(constraint.pattern);
  Object.freeze(constraint);
}

function freezeRule(rule: IdsRule): void {
  freezeConstraint(rule.entity);
  freezeConstraint(rule.predefinedType);
  if (rule.applicability) {
    for (const facet of rule.applicability) {
      if (facet.facet === "entity" || facet.facet === "partOf") {
        freezeConstraint(facet.entity);
        freezeConstraint(facet.predefinedType);
      } else if (facet.facet === "attribute") {
        freezeConstraint(facet.attribute);
        freezeConstraint(facet.expected);
      } else if (facet.facet === "property") {
        freezeConstraint(facet.propertySet);
        freezeConstraint(facet.baseName);
        freezeConstraint(facet.expected);
      } else if (facet.facet === "classification") {
        freezeConstraint(facet.system);
        freezeConstraint(facet.value);
      } else {
        freezeConstraint(facet.value);
      }
      Object.freeze(facet);
    }
    Object.freeze(rule.applicability);
  }
  if (rule.facet === "attribute") {
    freezeConstraint(rule.attribute);
    freezeConstraint(rule.expected);
  } else if (rule.facet === "property") {
    freezeConstraint(rule.propertySet);
    freezeConstraint(rule.baseName);
    freezeConstraint(rule.expected);
  } else if (rule.facet === "classification") {
    freezeConstraint(rule.system);
    freezeConstraint(rule.value);
  } else if (rule.facet === "material") {
    freezeConstraint(rule.value);
  } else if (rule.facet === "partOf") {
    freezeConstraint(rule.parentEntity);
    freezeConstraint(rule.parentPredefinedType);
  } else if (rule.facet === "multiple") {
    for (const req of rule.requirements) {
      if (req.facet === "attribute") {
        freezeConstraint(req.attribute);
        freezeConstraint(req.expected);
      } else if (req.facet === "property") {
        freezeConstraint(req.propertySet);
        freezeConstraint(req.baseName);
        freezeConstraint(req.expected);
      } else if (req.facet === "classification") {
        freezeConstraint(req.system);
        freezeConstraint(req.value);
      } else if (req.facet === "material") {
        freezeConstraint(req.value);
      } else {
        freezeConstraint(req.parentEntity);
        freezeConstraint(req.parentPredefinedType);
      }
      Object.freeze(req);
    }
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
 * looked up or uploaded. A pass requires the applicable-element count to satisfy `minOccurs`/`maxOccurs` and every
 * applicable element to satisfy all requirements; an unsupported IDS, an unreadable file, or a value that can't be pinned
 * down is `not-checked`, never a pass. The IDS is read before the file.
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
