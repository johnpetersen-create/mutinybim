// SPDX-License-Identifier: Apache-2.0
import {
  isLiveElement,
  type BimElement,
  type BuiltinPartTypeRow,
  type LibraryEntry,
  type ModelState,
  type ParamValue,
  type PartInstance,
  type PartTypeDefinition,
  type PartTypeElement,
} from "@permitzip/bim-kernel";
import { measureIn, qty, to } from "@permitzip/bim-units";
import {
  FIRE_SPRINKLER_DEFAULT_BASIS,
  FIRE_SPRINKLER_PACK_VERSION,
  FIRE_SPRINKLER_PARAM,
  FIRE_SPRINKLER_SERVICE,
  SPRINKLER_COVERAGE_TYPES,
  SPRINKLER_HEAD_TYPES,
  SPRINKLER_RESPONSE_TYPES,
  SPRINKLER_TEMPERATURE_CLASSES,
  type FireSprinklerServiceId,
  type SprinklerCoverageType,
  type SprinklerHeadType,
  type SprinklerResponseType,
  type SprinklerTemperatureClass,
} from "./ids";
import { MIN_OPERATING_PRESSURE_PSI, sprinklerDischarge, temperatureClassFromF } from "./nfpa13";

/** PartType parameter names (kernel requires lower_snake_case without dots on `PartTypeDefinition.typeParams`). */
export const SPRINKLER_TYPE_PARAM = {
  deviceKind: "fp_device_kind",
  kFactorLegacy: "fp_k_gpm_sqrt_psi",
  minPressureLegacy: "fp_min_psi",
  headType: "fp_head_type",
  temperatureRatingF: "fp_temperature_rating_f",
  temperatureClass: "fp_temperature_class",
  responseType: "fp_response_type",
  coverageType: "fp_coverage_type",
  listedMaxAreaFt2: "fp_listed_max_area_ft2",
  listedMaxSpacingFt: "fp_listed_max_spacing_ft",
  dryListed: "fp_dry_listed",
  basisNote: "fp_basis_note",
} as const;

export interface SprinklerHeadTypeSpec {
  readonly familyName?: string;
  readonly typeName: string;
  readonly headType: SprinklerHeadType;
  readonly kFactor: number;
  readonly temperatureRatingF: number;
  readonly responseType: SprinklerResponseType;
  readonly coverageType?: SprinklerCoverageType;
  readonly systemKind?: FireSprinklerServiceId;
  readonly minPressurePsi?: number;
  readonly listedMaxAreaFt2?: number;
  readonly listedMaxSpacingFt?: number;
  readonly dryListed?: boolean;
  readonly basisNote?: string;
  /** Local inlet port unit direction vector (default `[-1, 0, 0]`, facing incoming +X branch pipe). */
  readonly inletDirection?: readonly [number, number, number];
}

function geometryForHeadType(headType: SprinklerHeadType): PartTypeDefinition["geometry"] {
  switch (headType) {
    case "pendent":
      return [
        { kind: "cylinder", center: [0, 0, -15], axis: "z", radius: 14, height: 30 },
        { kind: "cylinder", center: [0, 0, -35], axis: "z", radius: 22, height: 10 },
        { kind: "cylinder", center: [0, 0, -58], axis: "z", radius: 16, height: 8 },
      ];
    case "upright":
      return [
        { kind: "cylinder", center: [0, 0, 15], axis: "z", radius: 14, height: 30 },
        { kind: "cylinder", center: [0, 0, 42], axis: "z", radius: 18, height: 8 },
      ];
    case "sidewall":
      return [
        { kind: "cylinder", center: [22, 0, 0], axis: "x", radius: 16, height: 44 },
        { kind: "box", center: [46, 0, 0], size: [10, 36, 28] },
      ];
    case "concealed":
      return [
        { kind: "cylinder", center: [0, 0, -22], axis: "z", radius: 32, height: 44 },
        { kind: "cylinder", center: [0, 0, -46], axis: "z", radius: 42, height: 4 },
      ];
  }
}

