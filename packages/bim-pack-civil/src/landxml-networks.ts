import { to, type UnitFor } from "@permitzip/bim-units";
import { z } from "zod";
import {
  asElementId,
  draftElements,
  elementsOfKind,
  finish,
  guard,
  lengthText,
  MAX_PITCH_IN_PER_FT,
  partTypeDefinitionSchema,
  refuse,
  TrackedReader,
  unitSystemOf,
  type BimElement,
  type Component,
  type ElementId,
  type ExecuteResult,
  type Level,
  type MepSystem,
  type ModelState,
  type PackCommand,
  type ParamValue,
  type PartInstance,
  type PartPrimitive,
  type PartTypeDefinition,
  type PartTypeElement,
  type PipeMaterial,
  type PortRef,
  type RunFitting,
  type RunPoint,
  type RunSegment,
  type Vec2,
} from "@permitzip/bim-kernel";
import {
  END_INVERT_KEY,
  START_INVERT_KEY,
  type PackCommandDef,
  type PathPlacement,
  type PathSegment,
  type ProfilePoint,
} from "@permitzip/bim-pack/runtime";
import { CIVIL_CLASS, CIVIL_PARAM, CIVIL_RCP, CIVIL_STORM_SERVICE } from "./ids";
import { MAX_XML_DEPTH, US_SURVEY_FOOT_METRES } from "./landxml";
import { readGradingSurfaces } from "./surfaces";

/**
 * LandXML 1.2 `<PipeNetworks>` & `<Alignments>` Import / Export and Pack Command
 * for MutinyBIM civil site utilities (Issues #317 & #44).
 *
 * Coordinate conventions:
 * - LandXML 1.2 stores 2D plan points as `northing easting` (and 3D points as
 *   `northing easting elevation`).
 * - MutinyBIM stores plan coordinates in millimetres with `x = easting`,
 *   `y = northing`, and elevations in millimetres.
 * - `USSurveyFoot` converts to metres via the exact ratio `1200 / 3937` m
 *   (1,000 * 1200 / 3937 mm), distinct from the international foot (`304.8` mm).
 * - Multi-pipe structure inverts are stored on each `run_segment` via the
 *   kernel's neutral `gravity.start_invert_mm` (`START_INVERT_KEY`) and
 *   `gravity.end_invert_mm` (`END_INVERT_KEY`) keys, while structure rim and
 *   lowest invert are stored on the structure `part` under `civil.rim_elevation`
 *   and `civil.invert_elevation`.
 */

const FT_MM = 304.8;
const IN_MM = 25.4;
const DEFAULT_PIPE_Z_MM = 300;
const PIPE_NAME_KEY = "civil.pipe_name";
const STRUCTURE_DIAMETER_KEY = "civil.structure_diameter_mm";
const STRUCTURE_WIDTH_KEY = "civil.structure_width_mm";
const STRUCTURE_LENGTH_KEY = "civil.structure_length_mm";
const STRUCTURE_SUMP_KEY = "civil.sump_elevation_mm";
const STRUCTURE_DESC_KEY = "civil.structure_desc";
const HAZEN_WILLIAMS_KEY = "civil.hazen_williams_c";

/** Service kinds for civil site utility networks. */
const SERVICE_KIND_BY_TYPE: Readonly<Record<LandXmlNetworkType, string>> = {
  storm: CIVIL_STORM_SERVICE,
  sanitary: "civil.sanitary",
  water: "civil.water",
  fire_water: "civil.fire_water",
  other: "other",
};

/** System classes for civil site utility networks. */
const SYSTEM_CLASS_BY_TYPE: Readonly<Record<LandXmlNetworkType, string>> = {
  storm: CIVIL_CLASS.stormSystem,
  sanitary: "civil.sanitary_system",
  water: "civil.water_system",
  fire_water: "civil.fire_water_system",
  other: CIVIL_CLASS.stormSystem,
};

/** Structure classes recognized across civil site utility networks. */
const STRUCTURE_CLASS_LABELS: Readonly<Record<string, string>> = {
  [CIVIL_CLASS.stormInlet]: "Storm Inlet",
  [CIVIL_CLASS.manhole]: "Storm Manhole",
  [CIVIL_CLASS.outfall]: "Storm Outfall",
  "civil.sanitary_manhole": "Sanitary Manhole",
  "civil.sanitary_cleanout": "Sanitary Cleanout",
  "civil.fire_hydrant": "Fire Hydrant",
  "civil.gate_valve": "Gate Valve",
};

const CIVIL_SERVICE_KINDS: ReadonlySet<string> = new Set([
  CIVIL_STORM_SERVICE,
  "civil.sanitary",
  "civil.water",
  "civil.fire_water",
]);

const LINEAR_UNIT_TO_MM: ReadonlyMap<string, { readonly factorMm: number; readonly unit: UnitFor<"length"> | "ussurveyfoot" }> = new Map([
  ["millimeter", { factorMm: 1, unit: "mm" }],
  ["centimeter", { factorMm: 10, unit: "cm" }],
  ["meter", { factorMm: 1000, unit: "m" }],
  ["kilometer", { factorMm: 1_000_000, unit: "km" }],
  ["foot", { factorMm: FT_MM, unit: "ft" }],
  ["ussurveyfoot", { factorMm: US_SURVEY_FOOT_METRES * 1000, unit: "ussurveyfoot" }],
  ["inch", { factorMm: IN_MM, unit: "in" }],
  ["mile", { factorMm: 1_609_344, unit: "mi" }],
]);

// ---------------------------------------------------------------------------
// Public Types
// ---------------------------------------------------------------------------

export type LandXmlNetworkType = "storm" | "sanitary" | "water" | "fire_water" | "other";

export interface LandXmlPipeInvert {
  readonly elevMm: number;
  readonly flowDir: "in" | "out" | "unknown";
  readonly refPipe: string;
}

export type LandXmlStructShape =
  | { readonly kind: "circular"; readonly diameterMm: number }
  | { readonly kind: "rectangular"; readonly widthMm: number; readonly lengthMm: number };

export interface LandXmlStructure {
  readonly name: string;
  readonly desc?: string;
  readonly classId: string;
  /** Plan X (easting) in mm. */
  readonly xMm: number;
  /** Plan Y (northing) in mm. */
  readonly yMm: number;
  readonly elevRimMm?: number;
  readonly elevSumpMm?: number;
  readonly structureKind?: "catchBasin" | "manhole" | "tee" | "chamber" | "outfall";
  readonly orificeDiameterMm?: number;
  /** Lowest explicit pipe invert in mm, falling back to elevSump when none is given. */
  readonly invertMm?: number;
  readonly shape?: LandXmlStructShape;
  readonly inverts: readonly LandXmlPipeInvert[];
}

export type LandXmlPipeShape =
  | { readonly kind: "circular"; readonly diameterMm: number }
  | { readonly kind: "rectangular"; readonly widthMm: number; readonly heightMm: number };

export interface LandXmlPipe {
  readonly name: string;
  readonly refStart: string;
  readonly refEnd: string;
  readonly lengthMm: number;
  /** Longitudinal slope (decimal rise/run, positive downhill from start to end). */
  readonly slope?: number;
  readonly shape: LandXmlPipeShape;
  /** Nominal diameter (circular) or interior height (rectangular) in mm. */
  readonly nominalDiameterMm: number;
  readonly rawMaterial?: string;
  /** MutinyBIM pack pipe material id (e.g. `civil.rcp`, `civil.dip`, `civil.pvc_sdr26`). */
  readonly materialId: string;
  /** Valid kernel `PipeMaterial` fallback for tables and sizing. */
  readonly baseMaterial: PipeMaterial;
  readonly thicknessMm?: number;
  readonly manning?: number;
  readonly hazenWilliams?: number;
  readonly startInvertMm?: number;
  readonly endInvertMm?: number;
}

export interface LandXmlPipeNetwork {
  readonly name: string;
  readonly pipeNetType: string;
  readonly networkType: LandXmlNetworkType;
  readonly serviceKind: string;
  readonly systemClassId: string;
  readonly structures: readonly LandXmlStructure[];
  readonly pipes: readonly LandXmlPipe[];
}

export interface LandXmlStructureTakeoffRow {
  readonly networkName: string;
  readonly networkType: LandXmlNetworkType;
  readonly classId: string;
  readonly count: number;
}

export interface LandXmlPipeTakeoffRow {
  readonly networkName: string;
  readonly networkType: LandXmlNetworkType;
  readonly diameterIn: number;
  readonly material: string;
  readonly count: number;
  readonly totalLengthFt: number;
}

export interface LandXmlPipeQuantitySummary {
  readonly totalStructures: number;
  readonly totalPipes: number;
  readonly totalPipeLengthFt: number;
  readonly structuresByNetwork: readonly LandXmlStructureTakeoffRow[];
  readonly pipesBySizeAndMaterial: readonly LandXmlPipeTakeoffRow[];
}

export interface LandXmlPipeImportOptions {
  /** Fallback network type when `pipeNetType` is omitted and cannot be inferred from the name. */
  readonly defaultNetworkType?: LandXmlNetworkType;
}

export interface LandXmlPipeImportResult {
  readonly networks: readonly LandXmlPipeNetwork[];
  readonly linearUnit: string;
  readonly diameterUnit: string;
  readonly quantities: LandXmlPipeQuantitySummary;
  readonly problems: readonly string[];
  readonly notes: readonly string[];
}

export type LandXmlCoordGeomElement =
  | {
      readonly kind: "line";
      readonly start: Vec2;
      readonly end: Vec2;
      readonly lengthMm: number;
    }
  | {
      readonly kind: "curve";
      readonly rot: "cw" | "ccw";
      readonly radiusMm: number;
      readonly start: Vec2;
      readonly center: Vec2;
      readonly end: Vec2;
      readonly lengthMm: number;
      readonly bulge: number;
    }
  | {
      readonly kind: "spiral";
      readonly start: Vec2;
      readonly pi: Vec2;
      readonly end: Vec2;
      readonly lengthMm: number;
      readonly rot?: "cw" | "ccw";
      readonly spiType?: string;
      readonly radiusStartMm?: number;
      readonly radiusEndMm?: number;
    };

export type LandXmlProfileElement =
  | {
      readonly kind: "pvi";
      readonly stationMm: number;
      readonly elevationMm: number;
    }
  | {
      readonly kind: "para_curve";
      readonly stationMm: number;
      readonly elevationMm: number;
      readonly lengthMm: number;
    };

export interface LandXmlProfile {
  readonly name: string;
  readonly elements: readonly LandXmlProfileElement[];
}

export interface LandXmlAlignment {
  readonly name: string;
  readonly staStartMm: number;
  readonly lengthMm: number;
  readonly coordGeom: readonly LandXmlCoordGeomElement[];
  readonly profiles: readonly LandXmlProfile[];
}

export interface LandXmlAlignmentImportResult {
  readonly alignments: readonly LandXmlAlignment[];
  readonly linearUnit: string;
  readonly problems: readonly string[];
  readonly notes: readonly string[];
}

export interface LandXmlExportOptions {
  /** Output linear unit (`"foot"` or `"meter"`, default `"foot"`). */
  readonly linearUnit?: "foot" | "meter";
  /** Output pipe/structure diameter unit (default `"inch"` for feet, `"millimeter"` for metres). */
  readonly diameterUnit?: "inch" | "foot" | "meter" | "millimeter";
  /** Include `<Surfaces>` from grading surfaces in the model (default `true`). */
  readonly includeSurfaces?: boolean;
  /** Include `<Alignments>` from `civil.alignment` components in the model (default `true`). */
  readonly includeAlignments?: boolean;
  /** Optional LandXML `<Project name="..."/>` name. */
  readonly projectName?: string;
  /** Optional list of `mep_system` element IDs to export; absent exports all civil pipe systems. */
  readonly networkIds?: readonly string[];
}

export interface LandXmlExportResult {
  readonly xml: string;
  readonly networkCount: number;
  readonly structureCount: number;
  readonly pipeCount: number;
  readonly surfaceCount: number;
  readonly alignmentCount: number;
  readonly quantities: LandXmlPipeQuantitySummary;
  readonly notes: readonly string[];
}

// ---------------------------------------------------------------------------
// Safe Self-Contained XML Parser (matching landxml.ts guarantees)
// ---------------------------------------------------------------------------

interface XmlNode {
  readonly name: string;
  readonly attrs: Readonly<Record<string, string>>;
  readonly children: readonly XmlNode[];
  readonly text: string;
}

class LandXmlNetworkReadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LandXmlNetworkReadError";
  }
}

function localName(name: string): string {
  const colon = name.indexOf(":");
  return colon >= 0 ? name.slice(colon + 1) : name;
}

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (all, ent: string) => {
    if (ent === "amp") return "&";
    if (ent === "lt") return "<";
    if (ent === "gt") return ">";
    if (ent === "quot") return '"';
    if (ent === "apos") return "'";
    if (ent.startsWith("#x")) return String.fromCodePoint(Number.parseInt(ent.slice(2), 16));
    if (ent.startsWith("#")) return String.fromCodePoint(Number.parseInt(ent.slice(1), 10));
    return all;
  });
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function parseXmlSafe(source: string): XmlNode {
  const s = source.replace(/^\uFEFF/, "");
  let i = 0;

  const fail = (message: string): never => {
    const line = s.slice(0, i).split("\n").length;
    throw new LandXmlNetworkReadError(`${message} (line ${line}).`);
  };

  const skipWs = (): void => {
    while (i < s.length && /\s/.test(s.charAt(i))) i += 1;
  };

  const skipMisc = (): void => {
    for (;;) {
      skipWs();
      if (s.startsWith("<!--", i)) {
        const end = s.indexOf("-->", i + 4);
        if (end < 0) fail("A comment never closes");
        i = end + 3;
        continue;
      }
      if (s.startsWith("<?", i)) {
        const end = s.indexOf("?>", i + 2);
        if (end < 0) fail("The XML declaration never closes");
        i = end + 2;
        continue;
      }
      if (s.startsWith("<!DOCTYPE", i) || s.startsWith("<!doctype", i)) {
        fail("This file has a document type declaration. Save it as plain LandXML and import it again");
      }
      if (s.startsWith("<!", i)) {
        const end = s.indexOf(">", i + 2);
        if (end < 0) fail("A declaration never closes");
        i = end + 1;
        continue;
      }
      return;
    }
  };

  const readName = (): string => {
    const start = i;
    if (i >= s.length || !/[A-Za-z_:]/.test(s.charAt(i))) fail("Expected an XML name");
    i += 1;
    while (i < s.length && /[A-Za-z0-9._:-]/.test(s.charAt(i))) i += 1;
    return s.slice(start, i);
  };

  const readAttrs = (): Record<string, string> => {
    const attrs: Record<string, string> = {};
    for (;;) {
      skipWs();
      if (i >= s.length) fail("A tag runs off the end of the file");
      const c = s.charAt(i);
      if (c === ">" || c === "/") return attrs;
      const name = localName(readName());
      skipWs();
      if (s.charAt(i) !== "=") fail(`Attribute ${name} has no value`);
      i += 1;
      skipWs();
      const quote = s.charAt(i);
      if (quote !== '"' && quote !== "'") fail(`Attribute ${name} needs quotes`);
      i += 1;
      const start = i;
      while (i < s.length && s.charAt(i) !== quote) i += 1;
      if (i >= s.length) fail(`Attribute ${name} never closes`);
      attrs[name] = decodeEntities(s.slice(start, i));
      i += 1;
    }
  };

  const parseElement = (depth: number): XmlNode => {
    if (depth > MAX_XML_DEPTH) fail(`This XML file is nested more than ${MAX_XML_DEPTH} levels deep`);
    skipMisc();
    if (s.charAt(i) !== "<" || s.startsWith("</", i)) fail("Expected an element");
    i += 1;
    const name = localName(readName());
    const attrs = readAttrs();
    skipWs();
    if (s.startsWith("/>", i)) {
      i += 2;
      return { name, attrs, children: [], text: "" };
    }
    if (s.charAt(i) !== ">") fail(`<${name}> never closes`);
    i += 1;
    let text = "";
    const children: XmlNode[] = [];
    for (;;) {
      if (i >= s.length) fail(`<${name}> never closes`);
      if (s.startsWith("<!--", i)) {
        const end = s.indexOf("-->", i + 4);
        if (end < 0) fail("A comment never closes");
        i = end + 3;
        continue;
      }
      if (s.startsWith("<![CDATA[", i)) {
        const end = s.indexOf("]]>", i + 9);
        if (end < 0) fail("A CDATA section never closes");
        text += s.slice(i + 9, end);
        i = end + 3;
        continue;
      }
      if (s.startsWith("<?", i)) {
        const end = s.indexOf("?>", i + 2);
        if (end < 0) fail("The XML declaration never closes");
        i = end + 2;
        continue;
      }
      if (s.startsWith("<!DOCTYPE", i) || s.startsWith("<!doctype", i)) {
        fail("This file has a document type declaration. Save it as plain LandXML and import it again");
      }
      if (s.startsWith("</", i)) {
        i += 2;
        const close = localName(readName());
        skipWs();
        if (s.charAt(i) !== ">") fail(`</${close}> never closes`);
        i += 1;
        if (close !== name) fail(`<${name}> was closed with </${close}>`);
        return { name, attrs, children, text: decodeEntities(text).trim() };
      }
      if (s.charAt(i) === "<") {
        children.push(parseElement(depth + 1));
        continue;
      }
      const start = i;
      while (i < s.length && s.charAt(i) !== "<") i += 1;
      text += s.slice(start, i);
    }
  };

  skipMisc();
  if (i >= s.length || s.charAt(i) !== "<") {
    fail("This isn't a LandXML file. Save the data as LandXML 1.2 and import it again");
  }
  const root = parseElement(0);
  skipMisc();
  if (i < s.length) fail("There's more than one top-level element");
  return root;
}

function childrenNamed(node: XmlNode, name: string): XmlNode[] {
  return node.children.filter((child) => child.name === name);
}

function numbersOf(text: string): number[] | null {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  const parts = trimmed.split(/\s+/);
  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => !Number.isFinite(n))) return null;
  return nums;
}

function optionalAttrNumber(node: XmlNode, attr: string): number | undefined {
  const raw = node.attrs[attr];
  if (raw === undefined || raw.trim() === "") return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

// ---------------------------------------------------------------------------
// Units Handling
// ---------------------------------------------------------------------------

interface ResolvedUnits {
  readonly linearToken: string;
  readonly linearFactorMm: number;
  readonly diameterToken: string;
  readonly diameterFactorMm: number;
  readonly notes: readonly string[];
}

function findUnitAttr(units: XmlNode, attr: string): string | null {
  const direct = units.attrs[attr];
  if (direct && direct.trim() !== "") return direct.trim();
  for (const child of units.children) {
    const val = child.attrs[attr];
    if (val && val.trim() !== "") return val.trim();
  }
  return null;
}

function resolveLandXmlUnits(root: XmlNode): ResolvedUnits | string {
  const units = childrenNamed(root, "Units")[0];
  if (!units) return "This LandXML file doesn't say its units. Add a Units element with linearUnit and import it again.";
  const linearToken = findUnitAttr(units, "linearUnit");
  if (!linearToken) return "The Units element doesn't give a linearUnit (foot, meter, USSurveyFoot, millimeter, inch).";
  const linEntry = LINEAR_UNIT_TO_MM.get(linearToken.toLowerCase());
  if (!linEntry) {
    return `"${linearToken}" isn't a LandXML linear unit this importer supports (foot, USSurveyFoot, meter, millimeter, inch).`;
  }
  const notes: string[] = [];
  if (linEntry.unit === "ussurveyfoot") {
    notes.push(`Coordinates and lengths in ${linearToken} were converted using the exact US survey foot ratio (1200/3937 m).`);
  }

  const diameterAttr = findUnitAttr(units, "diameterUnit");
  let diameterToken = linearToken;
  let diameterFactorMm = linEntry.factorMm;
  if (diameterAttr) {
    const diaEntry = LINEAR_UNIT_TO_MM.get(diameterAttr.toLowerCase());
    if (!diaEntry) {
      return `"${diameterAttr}" isn't a LandXML diameter unit this importer supports (inch, foot, meter, millimeter).`;
    }
    diameterToken = diameterAttr;
    diameterFactorMm = diaEntry.factorMm;
  }

  return {
    linearToken,
    linearFactorMm: linEntry.factorMm,
    diameterToken,
    diameterFactorMm,
    notes,
  };
}

// ---------------------------------------------------------------------------
// Network Type, Structure Classification & Material Mapping
// ---------------------------------------------------------------------------

/**
 * Map a LandXML `pipeNetType` attribute (and optional network name fallback)
 * to MutinyBIM's normalized network type, service kind, and system class.
 */
export function mapLandXmlNetworkType(
  pipeNetType: string | undefined,
  networkName?: string,
  defaultType: LandXmlNetworkType = "storm",
): {
  readonly networkType: LandXmlNetworkType;
  readonly serviceKind: string;
  readonly systemClassId: string;
} {
  const raw = (pipeNetType ?? "").trim().toLowerCase();
  let networkType: LandXmlNetworkType | null = null;
  if (raw === "storm" || raw === "stormwater" || raw === "drainage") {
    networkType = "storm";
  } else if (raw === "sanitary" || raw === "sewer" || raw === "sanitary_sewer") {
    networkType = "sanitary";
  } else if (raw === "fire" || raw === "fire_water" || raw === "firewater" || raw === "fire_main") {
    networkType = "fire_water";
  } else if (raw === "water" || raw === "potable" || raw === "domestic_water") {
    networkType = "water";
  } else if (raw === "other") {
    networkType = inferNetworkTypeFromName(networkName) ?? "other";
  } else if (raw === "") {
    networkType = inferNetworkTypeFromName(networkName) ?? defaultType;
  } else {
    networkType = inferNetworkTypeFromName(`${raw} ${networkName ?? ""}`) ?? "other";
  }
  return {
    networkType,
    serviceKind: SERVICE_KIND_BY_TYPE[networkType],
    systemClassId: SYSTEM_CLASS_BY_TYPE[networkType],
  };
}

function inferNetworkTypeFromName(name: string | undefined): LandXmlNetworkType | null {
  if (!name) return null;
  const n = name.toLowerCase();
  if (/\b(fire|hydrant|sprinkler)\b/.test(n)) return "fire_water";
  if (/\b(sanitary|sewer|ss|waste)\b/.test(n)) return "sanitary";
  if (/\b(water|potable|domestic|wm|dcw)\b/.test(n)) return "water";
  if (/\b(storm|drain|sd|culvert)\b/.test(n)) return "storm";
  return null;
}

/**
 * Classify a LandXML `<Struct>` by its `desc`, `name`, and owning network type
 * into a MutinyBIM civil structure class ID.
 */
export function classifyLandXmlStructure(
  name: string,
  desc: string | undefined,
  networkType: LandXmlNetworkType,
): string {
  const text = `${name} ${desc ?? ""}`.toLowerCase();
  if (/\b(inlet|catch\s*basin|curb\s*inlet|grate\s*inlet|drop\s*inlet)\b/.test(text) || /^cb[-_\s]?\d*/.test(name.trim().toLowerCase())) {
    return CIVIL_CLASS.stormInlet;
  }
  if (/\b(outfall|headwall|endwall|flared\s*end|end\s*section)\b/.test(text) || /^(of|hw|fes)[-_\s]?\d*/.test(name.trim().toLowerCase())) {
    return CIVIL_CLASS.outfall;
  }
  if (/\b(hydrant|fire\s*hydrant)\b/.test(text) || /^fh[-_\s]?\d*/.test(name.trim().toLowerCase())) {
    return "civil.fire_hydrant";
  }
  if (/\b(valve|gate\s*valve|butterfly\s*valve|check\s*valve|air\s*release)\b/.test(text) || /^gv[-_\s]?\d*/.test(name.trim().toLowerCase())) {
    return "civil.gate_valve";
  }
  if (/\b(cleanout|clean\s*out)\b/.test(text) || /^co[-_\s]?\d*/.test(name.trim().toLowerCase())) {
    return "civil.sanitary_cleanout";
  }
  if (/\b(sanitary\s*manhole|sewer\s*manhole)\b/.test(text) || /^smh[-_\s]?\d*/.test(name.trim().toLowerCase())) {
    return "civil.sanitary_manhole";
  }
  if (/\bmanhole\b/.test(text) || /^mh[-_\s]?\d*/.test(name.trim().toLowerCase())) {
    return networkType === "sanitary" ? "civil.sanitary_manhole" : CIVIL_CLASS.manhole;
  }
  if (networkType === "sanitary") return "civil.sanitary_manhole";
  return CIVIL_CLASS.manhole;
}

/**
 * Map a LandXML pipe material string (`RCP`, `DIP`, `PVC`, `PVC C900`,
 * `PVC SDR-26`, `PVC SDR-35`, `HDPE`, `PEX`, etc.) to a MutinyBIM pack material
 * ID, canonical display label, and valid kernel `PipeMaterial` fallback.
 */
export function mapLandXmlPipeMaterial(
  rawMaterial: string | undefined,
  networkType: LandXmlNetworkType = "storm",
): {
  readonly materialId: string;
  readonly baseMaterial: PipeMaterial;
  readonly label: string;
} {
  const norm = (rawMaterial ?? "").trim().toUpperCase().replace(/\s+/g, " ");
  if (norm === "" || norm === "UNKNOWN") {
    if (networkType === "sanitary") return { materialId: "civil.pvc_sdr35", baseMaterial: "pvc", label: "PVC SDR-35" };
    if (networkType === "water" || networkType === "fire_water") return { materialId: "civil.dip", baseMaterial: "steel", label: "DIP" };
    return { materialId: CIVIL_RCP, baseMaterial: "pe", label: "RCP" };
  }
  if (norm === "RCP" || norm.includes("REINFORCED CONCRETE") || norm === "CONCRETE" || norm === "CIVIL.RCP") {
    return { materialId: CIVIL_RCP, baseMaterial: "pe", label: "RCP" };
  }
  if (norm === "DIP" || norm === "DI" || norm.includes("DUCTILE IRON") || norm === "CIVIL.DIP") {
    return { materialId: "civil.dip", baseMaterial: "steel", label: "DIP" };
  }
  if (norm.includes("C900") || norm.includes("C-900") || norm === "CIVIL.PVC_C900") {
    return { materialId: "civil.pvc_c900", baseMaterial: "pvc", label: "PVC C900" };
  }
  if (norm.includes("SDR-26") || norm.includes("SDR26") || norm.includes("SDR 26") || norm === "CIVIL.PVC_SDR26") {
    return { materialId: "civil.pvc_sdr26", baseMaterial: "pvc", label: "PVC SDR-26" };
  }
  if (norm.includes("SDR-35") || norm.includes("SDR35") || norm.includes("SDR 35") || norm === "CIVIL.PVC_SDR35") {
    return { materialId: "civil.pvc_sdr35", baseMaterial: "pvc", label: "PVC SDR-35" };
  }
  if (norm === "PVC" || norm.includes("POLYVINYL")) {
    if (networkType === "water" || networkType === "fire_water") {
      return { materialId: "civil.pvc_c900", baseMaterial: "pvc", label: "PVC C900" };
    }
    return { materialId: "civil.pvc_sdr35", baseMaterial: "pvc", label: "PVC SDR-35" };
  }
  if (norm === "HDPE" || norm === "PE" || norm.includes("POLYETHYLENE") || norm === "CPP" || norm === "CIVIL.HDPE") {
    return { materialId: "civil.hdpe", baseMaterial: "pe", label: "HDPE" };
  }
  if (norm === "PEX" || norm === "PEX-A" || norm === "PEX A" || norm === "CIVIL.PEX_A") {
    return { materialId: "civil.pex_a", baseMaterial: "pex", label: "PEX" };
  }
  if (norm === "COPPER" || norm === "CU" || norm === "TYPE K COPPER") {
    return { materialId: "civil.copper_k", baseMaterial: "copper", label: "Copper" };
  }
  if (norm === "CMP" || norm === "CSP" || norm.includes("STEEL") || norm.includes("CORRUGATED METAL")) {
    return { materialId: "civil.cmp", baseMaterial: "steel", label: "CMP" };
  }
  if (norm.includes("CAST IRON") || norm === "CI") {
    return { materialId: "civil.dip", baseMaterial: "steel", label: "DIP" };
  }
  return { materialId: CIVIL_RCP, baseMaterial: "pe", label: rawMaterial?.trim() || "RCP" };
}

/** Reverse-map a stored pipe `materialId` or kernel `PipeMaterial` to a standard LandXML material token. */
export function formatLandXmlPipeMaterial(materialId: string | undefined, baseMaterial: PipeMaterial): string {
  switch (materialId) {
    case CIVIL_RCP:
      return "RCP";
    case "civil.dip":
      return "DIP";
    case "civil.pvc_c900":
      return "PVC C900";
    case "civil.pvc_sdr26":
      return "PVC SDR-26";
    case "civil.pvc_sdr35":
      return "PVC SDR-35";
    case "civil.hdpe":
      return "HDPE";
    case "civil.pex_a":
      return "PEX";
    case "civil.copper_k":
      return "Copper";
    case "civil.cmp":
      return "CMP";
    default:
      break;
  }
  switch (baseMaterial) {
    case "cast_iron":
      return "DIP";
    case "pvc":
      return "PVC";
    case "pe":
      return "HDPE";
    case "pex":
      return "PEX";
    case "copper":
      return "Copper";
    case "steel":
    case "black_steel":
    case "galvanized":
      return "CMP";
    default:
      return baseMaterial.toUpperCase();
  }
}

// ---------------------------------------------------------------------------
// Quantity Takeoff Aggregation
// ---------------------------------------------------------------------------

/** Compute structured structure counts and pipe linear-foot takeoffs grouped by network, size, and material. */
export function computePipeNetworkQuantities(networks: readonly LandXmlPipeNetwork[]): LandXmlPipeQuantitySummary {
  const structMap = new Map<string, { networkName: string; networkType: LandXmlNetworkType; classId: string; count: number }>();
  const pipeMap = new Map<
    string,
    { networkName: string; networkType: LandXmlNetworkType; diameterIn: number; material: string; count: number; totalLengthFt: number }
  >();

  let totalStructures = 0;
  let totalPipes = 0;
  let totalPipeLengthFt = 0;

  for (const net of networks) {
    for (const st of net.structures) {
      totalStructures += 1;
      const key = `${net.name}\0${st.classId}`;
      const existing = structMap.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        structMap.set(key, {
          networkName: net.name,
          networkType: net.networkType,
          classId: st.classId,
          count: 1,
        });
      }
    }

    for (const pipe of net.pipes) {
      totalPipes += 1;
      const lengthFt = pipe.lengthMm / FT_MM;
      totalPipeLengthFt += lengthFt;
      const diameterIn = Math.round((pipe.nominalDiameterMm / IN_MM) * 100) / 100;
      const matLabel = formatLandXmlPipeMaterial(pipe.materialId, pipe.baseMaterial);
      const key = `${net.name}\0${diameterIn}\0${matLabel}`;
      const existing = pipeMap.get(key);
      if (existing) {
        existing.count += 1;
        existing.totalLengthFt += lengthFt;
      } else {
        pipeMap.set(key, {
          networkName: net.name,
          networkType: net.networkType,
          diameterIn,
          material: matLabel,
          count: 1,
          totalLengthFt: lengthFt,
        });
      }
    }
  }

  const structuresByNetwork = [...structMap.values()].sort(
    (a, b) => a.networkName.localeCompare(b.networkName) || a.classId.localeCompare(b.classId),
  );
  const pipesBySizeAndMaterial = [...pipeMap.values()]
    .map((row) => ({ ...row, totalLengthFt: Math.round(row.totalLengthFt * 1000) / 1000 }))
    .sort(
      (a, b) =>
        a.networkName.localeCompare(b.networkName) ||
        a.diameterIn - b.diameterIn ||
        a.material.localeCompare(b.material),
    );

  return {
    totalStructures,
    totalPipes,
    totalPipeLengthFt: Math.round(totalPipeLengthFt * 1000) / 1000,
    structuresByNetwork,
    pipesBySizeAndMaterial,
  };
}