function symbolForHeadType(headType: SprinklerHeadType): PartTypeDefinition["symbol"] {
  switch (headType) {
    case "pendent":
      return [
        { kind: "circle", center: [0, 0], radius: 75 },
        { kind: "circle", center: [0, 0], radius: 22 },
      ];
    case "upright":
      return [
        { kind: "circle", center: [0, 0], radius: 75 },
        { kind: "polyline", closed: false, points: [[-55, 0], [55, 0]] },
        { kind: "polyline", closed: false, points: [[0, -55], [0, 55]] },
      ];
    case "sidewall":
      return [
        { kind: "circle", center: [0, 0], radius: 75 },
        { kind: "polyline", closed: true, points: [[0, -35], [75, 0], [0, 35], [0, -35]] },
      ];
    case "concealed":
      return [
        { kind: "circle", center: [0, 0], radius: 75 },
        { kind: "polyline", closed: true, points: [[-45, -45], [45, -45], [45, 45], [-45, 45], [-45, -45]] },
      ];
  }
}

/**
 * Build a `PartTypeDefinition` for a fire sprinkler head.
 * Carries first-party `fp_device_kind` / `fp_k_gpm_sqrt_psi` / `fp_min_psi` parameters
 * (compatible with `fire_protection.hydraulic_schedule`) plus `fp_*` sprinkler metadata.
 */
export function sprinklerHeadPartType(spec: SprinklerHeadTypeSpec): PartTypeDefinition {
  if (!Number.isFinite(spec.kFactor) || spec.kFactor <= 0) {
    throw new RangeError("Sprinkler K-factor must be positive.");
  }
  if (!Number.isFinite(spec.temperatureRatingF) || spec.temperatureRatingF <= 0) {
    throw new RangeError("Sprinkler temperature rating must be positive.");
  }
  const minPressurePsi = spec.minPressurePsi ?? MIN_OPERATING_PRESSURE_PSI;
  if (!Number.isFinite(minPressurePsi) || minPressurePsi <= 0) {
    throw new RangeError("Sprinkler minimum operating pressure must be positive.");
  }
  const coverageType: SprinklerCoverageType = spec.coverageType ?? "standard";
  const tempClass: SprinklerTemperatureClass = temperatureClassFromF(spec.temperatureRatingF) ?? "ordinary";
  const systemKind: FireSprinklerServiceId = spec.systemKind ?? FIRE_SPRINKLER_SERVICE.wet;
  const inletDirection: readonly [number, number, number] = spec.inletDirection ?? [-1, 0, 0];

  const typeParams: PartTypeDefinition["typeParams"][number][] = [
    { name: SPRINKLER_TYPE_PARAM.deviceKind, label: "Device kind", kind: "text", required: true },
    { name: SPRINKLER_TYPE_PARAM.kFactorLegacy, label: "K-factor", kind: "number", unit: "gpm/psi^0.5" },
    { name: SPRINKLER_TYPE_PARAM.minPressureLegacy, label: "Minimum pressure", kind: "number", unit: "psi" },
    { name: SPRINKLER_TYPE_PARAM.headType, label: "Head orientation", kind: "text", required: true },
    { name: SPRINKLER_TYPE_PARAM.temperatureRatingF, label: "Temperature rating", kind: "number", unit: "degF" },
    { name: SPRINKLER_TYPE_PARAM.temperatureClass, label: "Temperature class", kind: "text" },
    { name: SPRINKLER_TYPE_PARAM.responseType, label: "Response type", kind: "text" },
    { name: SPRINKLER_TYPE_PARAM.coverageType, label: "Coverage type", kind: "text" },
    { name: SPRINKLER_TYPE_PARAM.dryListed, label: "Dry-type listed", kind: "boolean" },
    { name: SPRINKLER_TYPE_PARAM.basisNote, label: "Listing basis", kind: "text" },
  ];

  const typeValues: Record<string, ParamValue> = {
    [SPRINKLER_TYPE_PARAM.deviceKind]: "sprinkler",
    [SPRINKLER_TYPE_PARAM.kFactorLegacy]: spec.kFactor,
    [SPRINKLER_TYPE_PARAM.minPressureLegacy]: minPressurePsi,
    [SPRINKLER_TYPE_PARAM.headType]: spec.headType,
    [SPRINKLER_TYPE_PARAM.temperatureRatingF]: spec.temperatureRatingF,
    [SPRINKLER_TYPE_PARAM.temperatureClass]: tempClass,
    [SPRINKLER_TYPE_PARAM.responseType]: spec.responseType,
    [SPRINKLER_TYPE_PARAM.coverageType]: coverageType,
    [SPRINKLER_TYPE_PARAM.dryListed]: spec.dryListed ?? (spec.headType === "upright"),
    [SPRINKLER_TYPE_PARAM.basisNote]: spec.basisNote ?? FIRE_SPRINKLER_DEFAULT_BASIS,
  };

  if (spec.listedMaxAreaFt2 !== undefined) {
    typeParams.push({ name: SPRINKLER_TYPE_PARAM.listedMaxAreaFt2, label: "Listed max coverage area", kind: "number", unit: "ft2" });
    typeValues[SPRINKLER_TYPE_PARAM.listedMaxAreaFt2] = spec.listedMaxAreaFt2;
  }
  if (spec.listedMaxSpacingFt !== undefined) {
    typeParams.push({ name: SPRINKLER_TYPE_PARAM.listedMaxSpacingFt, label: "Listed max spacing", kind: "number", unit: "ft" });
    typeValues[SPRINKLER_TYPE_PARAM.listedMaxSpacingFt] = spec.listedMaxSpacingFt;
  }

  return {
    familyName: spec.familyName ?? "Fire Sprinkler Head",
    typeName: spec.typeName,
    category: "pipe_accessory",
    typeParams,
    typeValues,
    instanceParams: [],
    tagFields: ["mark"],
    source: { kind: "builtin", libraryVersion: `fire_sprinkler-${FIRE_SPRINKLER_PACK_VERSION}` },
    geometry: [...geometryForHeadType(spec.headType)],
    symbol: [...symbolForHeadType(spec.headType)],
    connectors: [
      {
        id: "inlet",
        label: "Inlet",
        domain: "pipe",
        systemKind,
        position: [0, 0, 0],
        direction: [inletDirection[0], inletDirection[1], inletDirection[2]],
        shape: "round",
        diameter: 25.4,
        flowDirection: "in",
        role: "load",
      },
    ],
  };
}