// ---------------------------------------------------------------------------
// PipeNetworks Parser
// ---------------------------------------------------------------------------

function parsePlanPoint(node: XmlNode | undefined, factorMm: number): Vec2 | null {
  if (!node) return null;
  const [northing, easting] = numbersOf(node.text) ?? [];
  if (northing === undefined || easting === undefined) return null;
  return { x: easting * factorMm, y: northing * factorMm };
}

function parseStructNode(
  node: XmlNode,
  networkName: string,
  networkType: LandXmlNetworkType,
  units: ResolvedUnits,
  problems: string[],
): LandXmlStructure | null {
  const name = node.attrs.name?.trim() ?? "";
  if (name === "") {
    problems.push(`Network "${networkName}": a <Struct> is missing its name attribute.`);
    return null;
  }
  const centerNode = childrenNamed(node, "Center")[0];
  const center = parsePlanPoint(centerNode, units.linearFactorMm);
  if (!center) {
    problems.push(`Network "${networkName}", structure "${name}": missing or invalid <Center> (expected "northing easting").`);
    return null;
  }

  const desc = node.attrs.desc?.trim() || undefined;
  const rawRim = optionalAttrNumber(node, "elevRim");
  const rawSump = optionalAttrNumber(node, "elevSump");
  const elevRimMm = rawRim !== undefined ? rawRim * units.linearFactorMm : undefined;
  const elevSumpMm = rawSump !== undefined ? rawSump * units.linearFactorMm : undefined;

  let shape: LandXmlStructShape | undefined;
  const circNode = childrenNamed(node, "CircStruct")[0];
  const rectNode = childrenNamed(node, "RectStruct")[0];
  if (circNode) {
    const d = optionalAttrNumber(circNode, "diameter");
    if (d !== undefined && d > 0) {
      shape = { kind: "circular", diameterMm: d * units.diameterFactorMm };
    }
  } else if (rectNode) {
    const w = optionalAttrNumber(rectNode, "width");
    const l = optionalAttrNumber(rectNode, "length");
    if (w !== undefined && w > 0 && l !== undefined && l > 0) {
      shape = { kind: "rectangular", widthMm: w * units.diameterFactorMm, lengthMm: l * units.diameterFactorMm };
    }
  }

  const inverts: LandXmlPipeInvert[] = [];
  for (const invNode of childrenNamed(node, "Invert")) {
    const elev = optionalAttrNumber(invNode, "elev");
    const refPipe = invNode.attrs.refPipe?.trim() ?? "";
    if (elev === undefined || refPipe === "") continue;
    const rawDir = (invNode.attrs.flowDir ?? "").trim().toLowerCase();
    const flowDir: "in" | "out" | "unknown" = rawDir === "in" ? "in" : rawDir === "out" ? "out" : "unknown";
    inverts.push({
      elevMm: elev * units.linearFactorMm,
      flowDir,
      refPipe,
    });
  }

  let invertMm: number | undefined;
  for (const inv of inverts) {
    if (invertMm === undefined || inv.elevMm < invertMm) {
      invertMm = inv.elevMm;
    }
  }

  // A sump can sit below every pipe. Its floor is not the outlet elevation.
  invertMm ??= elevSumpMm;

  const classId = classifyLandXmlStructure(name, desc, networkType);
  return {
    name,
    ...(desc !== undefined ? { desc } : {}),
    classId,
    xMm: center.x,
    yMm: center.y,
    ...(elevRimMm !== undefined ? { elevRimMm } : {}),
    ...(elevSumpMm !== undefined ? { elevSumpMm } : {}),
    ...(invertMm !== undefined ? { invertMm } : {}),
    ...(shape !== undefined ? { shape } : {}),
    inverts,
  };
}

function findMatchingInvert(struct: LandXmlStructure, pipeName: string, preferredDir: "in" | "out"): number | undefined {
  const exact = struct.inverts.find((inv) => inv.refPipe === pipeName && inv.flowDir === preferredDir);
  if (exact) return exact.elevMm;
  const anyDir = struct.inverts.find((inv) => inv.refPipe === pipeName);
  return anyDir?.elevMm;
}

function parsePipeNode(
  node: XmlNode,
  networkName: string,
  networkType: LandXmlNetworkType,
  structsByName: ReadonlyMap<string, LandXmlStructure>,
  units: ResolvedUnits,
  problems: string[],
  notes: string[],
): LandXmlPipe | null {
  const name = node.attrs.name?.trim() ?? "";
  if (name === "") {
    problems.push(`Network "${networkName}": a <Pipe> is missing its name attribute.`);
    return null;
  }
  const refStart = node.attrs.refStart?.trim() ?? "";
  const refEnd = node.attrs.refEnd?.trim() ?? "";
  if (refStart === "" || refEnd === "") {
    problems.push(`Network "${networkName}", pipe "${name}": missing refStart or refEnd attribute.`);
    return null;
  }
  const startStruct = structsByName.get(refStart);
  const endStruct = structsByName.get(refEnd);
  if (!startStruct) {
    problems.push(`Network "${networkName}", pipe "${name}": refStart "${refStart}" does not match any <Struct> in the network.`);
    return null;
  }
  if (!endStruct) {
    problems.push(`Network "${networkName}", pipe "${name}": refEnd "${refEnd}" does not match any <Struct> in the network.`);
    return null;
  }
  if (refStart === refEnd) {
    problems.push(`Network "${networkName}", pipe "${name}": refStart and refEnd both reference "${refStart}".`);
    return null;
  }

  const geomDistMm = Math.hypot(endStruct.xMm - startStruct.xMm, endStruct.yMm - startStruct.yMm);
  const rawLength = optionalAttrNumber(node, "length");
  const lengthMm = rawLength !== undefined && rawLength > 0 ? rawLength * units.linearFactorMm : geomDistMm;
  if (!(lengthMm > 0)) {
    problems.push(`Network "${networkName}", pipe "${name}": pipe length must be greater than zero.`);
    return null;
  }

  let shape: LandXmlPipeShape | null = null;
  let nominalDiameterMm = 0;
  let rawMaterial: string | undefined;
  let thicknessMm: number | undefined;
  let manning: number | undefined;
  let hazenWilliams: number | undefined;

  const circNode = childrenNamed(node, "CircPipe")[0];
  const rectNode = childrenNamed(node, "RectPipe")[0];
  if (circNode) {
    const d = optionalAttrNumber(circNode, "diameter");
    if (d === undefined || !(d > 0)) {
      problems.push(`Network "${networkName}", pipe "${name}": <CircPipe> requires a positive diameter.`);
      return null;
    }
    const diameterMm = d * units.diameterFactorMm;
    shape = { kind: "circular", diameterMm };
    nominalDiameterMm = diameterMm;
    rawMaterial = circNode.attrs.material?.trim() || undefined;
    const t = optionalAttrNumber(circNode, "thickness");
    if (t !== undefined && t > 0) thicknessMm = t * units.diameterFactorMm;
    manning = optionalAttrNumber(circNode, "manning");
    hazenWilliams = optionalAttrNumber(circNode, "hazenWilliams");
  } else if (rectNode) {
    const w = optionalAttrNumber(rectNode, "width");
    const h = optionalAttrNumber(rectNode, "height");
    if (w === undefined || !(w > 0) || h === undefined || !(h > 0)) {
      problems.push(`Network "${networkName}", pipe "${name}": <RectPipe> requires positive width and height.`);
      return null;
    }
    const widthMm = w * units.diameterFactorMm;
    const heightMm = h * units.diameterFactorMm;
    shape = { kind: "rectangular", widthMm, heightMm };
    nominalDiameterMm = heightMm;
    rawMaterial = rectNode.attrs.material?.trim() || undefined;
    const t = optionalAttrNumber(rectNode, "thickness");
    if (t !== undefined && t > 0) thicknessMm = t * units.diameterFactorMm;
    manning = optionalAttrNumber(rectNode, "manning");
    hazenWilliams = optionalAttrNumber(rectNode, "hazenWilliams");
  } else {
    problems.push(`Network "${networkName}", pipe "${name}": missing <CircPipe> or <RectPipe> cross-section.`);
    return null;
  }

  const mappedMat = mapLandXmlPipeMaterial(rawMaterial, networkType);
  const rawSlope = optionalAttrNumber(node, "slope");

  // Resolve per-pipe inverts from matching <Invert refPipe="..."/> entries first,
  // then fall back to elevSump, then pipe slope * length.
  let startInvertMm = findMatchingInvert(startStruct, name, "out");
  let endInvertMm = findMatchingInvert(endStruct, name, "in");
  if (startInvertMm === undefined) startInvertMm = startStruct.elevSumpMm;
  if (endInvertMm === undefined) endInvertMm = endStruct.elevSumpMm;

  let slope = rawSlope;
  if (startInvertMm !== undefined && endInvertMm === undefined && slope !== undefined) {
    endInvertMm = startInvertMm - slope * lengthMm;
    notes.push(`Pipe "${name}": derived end invert from start invert, slope, and length.`);
  } else if (endInvertMm !== undefined && startInvertMm === undefined && slope !== undefined) {
    startInvertMm = endInvertMm + slope * lengthMm;
    notes.push(`Pipe "${name}": derived start invert from end invert, slope, and length.`);
  } else if (slope === undefined && startInvertMm !== undefined && endInvertMm !== undefined && lengthMm > 0) {
    slope = (startInvertMm - endInvertMm) / lengthMm;
  }

  return {
    name,
    refStart,
    refEnd,
    lengthMm,
    ...(slope !== undefined ? { slope } : {}),
    shape,
    nominalDiameterMm,
    ...(rawMaterial !== undefined ? { rawMaterial } : {}),
    materialId: mappedMat.materialId,
    baseMaterial: mappedMat.baseMaterial,
    ...(thicknessMm !== undefined ? { thicknessMm } : {}),
    ...(manning !== undefined ? { manning } : {}),
    ...(hazenWilliams !== undefined ? { hazenWilliams } : {}),
    ...(startInvertMm !== undefined ? { startInvertMm } : {}),
    ...(endInvertMm !== undefined ? { endInvertMm } : {}),
  };
}