export const STARTER_SPRINKLER_TYPE_IDS = {
  pendentK56Qr155: "fire_sprinkler:pendent_k56_qr_155@1",
  uprightK80Sr200: "fire_sprinkler:upright_k80_sr_200@1",
  sidewallK56Qr155: "fire_sprinkler:sidewall_k56_qr_155@1",
  concealedK56Qr155: "fire_sprinkler:concealed_k56_qr_155@1",
  esfrK140_165: "fire_sprinkler:esfr_k140_165@1",
} as const;

const STARTER_ENTRIES: readonly LibraryEntry[] = [
  {
    id: STARTER_SPRINKLER_TYPE_IDS.pendentK56Qr155,
    definition: sprinklerHeadPartType({
      typeName: "Pendent K-5.6 QR 155°F",
      headType: "pendent",
      kFactor: 5.6,
      temperatureRatingF: 155,
      responseType: "quick",
      coverageType: "standard",
      minPressurePsi: 7,
    }),
  },
  {
    id: STARTER_SPRINKLER_TYPE_IDS.uprightK80Sr200,
    definition: sprinklerHeadPartType({
      typeName: "Upright K-8.0 SR 200°F",
      headType: "upright",
      kFactor: 8.0,
      temperatureRatingF: 200,
      responseType: "standard",
      coverageType: "standard",
      minPressurePsi: 7,
      dryListed: true,
    }),
  },
  {
    id: STARTER_SPRINKLER_TYPE_IDS.sidewallK56Qr155,
    definition: sprinklerHeadPartType({
      typeName: "Sidewall K-5.6 QR 155°F",
      headType: "sidewall",
      kFactor: 5.6,
      temperatureRatingF: 155,
      responseType: "quick",
      coverageType: "standard",
      minPressurePsi: 7,
    }),
  },
  {
    id: STARTER_SPRINKLER_TYPE_IDS.concealedK56Qr155,
    definition: sprinklerHeadPartType({
      typeName: "Concealed K-5.6 QR 155°F",
      headType: "concealed",
      kFactor: 5.6,
      temperatureRatingF: 155,
      responseType: "quick",
      coverageType: "standard",
      minPressurePsi: 7,
    }),
  },
  {
    id: STARTER_SPRINKLER_TYPE_IDS.esfrK140_165,
    definition: sprinklerHeadPartType({
      typeName: "ESFR Pendent K-14.0 165°F",
      headType: "pendent",
      kFactor: 14.0,
      temperatureRatingF: 165,
      responseType: "esfr",
      coverageType: "standard",
      minPressurePsi: 50,
      listedMaxAreaFt2: 100,
      listedMaxSpacingFt: 10,
    }),
  },
];

export const FIRE_SPRINKLER_PART_TYPES: readonly BuiltinPartTypeRow[] = STARTER_ENTRIES.map((entry) => ({ entry }));

function asString(v: unknown): string | null {
  return typeof v === "string" && v.trim().length > 0 ? v.trim() : null;
}