/**
 * Parse every `<PipeNetwork>` inside a LandXML 1.2 document.
 * Never throws: malformed XML, DOCTYPE declarations, missing units, or broken
 * `refStart`/`refEnd` references are returned in `problems`.
 */
export function parseLandXmlPipeNetworks(
  xml: string,
  opts: LandXmlPipeImportOptions = {},
): LandXmlPipeImportResult {
  const problems: string[] = [];
  const notes: string[] = [];
  const emptyQuantities = computePipeNetworkQuantities([]);

  const text = xml.trim();
  if (text === "") {
    return {
      networks: [],
      linearUnit: "",
      diameterUnit: "",
      quantities: emptyQuantities,
      problems: ["The LandXML file is empty."],
      notes,
    };
  }

  let root: XmlNode;
  try {
    root = parseXmlSafe(text);
  } catch (err) {
    const message =
      err instanceof LandXmlNetworkReadError
        ? err.message
        : "This isn't a LandXML file. Save the pipe network as LandXML 1.2 and import it again.";
    return {
      networks: [],
      linearUnit: "",
      diameterUnit: "",
      quantities: emptyQuantities,
      problems: [message],
      notes,
    };
  }

  if (root.name !== "LandXML") {
    return {
      networks: [],
      linearUnit: "",
      diameterUnit: "",
      quantities: emptyQuantities,
      problems: [`The top element is <${root.name}>, not <LandXML>. Save the pipe network as LandXML 1.2 and import it again.`],
      notes,
    };
  }

  const version = root.attrs.version;
  if (version && !version.startsWith("1.2")) {
    notes.push(`This file declares LandXML ${version}; the importer reads LandXML 1.2 PipeNetworks.`);
  }

  const units = resolveLandXmlUnits(root);
  if (typeof units === "string") {
    return {
      networks: [],
      linearUnit: "",
      diameterUnit: "",
      quantities: emptyQuantities,
      problems: [units],
      notes,
    };
  }
  notes.push(...units.notes);

  const pipeNetworksGroups = childrenNamed(root, "PipeNetworks");
  if (pipeNetworksGroups.length === 0) {
    return {
      networks: [],
      linearUnit: units.linearToken,
      diameterUnit: units.diameterToken,
      quantities: emptyQuantities,
      problems: ["This LandXML file has no <PipeNetworks> element."],
      notes,
    };
  }

  const networkNodes = pipeNetworksGroups.flatMap((g) => childrenNamed(g, "PipeNetwork"));
  if (networkNodes.length === 0) {
    return {
      networks: [],
      linearUnit: units.linearToken,
      diameterUnit: units.diameterToken,
      quantities: emptyQuantities,
      problems: ["This LandXML file has no <PipeNetwork> entries."],
      notes,
    };
  }

  const networks: LandXmlPipeNetwork[] = [];
  for (const [idx, netNode] of networkNodes.entries()) {
    const netName = netNode.attrs.name?.trim() || `Network ${idx + 1}`;
    const rawPipeNetType = netNode.attrs.pipeNetType?.trim() || "";
    const mapped = mapLandXmlNetworkType(rawPipeNetType, netName, opts.defaultNetworkType ?? "storm");

    const structsGroup = childrenNamed(netNode, "Structs")[0];
    const pipesGroup = childrenNamed(netNode, "Pipes")[0];
    const structNodes = structsGroup ? childrenNamed(structsGroup, "Struct") : [];
    const pipeNodes = pipesGroup ? childrenNamed(pipesGroup, "Pipe") : [];

    const structures: LandXmlStructure[] = [];
    const structsByName = new Map<string, LandXmlStructure>();
    for (const stNode of structNodes) {
      const parsedStruct = parseStructNode(stNode, netName, mapped.networkType, units, problems);
      if (!parsedStruct) continue;
      if (structsByName.has(parsedStruct.name)) {
        problems.push(`Network "${netName}" defines structure "${parsedStruct.name}" more than once.`);
        continue;
      }
      structsByName.set(parsedStruct.name, parsedStruct);
      structures.push(parsedStruct);
    }

    const pipes: LandXmlPipe[] = [];
    const pipeNames = new Set<string>();
    for (const pNode of pipeNodes) {
      const parsedPipe = parsePipeNode(pNode, netName, mapped.networkType, structsByName, units, problems, notes);
      if (!parsedPipe) continue;
      if (pipeNames.has(parsedPipe.name)) {
        problems.push(`Network "${netName}" defines pipe "${parsedPipe.name}" more than once.`);
        continue;
      }
      pipeNames.add(parsedPipe.name);
      pipes.push(parsedPipe);
    }

    networks.push({
      name: netName,
      pipeNetType: rawPipeNetType || mapped.networkType,
      networkType: mapped.networkType,
      serviceKind: mapped.serviceKind,
      systemClassId: mapped.systemClassId,
      structures,
      pipes,
    });
  }

  const quantities = computePipeNetworkQuantities(networks);
  return {
    networks,
    linearUnit: units.linearToken,
    diameterUnit: units.diameterToken,
    quantities,
    problems,
    notes,
  };
}

// ---------------------------------------------------------------------------
// Alignments Parser & PathPlacement Conversion
// ---------------------------------------------------------------------------

function computeCurveSweepAndBulge(
  start: Vec2,
  center: Vec2,
  end: Vec2,
  rot: "cw" | "ccw",
): { readonly sweepRad: number; readonly bulge: number; readonly radiusMm: number } {
  const r1 = Math.hypot(start.x - center.x, start.y - center.y);
  const r2 = Math.hypot(end.x - center.x, end.y - center.y);
  const radiusMm = (r1 + r2) / 2;
  const a1 = Math.atan2(start.y - center.y, start.x - center.x);
  const a2 = Math.atan2(end.y - center.y, end.x - center.x);
  const twoPi = Math.PI * 2;
  let sweepRad: number;
  if (rot === "ccw") {
    sweepRad = (((a2 - a1) % twoPi) + twoPi) % twoPi;
    if (sweepRad < 1e-9) sweepRad = twoPi;
  } else {
    const cw = (((a1 - a2) % twoPi) + twoPi) % twoPi;
    sweepRad = -(cw < 1e-9 ? twoPi : cw);
  }
  return { sweepRad, bulge: Math.tan(sweepRad / 4), radiusMm };
}

function parseAlignmentNode(
  node: XmlNode,
  index: number,
  units: ResolvedUnits,
  problems: string[],
  notes: string[],
): LandXmlAlignment | null {
  const name = node.attrs.name?.trim() || `Alignment ${index + 1}`;
  const rawStaStart = optionalAttrNumber(node, "staStart") ?? 0;
  const staStartMm = rawStaStart * units.linearFactorMm;
  const rawLength = optionalAttrNumber(node, "length");

  const coordGeomNode = childrenNamed(node, "CoordGeom")[0];
  const coordGeom: LandXmlCoordGeomElement[] = [];
  let computedLengthMm = 0;

  if (coordGeomNode) {
    for (const child of coordGeomNode.children) {
      if (child.name === "Line") {
        const start = parsePlanPoint(childrenNamed(child, "Start")[0], units.linearFactorMm);
        const end = parsePlanPoint(childrenNamed(child, "End")[0], units.linearFactorMm);
        if (!start || !end) {
          problems.push(`Alignment "${name}": <Line> requires valid <Start> and <End> coordinates.`);
          continue;
        }
        const attrLen = optionalAttrNumber(child, "length");
        const segLen = attrLen !== undefined && attrLen > 0 ? attrLen * units.linearFactorMm : Math.hypot(end.x - start.x, end.y - start.y);
        computedLengthMm += segLen;
        coordGeom.push({ kind: "line", start, end, lengthMm: segLen });
      } else if (child.name === "Curve") {
        const start = parsePlanPoint(childrenNamed(child, "Start")[0], units.linearFactorMm);
        const center = parsePlanPoint(childrenNamed(child, "Center")[0], units.linearFactorMm);
        const end = parsePlanPoint(childrenNamed(child, "End")[0], units.linearFactorMm);
        if (!start || !center || !end) {
          problems.push(`Alignment "${name}": <Curve> requires valid <Start>, <Center>, and <End> coordinates.`);
          continue;
        }
        const rawRot = (child.attrs.rot ?? "ccw").trim().toLowerCase();
        const rot: "cw" | "ccw" = rawRot === "cw" ? "cw" : "ccw";
        const geom = computeCurveSweepAndBulge(start, center, end, rot);
        const attrRadius = optionalAttrNumber(child, "radius");
        const radiusMm = attrRadius !== undefined && attrRadius > 0 ? attrRadius * units.linearFactorMm : geom.radiusMm;
        const attrLen = optionalAttrNumber(child, "length");
        const segLen = attrLen !== undefined && attrLen > 0 ? attrLen * units.linearFactorMm : radiusMm * Math.abs(geom.sweepRad);
        computedLengthMm += segLen;
        coordGeom.push({
          kind: "curve",
          rot,
          radiusMm,
          start,
          center,
          end,
          lengthMm: segLen,
          bulge: geom.bulge,
        });
      } else if (child.name === "Spiral") {
        const start = parsePlanPoint(childrenNamed(child, "Start")[0], units.linearFactorMm);
        const pi = parsePlanPoint(childrenNamed(child, "PI")[0], units.linearFactorMm);
        const end = parsePlanPoint(childrenNamed(child, "End")[0], units.linearFactorMm);
        if (!start || !pi || !end) {
          problems.push(`Alignment "${name}": <Spiral> requires valid <Start>, <PI>, and <End> coordinates.`);
          continue;
        }
        const attrLen = optionalAttrNumber(child, "length");
        const segLen =
          attrLen !== undefined && attrLen > 0
            ? attrLen * units.linearFactorMm
            : Math.hypot(pi.x - start.x, pi.y - start.y) + Math.hypot(end.x - pi.x, end.y - pi.y);
        const rawRot = child.attrs.rot?.trim().toLowerCase();
        const rot: "cw" | "ccw" | undefined = rawRot === "cw" ? "cw" : rawRot === "ccw" ? "ccw" : undefined;
        const spiType = child.attrs.spiType?.trim() || undefined;
        const rs = optionalAttrNumber(child, "radiusStart");
        const re = optionalAttrNumber(child, "radiusEnd");
        computedLengthMm += segLen;
        coordGeom.push({
          kind: "spiral",
          start,
          pi,
          end,
          lengthMm: segLen,
          ...(rot !== undefined ? { rot } : {}),
          ...(spiType !== undefined ? { spiType } : {}),
          ...(rs !== undefined && rs > 0 ? { radiusStartMm: rs * units.linearFactorMm } : {}),
          ...(re !== undefined && re > 0 ? { radiusEndMm: re * units.linearFactorMm } : {}),
        });
      } else {
        notes.push(`Alignment "${name}": skipped unsupported <CoordGeom> child <${child.name}>.`);
      }
    }
  }

  const profiles: LandXmlProfile[] = [];
  for (const profNode of childrenNamed(node, "Profile")) {
    const profName = profNode.attrs.name?.trim() || `${name} Profile`;
    for (const profAlignNode of childrenNamed(profNode, "ProfAlign")) {
      const paName = profAlignNode.attrs.name?.trim() || profName;
      const elements: LandXmlProfileElement[] = [];
      for (const child of profAlignNode.children) {
        if (child.name === "PVI") {
          const [station, elevation] = numbersOf(child.text) ?? [];
          if (station === undefined || elevation === undefined) {
            problems.push(`Alignment "${name}", profile "${paName}": <PVI> expects "station elevation".`);
            continue;
          }
          elements.push({
            kind: "pvi",
            stationMm: station * units.linearFactorMm,
            elevationMm: elevation * units.linearFactorMm,
          });
        } else if (child.name === "ParaCurve") {
          const [station, elevation] = numbersOf(child.text) ?? [];
          const len = optionalAttrNumber(child, "length");
          if (station === undefined || elevation === undefined || len === undefined || !(len > 0)) {
            problems.push(`Alignment "${name}", profile "${paName}": <ParaCurve> requires positive length and "station elevation".`);
            continue;
          }
          elements.push({
            kind: "para_curve",
            stationMm: station * units.linearFactorMm,
            elevationMm: elevation * units.linearFactorMm,
            lengthMm: len * units.linearFactorMm,
          });
        }
      }
      if (elements.length > 0) {
        profiles.push({ name: paName, elements });
      }
    }
  }

  const lengthMm = rawLength !== undefined && rawLength > 0 ? rawLength * units.linearFactorMm : computedLengthMm;
  return {
    name,
    staStartMm,
    lengthMm,
    coordGeom,
    profiles,
  };
}

/**
 * Parse every `<Alignment>` (horizontal `<CoordGeom>` + vertical `<Profile>` / `<ProfAlign>`)
 * inside a LandXML 1.2 document. Never throws.
 */