function asPositiveNumber(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;
}

function asBoolean(v: unknown): boolean | null {
  return typeof v === "boolean" ? v : null;
}

function isHeadType(v: string | null): v is SprinklerHeadType {
  return v !== null && (SPRINKLER_HEAD_TYPES as readonly string[]).includes(v);
}

function isResponseType(v: string | null): v is SprinklerResponseType {
  return v !== null && (SPRINKLER_RESPONSE_TYPES as readonly string[]).includes(v);
}

function isCoverageType(v: string | null): v is SprinklerCoverageType {
  return v !== null && (SPRINKLER_COVERAGE_TYPES as readonly string[]).includes(v);
}

function isTemperatureClass(v: string | null): v is SprinklerTemperatureClass {
  return v !== null && (SPRINKLER_TEMPERATURE_CLASSES as readonly string[]).includes(v);
}

/** Recognize whether a part + its part type represent a fire sprinkler head. */
export function isSprinklerHeadPart(part: PartInstance, type: PartTypeElement): boolean {
  if (part.classId === "fire_sprinkler.head") return true;
  const tv = type.definition.typeValues;
  const iv = part.values;
  if (tv[SPRINKLER_TYPE_PARAM.deviceKind] === "sprinkler" || iv[SPRINKLER_TYPE_PARAM.deviceKind] === "sprinkler") return true;
  if (SPRINKLER_TYPE_PARAM.headType in tv || FIRE_SPRINKLER_PARAM.headType in iv) return true;
  return false;
}

export interface SprinklerHeadData {
  readonly id: string;
  readonly mark: string;
  readonly levelId: string;
  readonly position: { readonly x: number; readonly y: number };
  readonly offsetMm: number;
  readonly typeId: string;
  readonly typeName: string;
  readonly headType: SprinklerHeadType | null;
  readonly kFactor: number | null;
  readonly temperatureRatingF: number | null;
  readonly temperatureClass: SprinklerTemperatureClass | null;
  readonly responseType: SprinklerResponseType | null;
  readonly coverageType: SprinklerCoverageType;
  readonly minPressurePsi: number;
  readonly minFlowGpm: number | null;
  readonly listedMaxAreaFt2: number | null;
  readonly listedMaxSpacingFt: number | null;
  readonly dryListed: boolean | null;
  readonly basisNote: string;
  readonly connectedRunId: string | null;
  readonly connectedSystemId: string | null;
  readonly connectedSystemKind: string | null;
  readonly missing: readonly string[];
}

function readParam(
  part: PartInstance,
  type: PartTypeElement | undefined,
  packKey: string,
  ...typeKeys: readonly string[]
): ParamValue | undefined {
  if (Object.hasOwn(part.values, packKey)) return part.values[packKey];
  const tv = type?.definition.typeValues;
  if (tv) {
    if (Object.hasOwn(tv, packKey)) return tv[packKey];
    for (const tk of typeKeys) {
      if (Object.hasOwn(tv, tk)) return tv[tk];
    }
  }
  return undefined;
}