export function parseLandXmlAlignments(xml: string): LandXmlAlignmentImportResult {
  const problems: string[] = [];
  const notes: string[] = [];
  const text = xml.trim();
  if (text === "") {
    return { alignments: [], linearUnit: "", problems: ["The LandXML file is empty."], notes };
  }

  let root: XmlNode;
  try {
    root = parseXmlSafe(text);
  } catch (err) {
    const message =
      err instanceof LandXmlNetworkReadError
        ? err.message
        : "This isn't a LandXML file. Save the alignment as LandXML 1.2 and import it again.";
    return { alignments: [], linearUnit: "", problems: [message], notes };
  }

  if (root.name !== "LandXML") {
    return {
      alignments: [],
      linearUnit: "",
      problems: [`The top element is <${root.name}>, not <LandXML>.`],
      notes,
    };
  }

  const units = resolveLandXmlUnits(root);
  if (typeof units === "string") {
    return { alignments: [], linearUnit: "", problems: [units], notes };
  }
  notes.push(...units.notes);

  const alignmentGroups = childrenNamed(root, "Alignments");
  if (alignmentGroups.length === 0) {
    return {
      alignments: [],
      linearUnit: units.linearToken,
      problems: ["This LandXML file has no <Alignments> element."],
      notes,
    };
  }

  const alignmentNodes = alignmentGroups.flatMap((g) => childrenNamed(g, "Alignment"));
  if (alignmentNodes.length === 0) {
    return {
      alignments: [],
      linearUnit: units.linearToken,
      problems: ["This LandXML file has no <Alignment> entries."],
      notes,
    };
  }

  const alignments: LandXmlAlignment[] = [];
  for (const [idx, alNode] of alignmentNodes.entries()) {
    const parsed = parseAlignmentNode(alNode, idx, units, problems, notes);
    if (parsed) alignments.push(parsed);
  }

  return { alignments, linearUnit: units.linearToken, problems, notes };
}

/** Convert a parsed `LandXmlProfile` into ascending `ProfilePoint[]`, sampling parabolic vertical curves smoothly. */
function profilePointsOf(profile: LandXmlProfile): ProfilePoint[] {
  const els = profile.elements;
  if (els.length === 0) return [];
  const out: ProfilePoint[] = [];

  for (const [i, cur] of els.entries()) {
    if (cur.kind === "pvi") {
      out.push({ stationMm: cur.stationMm, elevationMm: cur.elevationMm });
      continue;
    }
    const prev = els[i - 1];
    const next = els[i + 1];
    if (!prev || !next || cur.lengthMm <= 0) {
      out.push({ stationMm: cur.stationMm, elevationMm: cur.elevationMm });
      continue;
    }
    const d1 = cur.stationMm - prev.stationMm;
    const d2 = next.stationMm - cur.stationMm;
    if (!(d1 > 0) || !(d2 > 0)) {
      out.push({ stationMm: cur.stationMm, elevationMm: cur.elevationMm });
      continue;
    }
    const g1 = (cur.elevationMm - prev.elevationMm) / d1;
    const g2 = (next.elevationMm - cur.elevationMm) / d2;
    const halfL = cur.lengthMm / 2;
    const bvcSta = cur.stationMm - halfL;
    const bvcElev = cur.elevationMm - g1 * halfL;
    const steps = 8;
    for (let s = 0; s <= steps; s++) {
      const x = (cur.lengthMm * s) / steps;
      const elev = bvcElev + g1 * x + ((g2 - g1) / (2 * cur.lengthMm)) * x * x;
      out.push({ stationMm: bvcSta + x, elevationMm: elev });
    }
  }

  out.sort((a, b) => a.stationMm - b.stationMm);
  const deduped: ProfilePoint[] = [];
  for (const p of out) {
    const last = deduped[deduped.length - 1];
    if (!last || Math.abs(p.stationMm - last.stationMm) > 1e-3) {
      deduped.push(p);
    }
  }
  return deduped;
}

/** Convert a parsed `LandXmlAlignment` into a MutinyBIM kernel `PathPlacement` (compatible with `stationing.ts`). */
export function alignmentToPathPlacement(alignment: LandXmlAlignment, levelId: ElementId): PathPlacement | null {
  const first = alignment.coordGeom[0];
  if (!first) return null;

  const segments: PathSegment[] = [];
  for (const elem of alignment.coordGeom) {
    if (elem.kind === "line") {
      segments.push({ kind: "line", to: elem.end });
    } else if (elem.kind === "curve") {
      segments.push({ kind: "arc", to: elem.end, bulge: elem.bulge });
    } else {
      // Sample spiral via quadratic Bezier through Start -> PI -> End so PathPlacement stays continuous.
      const steps = 8;
      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        const omt = 1 - t;
        segments.push({
          kind: "line",
          to: {
            x: omt * omt * elem.start.x + 2 * omt * t * elem.pi.x + t * t * elem.end.x,
            y: omt * omt * elem.start.y + 2 * omt * t * elem.pi.y + t * t * elem.end.y,
          },
        });
      }
    }
  }

  const firstProfile = alignment.profiles[0];
  const profile = firstProfile ? profilePointsOf(firstProfile) : undefined;
  return {
    kind: "path",
    levelId,
    start: first.start,
    segments,
    ...(alignment.staStartMm !== 0 ? { startStationMm: alignment.staStartMm } : {}),
    ...(profile && profile.length > 0 ? { profile } : {}),
    offsetMm: 0,
    lateral: "center",
  };
}

// ---------------------------------------------------------------------------
// LandXML 1.2 Export
// ---------------------------------------------------------------------------

function fmtNum(value: number, decimals = 6): string {
  const rounded = Number(value.toFixed(decimals));
  return Object.is(rounded, -0) ? "0" : String(rounded);
}

function networkTypeFromSystem(sys: MepSystem): LandXmlNetworkType {
  const k = String(sys.systemKind);
  if (k === CIVIL_STORM_SERVICE) return "storm";
  if (k === "civil.sanitary") return "sanitary";
  if (k === "civil.water") return "water";
  if (k === "civil.fire_water") return "fire_water";
  return mapLandXmlNetworkType(undefined, sys.name, "other").networkType;
}

function landXmlPipeNetTypeOf(type: LandXmlNetworkType): string {
  if (type === "fire_water") return "fire";
  return type;
}

interface ExportPipeChain {
  readonly name: string;
  readonly startPartId: ElementId;
  readonly endPartId: ElementId;
  readonly segments: readonly RunSegment[];
  readonly startInvertMm?: number;
  readonly endInvertMm?: number;
  readonly nominalDiameterMm: number;
  readonly materialId?: string;
  readonly baseMaterial: PipeMaterial;
  readonly manning?: number;
  readonly hazenWilliams?: number;
  readonly lengthMm: number;
}

function finiteVal(values: Readonly<Record<string, ParamValue>> | undefined, key: string): number | undefined {
  const v = values?.[key];
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

function stringVal(values: Readonly<Record<string, ParamValue>> | undefined, key: string): string | undefined {
  const v = values?.[key];
  return typeof v === "string" && v.trim() !== "" ? v.trim() : undefined;
}

/**
 * Walk `run_segment`s belonging to a civil pipe system into structure-to-structure
 * pipe chains (collapsing any intermediate 2-port routing elbows so exported
 * `<Pipe>` entries stay 1:1 with logical utility pipes).
 */
function collectSystemPipeChains(
  elements: Readonly<Record<string, BimElement>>,
  systemId: ElementId,
): readonly ExportPipeChain[] {
  const sysSegments: RunSegment[] = [];
  for (const el of Object.values(elements)) {
    if (el.kind === "run_segment" && el.domain === "pipe" && el.systemId === systemId) {
      sysSegments.push(el);
    }
  }
  const visited = new Set<string>();
  const chains: ExportPipeChain[] = [];

  const traceChain = (startSeg: RunSegment, startEnd: "start" | "end"): ExportPipeChain | null => {
    const startLink = startSeg.links[startEnd];
    if (!startLink) return null;
    const startEl = elements[startLink.elementId];
    if (!startEl || startEl.kind !== "part") return null;

    const ordered: { readonly seg: RunSegment; readonly forward: boolean }[] = [];
    let curSeg: RunSegment = startSeg;
    let enterPort: "start" | "end" = startEnd;

    for (let guardStep = 0; guardStep < 64; guardStep++) {
      if (visited.has(curSeg.id)) return null;
      visited.add(curSeg.id);
      const exitPort: "start" | "end" = enterPort === "start" ? "end" : "start";
      const lastEntry = { seg: curSeg, forward: enterPort === "start" };
      ordered.push(lastEntry);

      const nextLink = curSeg.links[exitPort];
      if (!nextLink) return null;
      const nextEl = elements[nextLink.elementId];
      if (!nextEl) return null;

      if (nextEl.kind === "part") {
        const firstEntry = ordered[0] ?? lastEntry;
        const startInv = finiteVal(firstEntry.seg.values, firstEntry.forward ? START_INVERT_KEY : END_INVERT_KEY);
        const endInv = finiteVal(lastEntry.seg.values, lastEntry.forward ? END_INVERT_KEY : START_INVERT_KEY);
        const nominalDiameterMm =
          firstEntry.seg.size.shape === "pipe"
            ? firstEntry.seg.size.nominalMm
            : firstEntry.seg.size.shape === "round"
              ? firstEntry.seg.size.diameter
              : 381;
        const baseMaterial: PipeMaterial = firstEntry.seg.size.shape === "pipe" ? firstEntry.seg.size.material : "pe";
        const materialId = firstEntry.seg.size.shape === "pipe" ? firstEntry.seg.size.materialId : undefined;
        const manning = finiteVal(firstEntry.seg.values, CIVIL_PARAM.manningN);
        const hazenWilliams = finiteVal(firstEntry.seg.values, HAZEN_WILLIAMS_KEY);
        const storedName = stringVal(firstEntry.seg.values, PIPE_NAME_KEY);
        const lengthMm = Math.hypot(nextEl.position.x - startEl.position.x, nextEl.position.y - startEl.position.y);

        return {
          name: storedName ?? firstEntry.seg.id,
          startPartId: startEl.id,
          endPartId: nextEl.id,
          segments: ordered.map((o) => o.seg),
          ...(startInv !== undefined ? { startInvertMm: startInv } : {}),
          ...(endInv !== undefined ? { endInvertMm: endInv } : {}),
          nominalDiameterMm,
          ...(materialId !== undefined ? { materialId } : {}),
          baseMaterial,
          ...(manning !== undefined ? { manning } : {}),
          ...(hazenWilliams !== undefined ? { hazenWilliams } : {}),
          lengthMm: lengthMm > 0 ? lengthMm : ordered.reduce((acc, o) => acc + Math.hypot(o.seg.end.x - o.seg.start.x, o.seg.end.y - o.seg.start.y), 0),
        };
      }

      if (nextEl.kind === "run_fitting" && nextEl.fittingType === "elbow" && nextEl.ports.length === 2) {
        const otherPort = nextEl.ports.find((p) => p.id !== nextLink.port);
        if (!otherPort?.link) return null;
        const afterEl = elements[otherPort.link.elementId];
        if (!afterEl || afterEl.kind !== "run_segment" || afterEl.systemId !== systemId) return null;
        if (otherPort.link.port !== "start" && otherPort.link.port !== "end") return null;
        curSeg = afterEl;
        enterPort = otherPort.link.port;
        continue;
      }

      return null;
    }
    return null;
  };

  // Prefer starting chains from segment "start" ends that touch a structure part so
  // exported pipe orientation matches the authored start -> end direction.
  for (const seg of sysSegments) {
    if (visited.has(seg.id)) continue;
    const startTarget = seg.links.start ? elements[seg.links.start.elementId] : undefined;
    if (startTarget?.kind === "part") {
      const chain = traceChain(seg, "start");
      if (chain) chains.push(chain);
    }
  }
  for (const seg of sysSegments) {
    if (visited.has(seg.id)) continue;
    const endTarget = seg.links.end ? elements[seg.links.end.elementId] : undefined;
    if (endTarget?.kind === "part") {
      const chain = traceChain(seg, "end");
      if (chain) chains.push(chain);
    }
  }

  return chains;
}

function arcFromBulge(
  p0: Vec2,
  p1: Vec2,
  bulge: number,
): { readonly center: Vec2; readonly radiusMm: number; readonly rot: "cw" | "ccw"; readonly lengthMm: number } {
  const dx = p1.x - p0.x;
  const dy = p1.y - p0.y;
  const chord = Math.hypot(dx, dy);
  const sweep = 4 * Math.atan(bulge);
  const halfChord = chord / 2;
  const cotHalfSweep = (1 - bulge * bulge) / (2 * bulge);
  const mx = (p0.x + p1.x) / 2;
  const my = (p0.y + p1.y) / 2;
  const nx = chord > 1e-9 ? -dy / chord : 0;
  const ny = chord > 1e-9 ? dx / chord : 0;
  const h = halfChord * cotHalfSweep;
  const center: Vec2 = { x: mx + h * nx, y: my + h * ny };
  const radiusMm = Math.abs(Math.sin(Math.abs(sweep) / 2)) > 1e-9 ? chord / (2 * Math.sin(Math.abs(sweep) / 2)) : halfChord;
  return {
    center,
    radiusMm,
    rot: bulge >= 0 ? "ccw" : "cw",
    lengthMm: radiusMm * Math.abs(sweep),
  };
}

/**
 * Export civil utility networks (`mep_system`, civil `part` structures, and
 * `run_segment` pipes) plus optional `<Surfaces>` and `<Alignments>` into a
 * valid LandXML 1.2 document.
 */
export function exportLandXmlPipeNetworks(
  elements: Readonly<Record<string, BimElement>>,
  opts: LandXmlExportOptions = {},
): LandXmlExportResult {
  const linearUnit = opts.linearUnit ?? "foot";
  const diameterUnit = opts.diameterUnit ?? (linearUnit === "meter" ? "millimeter" : "inch");
  const linearFactorMm = LINEAR_UNIT_TO_MM.get(linearUnit)?.factorMm ?? FT_MM;
  const diameterFactorMm = LINEAR_UNIT_TO_MM.get(diameterUnit)?.factorMm ?? IN_MM;
  const includeSurfaces = opts.includeSurfaces ?? true;
  const includeAlignments = opts.includeAlignments ?? true;
  const notes: string[] = [];

  const filterIds = opts.networkIds ? new Set(opts.networkIds) : null;
  const systems: MepSystem[] = [];
  for (const el of Object.values(elements)) {
    if (el.kind !== "mep_system" || el.domain !== "pipe") continue;
    if (filterIds && !filterIds.has(el.id)) continue;
    const isCivil =
      CIVIL_SERVICE_KINDS.has(String(el.systemKind)) ||
      (typeof el.classId === "string" && el.classId.startsWith("civil.")) ||
      filterIds !== null;
    if (isCivil) systems.push(el);
  }
  systems.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));

  const lines: string[] = [];
  lines.push(`<?xml version="1.0" encoding="UTF-8"?>`);
  lines.push(
    `<LandXML xmlns="http://www.landxml.org/schema/LandXML-1.2" version="1.2" date="2026-01-01" time="00:00:00">`,
  );
  if (linearUnit === "meter") {
    lines.push(
      `  <Units><Metric linearUnit="meter" areaUnit="squareMeter" volumeUnit="cubicMeter" diameterUnit="${diameterUnit}" angularUnit="decimal degrees" directionUnit="decimal degrees"/></Units>`,
    );
  } else {
    lines.push(
      `  <Units><Imperial linearUnit="foot" areaUnit="squareFoot" volumeUnit="cubicYard" diameterUnit="${diameterUnit}" angularUnit="decimal degrees" directionUnit="decimal degrees"/></Units>`,
    );
  }
  if (opts.projectName) {
    lines.push(`  <Project name="${escapeXml(opts.projectName)}"/>`);
  }

  let surfaceCount = 0;
  if (includeSurfaces) {
    const { surfaces } = readGradingSurfaces(elements);
    if (surfaces.length > 0) {
      lines.push(`  <Surfaces>`);
      const targetUnit: UnitFor<"length"> = linearUnit === "meter" ? "m" : "ft";
      for (const surf of surfaces) {
        surfaceCount += 1;
        lines.push(`    <Surface name="${escapeXml(surf.name)}">`);
        lines.push(`      <Definition surfType="TIN">`);
        lines.push(`        <Pnts>`);
        for (const p of surf.points) {
          const n = to(p.northing, targetUnit);
          const e = to(p.easting, targetUnit);
          const z = to(p.elevation, targetUnit);
          lines.push(`          <P id="${escapeXml(p.id)}">${fmtNum(n)} ${fmtNum(e)} ${fmtNum(z)}</P>`);
        }
        lines.push(`        </Pnts>`);
        lines.push(`        <Faces>`);
        for (const f of surf.faces) {
          const pa = surf.points[f.a];
          const pb = surf.points[f.b];
          const pc = surf.points[f.c];
          if (!pa || !pb || !pc) continue;
          lines.push(`          <F>${escapeXml(pa.id)} ${escapeXml(pb.id)} ${escapeXml(pc.id)}</F>`);
        }
        lines.push(`        </Faces>`);
        lines.push(`      </Definition>`);
        lines.push(`    </Surface>`);
      }
      lines.push(`  </Surfaces>`);
    }
  }

  let alignmentCount = 0;
  if (includeAlignments) {
    const alignments = Object.values(elements).filter(
      (el): el is Component => el.kind === "component" && el.classId === CIVIL_CLASS.alignment && el.placement?.kind === "path",
    );
    if (alignments.length > 0) {
      lines.push(`  <Alignments>`);
      for (const al of alignments) {
        const path = al.placement;
        if (!path || path.kind !== "path") continue;
        alignmentCount += 1;
        const staStart = (path.startStationMm ?? 0) / linearFactorMm;
        let cur = path.start;
        let totalLenMm = 0;
        const segXml: string[] = [];
        for (const seg of path.segments) {
          if (seg.kind === "line") {
            const lenMm = Math.hypot(seg.to.x - cur.x, seg.to.y - cur.y);
            totalLenMm += lenMm;
            segXml.push(
              `        <Line length="${fmtNum(lenMm / linearFactorMm)}"><Start>${fmtNum(cur.y / linearFactorMm)} ${fmtNum(cur.x / linearFactorMm)}</Start><End>${fmtNum(seg.to.y / linearFactorMm)} ${fmtNum(seg.to.x / linearFactorMm)}</End></Line>`,
            );
          } else {
            const arc = arcFromBulge(cur, seg.to, seg.bulge);
            totalLenMm += arc.lengthMm;
            segXml.push(
              `        <Curve rot="${arc.rot}" radius="${fmtNum(arc.radiusMm / linearFactorMm)}" length="${fmtNum(arc.lengthMm / linearFactorMm)}"><Start>${fmtNum(cur.y / linearFactorMm)} ${fmtNum(cur.x / linearFactorMm)}</Start><Center>${fmtNum(arc.center.y / linearFactorMm)} ${fmtNum(arc.center.x / linearFactorMm)}</Center><End>${fmtNum(seg.to.y / linearFactorMm)} ${fmtNum(seg.to.x / linearFactorMm)}</End></Curve>`,
            );
          }
          cur = seg.to;
        }
        lines.push(
          `    <Alignment name="${escapeXml(al.typeName || al.id)}" staStart="${fmtNum(staStart)}" length="${fmtNum(totalLenMm / linearFactorMm)}">`,
        );
        lines.push(`      <CoordGeom>`);
        lines.push(...segXml);
        lines.push(`      </CoordGeom>`);
        if (path.profile && path.profile.length > 0) {
          lines.push(`      <Profile name="${escapeXml(`${al.typeName || al.id} Profile`)}">`);
          lines.push(`        <ProfAlign name="${escapeXml(`${al.typeName || al.id} FG`)}">`);
          for (const pt of path.profile) {
            lines.push(`          <PVI>${fmtNum(pt.stationMm / linearFactorMm)} ${fmtNum(pt.elevationMm / linearFactorMm)}</PVI>`);
          }
          lines.push(`        </ProfAlign>`);
          lines.push(`      </Profile>`);
        }
        lines.push(`    </Alignment>`);
      }
      lines.push(`  </Alignments>`);
    }
  }

  const exportedNetworks: LandXmlPipeNetwork[] = [];
  let structureCount = 0;
  let pipeCount = 0;

  if (systems.length > 0) {
    lines.push(`  <PipeNetworks>`);
    for (const sys of systems) {
      const netType = networkTypeFromSystem(sys);
      const chains = collectSystemPipeChains(elements, sys.id);

      const partIds = new Set<ElementId>();
      for (const ch of chains) {
        partIds.add(ch.startPartId);
        partIds.add(ch.endPartId);
      }
      // Deduplicate structure names within the network
      const structNameById = new Map<ElementId, string>();
      const usedStructNames = new Set<string>();
      const sortedParts: PartInstance[] = [];
      for (const pid of partIds) {
        const el = elements[pid];
        if (el?.kind === "part") sortedParts.push(el);
      }
      sortedParts.sort((a, b) => (a.mark || a.id).localeCompare(b.mark || b.id));
      for (const p of sortedParts) {
        const base = p.mark?.trim() || p.id;
        let candidate = base;
        let n = 2;
        while (usedStructNames.has(candidate)) {
          candidate = `${base}-${n}`;
          n += 1;
        }
        usedStructNames.add(candidate);
        structNameById.set(p.id, candidate);
      }

      // Deduplicate pipe names within the network
      const pipeNameByChain = new Map<ExportPipeChain, string>();
      const usedPipeNames = new Set<string>();
      for (const ch of chains) {
        const base = ch.name;
        let candidate = base;
        let n = 2;
        while (usedPipeNames.has(candidate)) {
          candidate = `${base}-${n}`;
          n += 1;
        }
        usedPipeNames.add(candidate);
        pipeNameByChain.set(ch, candidate);
      }

      // Collect per-structure inverts from connected chains
      const invertsByPart = new Map<ElementId, LandXmlPipeInvert[]>();
      const pushInv = (partId: ElementId, inv: LandXmlPipeInvert): void => {
        const list = invertsByPart.get(partId);
        if (list) list.push(inv);
        else invertsByPart.set(partId, [inv]);
      };

      const exportedPipes: LandXmlPipe[] = [];
      for (const ch of chains) {
        const pName = pipeNameByChain.get(ch) ?? ch.name;
        const startPart = elements[ch.startPartId];
        const endPart = elements[ch.endPartId];
        const startInvMm = ch.startInvertMm ?? (startPart?.kind === "part" ? finiteVal(startPart.values, CIVIL_PARAM.invertElevation) : undefined);
        const endInvMm = ch.endInvertMm ?? (endPart?.kind === "part" ? finiteVal(endPart.values, CIVIL_PARAM.invertElevation) : undefined);
        if (startInvMm !== undefined) pushInv(ch.startPartId, { elevMm: startInvMm, flowDir: "out", refPipe: pName });
        if (endInvMm !== undefined) pushInv(ch.endPartId, { elevMm: endInvMm, flowDir: "in", refPipe: pName });
        const slope =
          startInvMm !== undefined && endInvMm !== undefined && ch.lengthMm > 0
            ? (startInvMm - endInvMm) / ch.lengthMm
            : undefined;
        const matLabel = formatLandXmlPipeMaterial(ch.materialId, ch.baseMaterial);
        const matMapped = mapLandXmlPipeMaterial(matLabel, netType);
        exportedPipes.push({
          name: pName,
          refStart: structNameById.get(ch.startPartId) ?? ch.startPartId,
          refEnd: structNameById.get(ch.endPartId) ?? ch.endPartId,
          lengthMm: ch.lengthMm,
          ...(slope !== undefined ? { slope } : {}),
          shape: { kind: "circular", diameterMm: ch.nominalDiameterMm },
          nominalDiameterMm: ch.nominalDiameterMm,
          rawMaterial: matLabel,
          materialId: ch.materialId ?? matMapped.materialId,
          baseMaterial: ch.baseMaterial,
          ...(ch.manning !== undefined ? { manning: ch.manning } : {}),
          ...(ch.hazenWilliams !== undefined ? { hazenWilliams: ch.hazenWilliams } : {}),
          ...(startInvMm !== undefined ? { startInvertMm: startInvMm } : {}),
          ...(endInvMm !== undefined ? { endInvertMm: endInvMm } : {}),
        });
      }

      const exportedStructs: LandXmlStructure[] = [];
      lines.push(
        `    <PipeNetwork name="${escapeXml(sys.name)}" pipeNetType="${escapeXml(landXmlPipeNetTypeOf(netType))}">`,
      );
      lines.push(`      <Structs>`);
      for (const p of sortedParts) {
        structureCount += 1;
        const stName = structNameById.get(p.id) ?? p.id;
        const classId = p.classId ?? (netType === "sanitary" ? "civil.sanitary_manhole" : CIVIL_CLASS.manhole);
        const desc = stringVal(p.values, STRUCTURE_DESC_KEY) ?? STRUCTURE_CLASS_LABELS[classId] ?? "Manhole";
        const rimMm = finiteVal(p.values, CIVIL_PARAM.rimElevation);
        const invMm = finiteVal(p.values, CIVIL_PARAM.invertElevation);
        const sumpMm = finiteVal(p.values, STRUCTURE_SUMP_KEY) ?? invMm;
        const widthMm = finiteVal(p.values, STRUCTURE_WIDTH_KEY);
        const lengthMm = finiteVal(p.values, STRUCTURE_LENGTH_KEY);
        const shape: LandXmlStructShape = widthMm !== undefined && lengthMm !== undefined
          ? { kind: "rectangular", widthMm, lengthMm }
          : { kind: "circular", diameterMm: finiteVal(p.values, STRUCTURE_DIAMETER_KEY) ?? 1219.2 };
        const invs = invertsByPart.get(p.id) ?? [];

        const attrs: string[] = [`name="${escapeXml(stName)}"`, `desc="${escapeXml(desc)}"`];
        if (rimMm !== undefined) attrs.push(`elevRim="${fmtNum(rimMm / linearFactorMm)}"`);
        if (sumpMm !== undefined) attrs.push(`elevSump="${fmtNum(sumpMm / linearFactorMm)}"`);
        lines.push(`        <Struct ${attrs.join(" ")}>`);
        lines.push(`          <Center>${fmtNum(p.position.y / linearFactorMm)} ${fmtNum(p.position.x / linearFactorMm)}</Center>`);
        for (const inv of invs) {
          lines.push(
            `          <Invert elev="${fmtNum(inv.elevMm / linearFactorMm)}" flowDir="${inv.flowDir === "unknown" ? "in" : inv.flowDir}" refPipe="${escapeXml(inv.refPipe)}"/>`,
          );
        }
        lines.push(shape.kind === "rectangular"
          ? `          <RectStruct width="${fmtNum(shape.widthMm / diameterFactorMm)}" length="${fmtNum(shape.lengthMm / diameterFactorMm)}"/>`
          : `          <CircStruct diameter="${fmtNum(shape.diameterMm / diameterFactorMm)}"/>`);
        lines.push(`        </Struct>`);

        exportedStructs.push({
          name: stName,
          desc,
          classId,
          xMm: p.position.x,
          yMm: p.position.y,
          ...(rimMm !== undefined ? { elevRimMm: rimMm } : {}),
          ...(sumpMm !== undefined ? { elevSumpMm: sumpMm } : {}),
          ...(invMm !== undefined ? { invertMm: invMm } : {}),
          shape,
          inverts: invs,
        });
      }
      lines.push(`      </Structs>`);

      lines.push(`      <Pipes>`);
      for (const ep of exportedPipes) {
        pipeCount += 1;
        const pipeAttrs: string[] = [
          `name="${escapeXml(ep.name)}"`,
          `refStart="${escapeXml(ep.refStart)}"`,
          `refEnd="${escapeXml(ep.refEnd)}"`,
          `length="${fmtNum(ep.lengthMm / linearFactorMm)}"`,
        ];
        if (ep.slope !== undefined) pipeAttrs.push(`slope="${fmtNum(ep.slope, 6)}"`);
        const circAttrs: string[] = [
          `diameter="${fmtNum(ep.nominalDiameterMm / diameterFactorMm)}"`,
          `material="${escapeXml(ep.rawMaterial ?? formatLandXmlPipeMaterial(ep.materialId, ep.baseMaterial))}"`,
        ];
        if (ep.manning !== undefined) circAttrs.push(`manning="${fmtNum(ep.manning, 4)}"`);
        if (ep.hazenWilliams !== undefined) circAttrs.push(`hazenWilliams="${fmtNum(ep.hazenWilliams, 2)}"`);
        lines.push(`        <Pipe ${pipeAttrs.join(" ")}>`);
        lines.push(`          <CircPipe ${circAttrs.join(" ")}/>`);
        lines.push(`        </Pipe>`);
      }
      lines.push(`      </Pipes>`);
      lines.push(`    </PipeNetwork>`);

      exportedNetworks.push({
        name: sys.name,
        pipeNetType: landXmlPipeNetTypeOf(netType),
        networkType: netType,
        serviceKind: String(sys.systemKind),
        systemClassId: sys.classId ?? SYSTEM_CLASS_BY_TYPE[netType],
        structures: exportedStructs,
        pipes: exportedPipes,
      });
    }
    lines.push(`  </PipeNetworks>`);
  }

  lines.push(`</LandXML>`);
  const quantities = computePipeNetworkQuantities(exportedNetworks);
  return {
    xml: lines.join("\n"),
    networkCount: exportedNetworks.length,
    structureCount,
    pipeCount,
    surfaceCount,
    alignmentCount,
    quantities,
    notes,
  };
}