export function readSprinklerHead(
  elements: Readonly<Record<string, BimElement>>,
  part: PartInstance,
): SprinklerHeadData | null {
  if (!isLiveElement(part) || part.planned) return null;
  const rawType = elements[part.typeId];
  const type = rawType?.kind === "part_type" && isLiveElement(rawType) ? rawType : undefined;
  if (type) {
    if (!isSprinklerHeadPart(part, type)) return null;
  } else if (part.classId !== "fire_sprinkler.head" && !(FIRE_SPRINKLER_PARAM.headType in part.values)) {
    return null;
  }

  const rawHeadType = asString(readParam(part, type, FIRE_SPRINKLER_PARAM.headType, SPRINKLER_TYPE_PARAM.headType));
  const headType = isHeadType(rawHeadType) ? rawHeadType : null;

  const kFactor = asPositiveNumber(
    readParam(part, type, FIRE_SPRINKLER_PARAM.kFactor, SPRINKLER_TYPE_PARAM.kFactorLegacy),
  );

  const temperatureRatingF = asPositiveNumber(
    readParam(part, type, FIRE_SPRINKLER_PARAM.temperatureRatingF, SPRINKLER_TYPE_PARAM.temperatureRatingF),
  );
  const rawTempClass = asString(
    readParam(part, type, FIRE_SPRINKLER_PARAM.temperatureClass, SPRINKLER_TYPE_PARAM.temperatureClass),
  );
  const temperatureClass = isTemperatureClass(rawTempClass)
    ? rawTempClass
    : temperatureRatingF !== null
      ? temperatureClassFromF(temperatureRatingF)
      : null;

  const rawResponse = asString(
    readParam(part, type, FIRE_SPRINKLER_PARAM.responseType, SPRINKLER_TYPE_PARAM.responseType),
  );
  const responseType = isResponseType(rawResponse) ? rawResponse : null;

  const rawCoverage = asString(
    readParam(part, type, FIRE_SPRINKLER_PARAM.coverageType, SPRINKLER_TYPE_PARAM.coverageType),
  );
  const coverageType: SprinklerCoverageType = isCoverageType(rawCoverage) ? rawCoverage : "standard";

  const minPressurePsi =
    asPositiveNumber(readParam(part, type, FIRE_SPRINKLER_PARAM.minPressurePsi, SPRINKLER_TYPE_PARAM.minPressureLegacy)) ??
    MIN_OPERATING_PRESSURE_PSI;

  const listedMaxAreaFt2 = asPositiveNumber(
    readParam(part, type, FIRE_SPRINKLER_PARAM.listedMaxAreaFt2, SPRINKLER_TYPE_PARAM.listedMaxAreaFt2),
  );
  const listedMaxSpacingFt = asPositiveNumber(
    readParam(part, type, FIRE_SPRINKLER_PARAM.listedMaxSpacingFt, SPRINKLER_TYPE_PARAM.listedMaxSpacingFt),
  );
  const dryListed = asBoolean(readParam(part, type, FIRE_SPRINKLER_PARAM.dryListed, SPRINKLER_TYPE_PARAM.dryListed));
  const basisNote =
    asString(readParam(part, type, FIRE_SPRINKLER_PARAM.basisNote, SPRINKLER_TYPE_PARAM.basisNote)) ??
    FIRE_SPRINKLER_DEFAULT_BASIS;

  const inletRef = part.links?.inlet;
  let connectedRunId: string | null = null;
  let connectedSystemId: string | null = null;
  let connectedSystemKind: string | null = null;
  if (inletRef) {
    const run = elements[inletRef.elementId];
    if (run && isLiveElement(run) && (run.kind === "run_segment" || run.kind === "run_fitting") && run.domain === "pipe") {
      connectedRunId = run.id;
      connectedSystemId = run.systemId;
      const sys = elements[run.systemId];
      if (sys?.kind === "mep_system" && isLiveElement(sys)) {
        connectedSystemKind = sys.systemKind;
      }
    }
  }

  const missing: string[] = [];
  if (headType === null) missing.push("head_type");
  if (kFactor === null) missing.push("k_factor");
  if (temperatureRatingF === null) missing.push("temperature_rating_f");
  if (responseType === null) missing.push("response_type");
  if (coverageType === "extended" || responseType === "esfr") {
    if (listedMaxAreaFt2 === null) missing.push("listed_max_area_ft2");
    if (listedMaxSpacingFt === null) missing.push("listed_max_spacing_ft");
  }

  const minFlowGpm =
    kFactor !== null && minPressurePsi > 0
      ? Number(measureIn(sprinklerDischarge(kFactor, minPressurePsi), "gpm").toFixed(2))
      : null;

  return {
    id: part.id,
    mark: part.mark,
    levelId: part.levelId,
    position: { x: part.position.x, y: part.position.y },
    offsetMm: part.offsetMm,
    typeId: part.typeId,
    typeName: type ? type.definition.typeName : part.typeId,
    headType,
    kFactor,
    temperatureRatingF,
    temperatureClass,
    responseType,
    coverageType,
    minPressurePsi,
    minFlowGpm,
    listedMaxAreaFt2,
    listedMaxSpacingFt,
    dryListed,
    basisNote,
    connectedRunId,
    connectedSystemId,
    connectedSystemKind,
    missing,
  };
}

export function listSprinklerHeads(model: Pick<ModelState, "elements">): readonly SprinklerHeadData[] {
  const out: SprinklerHeadData[] = [];
  for (const el of Object.values(model.elements)) {
    if (el.kind !== "part") continue;
    const head = readSprinklerHead(model.elements, el);
    if (head) out.push(head);
  }
  return out.sort((a, b) => (a.mark !== b.mark ? a.mark.localeCompare(b.mark) : a.id.localeCompare(b.id)));
}

export function temperatureCFromF(tempF: number): number {
  return Number(to(qty("temperature", tempF, "degF"), "degC").toFixed(1));
}