// ---------------------------------------------------------------------------
// Pack Command: civil.import_landxml_pipe_networks
// ---------------------------------------------------------------------------

export const IMPORT_LANDXML_PIPE_NETWORKS = "civil.import_landxml_pipe_networks";

export const importLandXmlPipeNetworksSchema = z
  .object({
    type: z.literal(IMPORT_LANDXML_PIPE_NETWORKS),
    landXml: z.string().trim().min(1).max(5_000_000),
    levelId: z.string().trim().min(1).max(120).optional(),
    idPrefix: z.string().trim().min(1).max(64).optional(),
    includeAlignments: z.boolean().optional(),
  })
  .strict();

export type ImportLandXmlPipeNetworksCommand = z.output<typeof importLandXmlPipeNetworksSchema>;

declare module "@permitzip/bim-kernel/commands" {
  interface PackCommandTypes { [IMPORT_LANDXML_PIPE_NETWORKS]: ImportLandXmlPipeNetworksCommand }
}

function slug(text: string): string {
  const s = text
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 36);
  return s || "item";
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000 || 0;
}

function uniqueId(working: Readonly<Record<string, BimElement>>, base: string): ElementId {
  if (!working[base]) return asElementId(base);
  let n = 2;
  while (working[`${base}-${n}`]) n += 1;
  return asElementId(`${base}-${n}`);
}

interface ReachPort {
  readonly centre: RunPoint;
  readonly opposite: RunPoint;
  readonly diameter: number;
  readonly direction: "in" | "out";
}

/** Vertical control plate at the outlet face. Horizontal slices approximate
 * the circular bore since part extrusions run along Z. */
function outletPlate(port: ReachPort, bottom: number, bore: number, shape: LandXmlStructShape): PartPrimitive[] {
  const dx = port.opposite.x - port.centre.x;
  const dy = port.opposite.y - port.centre.y;
  const length = Math.hypot(dx, dy);
  if (!length) return [];
  const ux = dx / length, uy = dy / length;
  const face = shape.kind === "circular" ? shape.diameterMm / 2
    : Math.min(shape.widthMm / Math.abs(ux), shape.lengthMm / Math.abs(uy)) / 2;
  const half = port.diameter / 2 + 25;
  const r = bore / 2;
  const z = port.centre.z - bottom + face * (port.opposite.z - port.centre.z) / length;
  const point = (s: number, t: number): [number, number] => [s * ux - t * uy, s * uy + t * ux];
  const strip = (a: number, b: number, start: number, height: number): PartPrimitive => ({
    kind: "extrusion", z: z + start, height,
    profile: [point(face, a), point(face + 10, a), point(face + 10, b), point(face, b)],
  });
  const result = [strip(-half, half, -half, half - r), strip(-half, half, r, half - r)];
  const step = bore / 12;
  for (let i = 0; i < 12; i++) {
    const low = -r + i * step;
    const edge = Math.sqrt(r ** 2 - (low + step / 2) ** 2);
    result.push(strip(-half, -edge, low, step), strip(edge, half, low, step));
  }
  return result;
}

function buildStructurePartType(
  classId: string,
  serviceKind: string,
  portCount: number,
  shape: LandXmlStructShape | undefined,
  ports: readonly ReachPort[],
  bottom: number,
  height: number,
  structure: LandXmlStructure,
): PartTypeDefinition {
  const familyName = STRUCTURE_CLASS_LABELS[classId] ?? "Utility structure";
  const count = Math.max(1, portCount);
  const connectors = Array.from({ length: count }, (_, idx) => {
    const port = ports[idx];
    if (port) {
      const d = unitDir3(port.centre, port.opposite);
      return {
        id: `c${idx + 1}`, label: `${port.direction} ${idx + 1}`, domain: "pipe", systemKind: serviceKind,
        position: [0, 0, round3(port.centre.z - bottom)], direction: [d.x, d.y, d.z],
        shape: "round", diameter: port.diameter, flowDirection: port.direction,
      };
    }
    return {
      id: `c${idx + 1}`,
      label: `Port ${idx + 1}`,
      domain: "pipe",
      systemKind: serviceKind,
      position: [0, 0, DEFAULT_PIPE_Z_MM] as [number, number, number],
      direction: [1, 0, 0] as [number, number, number],
      shape: "none" as const,
      flowDirection: "bidirectional" as const,
    };
  });

  const body =
    shape?.kind === "rectangular"
      ? {
          geometry: [
            {
              kind: "box" as const,
              center: [0, 0, height / 2] as [number, number, number],
              size: [shape.widthMm, shape.lengthMm, height] as [number, number, number],
            },
          ],
          symbol: [
            {
              kind: "rect" as const,
              center: [0, 0] as [number, number],
              size: [shape.widthMm, shape.lengthMm] as [number, number],
            },
          ],
        }
      : (() => {
          const radius = (shape?.kind === "circular" ? shape.diameterMm : 1219.2) / 2;
          return {
            geometry: [
              {
                kind: "cylinder" as const,
                center: [0, 0, height / 2] as [number, number, number],
                radius,
                height,
                axis: "z" as const,
              },
            ],
            symbol: [{ kind: "circle" as const, center: [0, 0] as [number, number], radius }],
          };
        })();

  const outlet = ports.find(p => p.direction === "out");
  const plate = outlet && shape && structure.orificeDiameterMm
    ? outletPlate(outlet, bottom, structure.orificeDiameterMm, shape) : [];
  return partTypeDefinitionSchema.parse({
    familyName,
    typeName: `${structure.structureKind ?? familyName} (${count}-port)`,
    category: "pipe_accessory",
    typeParams: [],
    typeValues: {},
    instanceParams: [],
    connectors,
    ...body,
    geometry: [...body.geometry, ...plate],
    tagFields: [],
    source: { kind: "builtin" as const, libraryVersion: "civil-0.1.0" },
  });
}

function isOn45Step(dx: number, dy: number): boolean {
  const deg = (((Math.atan2(dy, dx) * 180) / Math.PI) + 360) % 360;
  const off = deg % 45;
  return off < 0.01 || off > 45 - 0.01;
}

function unitDir3(from: RunPoint, toPt: RunPoint): RunPoint {
  const dx = toPt.x - from.x;
  const dy = toPt.y - from.y;
  const dz = toPt.z - from.z;
  const l = Math.hypot(dx, dy, dz);
  if (l < 1e-9) return { x: 1, y: 0, z: 0 };
  return {
    x: Math.round((dx / l) * 1e6) / 1e6,
    y: Math.round((dy / l) * 1e6) / 1e6,
    z: Math.round((dz / l) * 1e6) / 1e6,
  };
}

/**
 * Compute intermediate plan corner(s) when a LandXML pipe runs at an off-45°
 * angle so every emitted `run_segment` satisfies the kernel's 45°/90° pipe
 * heading validation while keeping structure coordinates exact.
 */
function routePipeWaypoints(
  start: RunPoint,
  end: RunPoint,
  minStraightMm: number,
): readonly { readonly point: RunPoint; readonly angleDeg: 45 | 90 }[] {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  if (isOn45Step(dx, dy)) return [];

  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  const sx = Math.sign(dx);
  const sy = Math.sign(dy);
  const minLeg = Math.max(minStraightMm + 5, 160);

  // Prefer a single 45° elbow (shortest path: 45° diagonal leg + cardinal leg).
  const diag = Math.min(ax, ay);
  const diagLen = diag * Math.SQRT2;
  const rem = Math.abs(ax - ay);
  if (diagLen >= minLeg && rem >= minLeg) {
    const mid: RunPoint = { x: round3(start.x + sx * diag), y: round3(start.y + sy * diag), z: start.z };
    return [{ point: mid, angleDeg: 45 }];
  }

  // Fallback to a single 90° elbow when both cardinal projections exceed minStraightMm.
  if (ax >= minLeg && ay >= minLeg) {
    const mid: RunPoint = { x: end.x, y: start.y, z: start.z };
    return [{ point: mid, angleDeg: 90 }];
  }

  // Tiny lateral offset (< minLeg): 45° out-and-back dogleg so all legs stay >= minLeg and exact endpoints hold.
  if (ax >= ay) {
    const s = Math.max(minLeg, ay + minLeg);
    const p1: RunPoint = { x: round3(start.x + sx * s), y: round3(start.y + (sy || 1) * s), z: start.z };
    const back = s - ay;
    const p2: RunPoint = { x: round3(p1.x + sx * back), y: end.y, z: start.z };
    return [
      { point: p1, angleDeg: 90 },
      { point: p2, angleDeg: 45 },
    ];
  }
  const s = Math.max(minLeg, ax + minLeg);
  const p1: RunPoint = { x: round3(start.x + (sx || 1) * s), y: round3(start.y + sy * s), z: start.z };
  const back = s - ax;
  const p2: RunPoint = { x: end.x, y: round3(p1.y + sy * back), z: start.z };
  return [
    { point: p1, angleDeg: 90 },
    { point: p2, angleDeg: 45 },
  ];
}

function executeImportPipeNetworks(model: ModelState, command: PackCommand): ExecuteResult {
  const parsedCmd = importLandXmlPipeNetworksSchema.safeParse(command);
  if (!parsedCmd.success) {
    refuse("invalid_value", `Invalid LandXML pipe network import command: ${parsedCmd.error.issues.map((i) => i.message).join("; ")}`);
  }
  const data = parsedCmd.data;
  const imported = parseLandXmlPipeNetworks(data.landXml);
  if (imported.problems.length > 0) {
    refuse("invalid_value", [...imported.problems, ...imported.notes].join(" "));
  }

  return writePipeNetworks(model, data, imported.networks, imported.notes);
}

/** Native placement shared by the authored design and exchange paths. */
export function writePipeNetworks(
  model: ModelState,
  data: { levelId?: string; idPrefix?: string; includeAlignments?: boolean; landXml?: string },
  networks: readonly LandXmlPipeNetwork[],
  notes: readonly string[],
): ExecuteResult {
  const reader = new TrackedReader(model);
  const working = draftElements(model.elements);
  const touched: ElementId[] = [];
  const prefix = data.idPrefix ? `${slug(data.idPrefix)}-` : "";

  // Resolve or create the hosting site level so part & run_segment validation succeeds even on an empty model.
  let levelId: ElementId;
  let levelName: string;
  if (data.levelId) {
    const existing = working[data.levelId];
    if (existing && existing.kind !== "level") {
      refuse("invalid_value", `Element "${data.levelId}" is a ${existing.kind}, not a level.`, [asElementId(data.levelId)]);
    }
    levelId = asElementId(data.levelId);
    if (existing?.kind === "level") {
      levelName = existing.name;
    } else {
      levelName = data.levelId;
      const lvl: Level = {
        id: levelId,
        kind: "level",
        version: 0,
        authoredRev: {},
        name: levelName,
        elevationMm: 0,
      };
      working[levelId] = lvl;
      touched.push(levelId);
    }
  } else {
    const existingLevels = elementsOfKind(model.elements, "level");
    const chosen = existingLevels.find((l) => l.name.toLowerCase() === "site") ?? existingLevels[0];
    if (chosen) {
      levelId = chosen.id;
      levelName = chosen.name;
    } else {
      levelId = uniqueId(working, "lvl-site");
      levelName = "Site";
      const lvl: Level = {
        id: levelId,
        kind: "level",
        version: 0,
        authoredRev: {},
        name: levelName,
        elevationMm: 0,
      };
      working[levelId] = lvl;
      touched.push(levelId);
    }
  }

  const partition = { level: levelName, zone: "Z1", discipline: "civil" } as const;
  const summaryNotes: string[] = [];

  const host = reader.find(levelId) ?? working[levelId];
  const datum = host?.kind === "level" ? host.elevationMm : 0;
  for (const net of networks) {
    const systemId = uniqueId(working, `${prefix}sys-${slug(net.name)}`);
    const mepSystem: MepSystem = {
      id: systemId,
      kind: "mep_system",
      version: 0,
      authoredRev: {},
      partition,
      name: net.name,
      systemKind: net.serviceKind,
      domain: "pipe",
      classId: net.systemClassId,
      values: net.networkType === "storm" ? { [CIVIL_PARAM.minSlope]: 0.5 } : {},
    };
    working[systemId] = mepSystem;
    touched.push(systemId);

    const direct = net.networkType !== "other";
    const structByName = new Map(net.structures.map((s) => [s.name, s] as const));
    const ports = new Map<string, ReachPort[]>();
    const endpoints = new Map<LandXmlPipe, [RunPoint, RunPoint]>();
    // Count how many pipe ends connect to each structure so its part_type carries the exact needed ports.
    const portCountByStruct = new Map<string, number>();
    for (const pipe of net.pipes) {
      const a = structByName.get(pipe.refStart);
      const b = structByName.get(pipe.refEnd);
      if (!a || !b) refuse("invalid_value", "Each pipe needs two known structures.");
      const diameter = round3(pipe.nominalDiameterMm);
      const endpoint = (st: LandXmlStructure, invert?: number) => ({
        x: round3(st.xMm), y: round3(st.yMm),
        z: direct && invert !== undefined ? round3(invert + diameter / 2 - datum) : DEFAULT_PIPE_Z_MM,
      });
      const start = endpoint(a, pipe.startInvertMm ?? pipe.endInvertMm);
      const end = endpoint(b, pipe.endInvertMm ?? pipe.startInvertMm);
      if (Math.abs(end.z - start.z) > Math.hypot(end.x - start.x, end.y - start.y) * MAX_PITCH_IN_PER_FT / 12 + 0.001) {
        refuse("invalid_value", `Pipe "${pipe.name}" exceeds the maximum supported pitch.`);
      }
      endpoints.set(pipe, [start, end]);
      if (direct) {
        const add = (name: string, port: ReachPort) => {
          const list = ports.get(name) ?? [];
          list.push(port);
          ports.set(name, list);
        };
        add(a.name, { centre: start, opposite: end, diameter, direction: "out" });
        add(b.name, { centre: end, opposite: start, diameter, direction: "in" });
      }
      portCountByStruct.set(pipe.refStart, (portCountByStruct.get(pipe.refStart) ?? 0) + 1);
      portCountByStruct.set(pipe.refEnd, (portCountByStruct.get(pipe.refEnd) ?? 0) + 1);
    }

    const partIdByStructName = new Map<string, ElementId>();
    const partLinksById = new Map<ElementId, Record<string, PortRef>>();
    const nextPortIdxById = new Map<ElementId, number>();

    for (const st of net.structures) {
      const neededPorts = Math.max(1, portCountByStruct.get(st.name) ?? 0);
      const shapeTag =
        st.shape?.kind === "rectangular"
          ? `rect-${Math.round(st.shape.widthMm)}x${Math.round(st.shape.lengthMm)}`
          : `circ-${Math.round(st.shape?.kind === "circular" ? st.shape.diameterMm : 1219)}`;
      const defaultTypeId = asElementId(`pt-landxml-${slug(st.classId)}-${slug(net.serviceKind)}-${shapeTag}-p${neededPorts}`);

      const connections = ports.get(st.name) ?? [];
      const bottom = connections.length ? Math.min(...connections.map(p => p.centre.z - p.diameter / 2), (st.elevSumpMm ?? Infinity) - datum) : 0;
      const height = st.elevRimMm !== undefined && st.elevRimMm - datum > bottom ? st.elevRimMm - datum - bottom : 2400;
      const typeId = direct ? uniqueId(working, `${prefix}pt-${slug(net.name)}-${slug(st.name)}`) : defaultTypeId;
      const existingType = working[typeId];
      if (!existingType) {
        const partType: PartTypeElement = {
          id: typeId,
          kind: "part_type",
          version: 0,
          authoredRev: {},
          definition: buildStructurePartType(st.classId, net.serviceKind, neededPorts, st.shape, connections, bottom, height, st),
        };
        working[typeId] = partType;
        touched.push(typeId);
      } else if (existingType.kind !== "part_type") {
        refuse("invalid_value", `Element "${typeId}" exists and is not a part_type.`, [typeId]);
      }

      const partId = uniqueId(working, `${prefix}st-${slug(net.name)}-${slug(st.name)}`);
      const values: Record<string, ParamValue> = {};
      if (st.elevRimMm !== undefined) values[CIVIL_PARAM.rimElevation] = round3(st.elevRimMm);
      if (st.invertMm !== undefined) values[CIVIL_PARAM.invertElevation] = round3(st.invertMm);
      if (st.shape?.kind === "circular") values[STRUCTURE_DIAMETER_KEY] = round3(st.shape.diameterMm);
      if (st.shape?.kind === "rectangular") {
        values[STRUCTURE_WIDTH_KEY] = round3(st.shape.widthMm);
        values[STRUCTURE_LENGTH_KEY] = round3(st.shape.lengthMm);
      }
      if (st.structureKind) values["civil.structure_kind"] = st.structureKind;
      if (st.elevSumpMm !== undefined) values[STRUCTURE_SUMP_KEY] = st.elevSumpMm;
      if (st.orificeDiameterMm !== undefined) values["civil.orifice_diameter_mm"] = st.orificeDiameterMm;
      if (st.structureKind === "chamber" && st.shape?.kind === "rectangular") {
        values["civil.storage_m3"] = round3(st.shape.widthMm * st.shape.lengthMm * height / 1e9);
      }
      if (st.desc) values[STRUCTURE_DESC_KEY] = st.desc.slice(0, 400);

      const links: Record<string, PortRef> = {};
      const part: PartInstance = {
        id: partId,
        kind: "part",
        version: 0,
        authoredRev: {},
        partition,
        typeId,
        levelId,
        position: { x: round3(st.xMm), y: round3(st.yMm) },
        offsetMm: bottom,
        rotationDeg: 0,
        mark: st.name,
        classId: st.classId,
        values,
        links,
      };
      working[partId] = part;
      touched.push(partId);
      partIdByStructName.set(st.name, partId);
      partLinksById.set(partId, links);
      nextPortIdxById.set(partId, 1);
    }

    for (const pipe of net.pipes) {
      const startPartId = partIdByStructName.get(pipe.refStart);
      const endPartId = partIdByStructName.get(pipe.refEnd);
      const startStruct = structByName.get(pipe.refStart);
      const endStruct = structByName.get(pipe.refEnd);
      if (!startPartId || !endPartId || !startStruct || !endStruct) continue;

      const ends = endpoints.get(pipe);
      if (!ends) continue;
      const [pStart, pEnd] = ends;
      const planDist = Math.hypot(pEnd.x - pStart.x, pEnd.y - pStart.y);
      if (planDist < model.settings.minStraightMm) {
        const displayUnits = unitSystemOf(model);
        refuse(
          "min_straight_length",
          `Pipe "${pipe.name}" between "${pipe.refStart}" and "${pipe.refEnd}" is ${lengthText(planDist, displayUnits)} long, shorter than the minimum straight length (${lengthText(model.settings.minStraightMm, displayUnits)}).`,
          [startPartId, endPartId],
        );
      }

      const startPortIdx = nextPortIdxById.get(startPartId) ?? 1;
      nextPortIdxById.set(startPartId, startPortIdx + 1);
      const startPortId = `c${startPortIdx}`;

      const endPortIdx = nextPortIdxById.get(endPartId) ?? 1;
      nextPortIdxById.set(endPartId, endPortIdx + 1);
      const endPortId = `c${endPortIdx}`;

      const size = {
        shape: "pipe" as const,
        nominalMm: round3(pipe.nominalDiameterMm),
        material: pipe.baseMaterial,
        materialId: pipe.materialId,
      };

      const waypoints = direct ? [] : routePipeWaypoints(pStart, pEnd, model.settings.minStraightMm);
      // One leg between each two points of the route, and an elbow where two legs meet.
      const legs: { readonly id: ElementId; readonly start: RunPoint; readonly end: RunPoint; readonly lengthMm: number }[] = [];
      let legStart: RunPoint = pStart;
      for (const [k, legEnd] of [...waypoints.map((w) => w.point), pEnd].entries()) {
        legs.push({
          id: uniqueId(working, `${prefix}pipe-${slug(net.name)}-${slug(pipe.name)}${waypoints.length > 0 ? `-s${k + 1}` : ""}`),
          start: legStart,
          end: legEnd,
          lengthMm: Math.hypot(legEnd.x - legStart.x, legEnd.y - legStart.y),
        });
        legStart = legEnd;
      }
      const elbows = waypoints.map((wp, k) => ({ wp, id: uniqueId(working, `${prefix}elb-${slug(net.name)}-${slug(pipe.name)}-${k + 1}`) }));
      const totalLegLen = legs.reduce((acc, leg) => acc + leg.lengthMm, 0);

      let accLen = 0;
      for (const [k, { id: segId, start: segStart, end: segEnd, lengthMm: legLen }] of legs.entries()) {
        const fracStart = totalLegLen > 0 ? accLen / totalLegLen : 0;
        const fracEnd = totalLegLen > 0 ? (accLen + legLen) / totalLegLen : 1;
        accLen += legLen;

        const segValues: Record<string, ParamValue> = {
          [PIPE_NAME_KEY]: pipe.name,
        };
        if (pipe.startInvertMm !== undefined && pipe.endInvertMm !== undefined) {
          segValues[START_INVERT_KEY] = round3(pipe.startInvertMm + fracStart * (pipe.endInvertMm - pipe.startInvertMm));
          segValues[END_INVERT_KEY] = round3(pipe.startInvertMm + fracEnd * (pipe.endInvertMm - pipe.startInvertMm));
        } else {
          if (k === 0 && pipe.startInvertMm !== undefined) segValues[START_INVERT_KEY] = round3(pipe.startInvertMm);
          if (k === legs.length - 1 && pipe.endInvertMm !== undefined) segValues[END_INVERT_KEY] = round3(pipe.endInvertMm);
        }
        if (pipe.manning !== undefined) segValues[CIVIL_PARAM.manningN] = pipe.manning;
        if (pipe.hazenWilliams !== undefined) segValues[HAZEN_WILLIAMS_KEY] = pipe.hazenWilliams;

        const elbowBefore = elbows[k - 1];
        const elbowAfter = elbows[k];
        const startLink: PortRef =
          elbowBefore ? { elementId: elbowBefore.id, port: "p1" } : { elementId: startPartId, port: startPortId };
        const endLink: PortRef =
          elbowAfter ? { elementId: elbowAfter.id, port: "p0" } : { elementId: endPartId, port: endPortId };

        const seg: RunSegment = {
          id: segId,
          kind: "run_segment",
          version: 0,
          authoredRev: {},
          partition,
          domain: "pipe",
          systemId,
          levelId,
          start: segStart,
          end: segEnd,
          size,
          links: { start: startLink, end: endLink },
          branches: [],
          flow: 0,
          values: segValues,
        };
        working[segId] = seg;
        touched.push(segId);
      }

      for (const [k, { wp, id: elbowId }] of elbows.entries()) {
        const before = legs[k];
        const after = legs[k + 1];
        if (!before || !after) throw new Error(`Pipe "${pipe.name}" has an elbow with no pipe on one side.`);
        const dirBack = unitDir3(wp.point, before.start);
        const dirFwd = unitDir3(wp.point, after.end);
        const fitting: RunFitting = {
          id: elbowId,
          kind: "run_fitting",
          version: 0,
          authoredRev: {},
          partition,
          fittingType: "elbow",
          label: `${wp.angleDeg}° elbow`,
          domain: "pipe",
          systemId,
          levelId,
          position: wp.point,
          angleDeg: wp.angleDeg,
          ports: [
            { id: "p0", position: wp.point, direction: dirBack, size, link: { elementId: before.id, port: "end" } },
            { id: "p1", position: wp.point, direction: dirFwd, size, link: { elementId: after.id, port: "start" } },
          ],
        };
        working[elbowId] = fitting;
        touched.push(elbowId);
      }

      const startLinks = partLinksById.get(startPartId);
      const endLinks = partLinksById.get(endPartId);
      const firstLeg = legs[0];
      const lastLeg = legs.at(-1);
      if (startLinks && firstLeg) startLinks[startPortId] = { elementId: firstLeg.id, port: "start" };
      if (endLinks && lastLeg) endLinks[endPortId] = { elementId: lastLeg.id, port: "end" };
    }
  }

  // Optional Alignment import into `component` elements carrying `classId: "civil.alignment"` + `PathPlacement`.
  let importedAlignmentCount = 0;
  if (data.includeAlignments === true && data.landXml) {
    const alResult = parseLandXmlAlignments(data.landXml);
    if (alResult.problems.length > 0 && !alResult.problems.every((p) => p.includes("no <Alignments>"))) {
      refuse("invalid_value", alResult.problems.join(" "));
    }
    for (const al of alResult.alignments) {
      const placement = alignmentToPathPlacement(al, levelId);
      if (!placement) continue;
      const alId = uniqueId(working, `${prefix}align-${slug(al.name)}`);
      const comp: Component = {
        id: alId,
        kind: "component",
        version: 0,
        authoredRev: {},
        partition,
        category: "alignment",
        typeName: al.name,
        position: placement.start,
        size: { x: Math.max(1000, al.lengthMm), y: 1000 },
        rotationDeg: 0,
        classId: CIVIL_CLASS.alignment,
        placement,
      };
      working[alId] = comp;
      touched.push(alId);
      importedAlignmentCount += 1;
    }
  }

  // Build concise human-readable summary with network names, structure counts, and pipe LF by size & material.
  const q = computePipeNetworkQuantities(networks);
  const netNames = networks.map((n) => `${n.name} (${n.networkType}: ${n.structures.length} structures, ${n.pipes.length} pipes)`).join(", ");
  summaryNotes.push(`${data.landXml ? "Imported" : "Created"} ${networks.length} ${data.landXml ? "LandXML " : ""}pipe ${networks.length === 1 ? "network" : "networks"}: ${netNames}.`);
  for (const row of q.pipesBySizeAndMaterial) {
    summaryNotes.push(
      `${row.networkName}: ${row.diameterIn}" ${row.material} — ${row.count} ${row.count === 1 ? "pipe" : "pipes"}, ${row.totalLengthFt.toFixed(1)} LF.`,
    );
  }
  if (importedAlignmentCount > 0) {
    summaryNotes.push(`Imported ${importedAlignmentCount} ${importedAlignmentCount === 1 ? "alignment" : "alignments"}.`);
  }
  summaryNotes.push(...notes);

  return finish(reader, working, touched, [], () => [], {
    summary: summaryNotes,
  });
}

/** Pack command definition for `civil.import_landxml_pipe_networks`. */
export const IMPORT_LANDXML_PIPE_NETWORKS_COMMAND: PackCommandDef = {
  type: IMPORT_LANDXML_PIPE_NETWORKS,
  schema: importLandXmlPipeNetworksSchema,
  execute(model, command) {
    return guard(() => executeImportPipeNetworks(model, command));
  },
};
