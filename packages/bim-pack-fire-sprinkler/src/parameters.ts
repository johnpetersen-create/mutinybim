// SPDX-License-Identifier: Apache-2.0
import type { FieldWriter, ScheduleColumnDef, ScheduleDefinitionV2 } from "@permitzip/bim-kernel";
import {
  partRecognitionCondition,
  type FieldProvider,
  type LibraryRow,
  type PackClass,
  type PackParameterSet,
  type TagStylePresetRow,
} from "@permitzip/bim-pack/runtime";
import {
  CEILING_CONSTRUCTIONS,
  FIRE_SPRINKLER_CLASS,
  FIRE_SPRINKLER_PARAM,
  HAZARD_CLASSES,
  SPRINKLER_COVERAGE_TYPES,
  SPRINKLER_HEAD_TYPES,
  SPRINKLER_PIPE_ROLES,
  SPRINKLER_RESPONSE_TYPES,
  SPRINKLER_TEMPERATURE_CLASSES,
} from "./ids";
import { isSprinklerHeadPart, readSprinklerHead } from "./heads";
import { resolveSpaceHazard, sprinklerSpatialIndexOf } from "./spaces";

const locked = (reason: string): FieldWriter => ({ kind: "none", reason });

const HEAD_TYPE_LABELS: Readonly<Record<string, string>> = {
  pendent: "Pendent",
  upright: "Upright",
  sidewall: "Sidewall",
  concealed: "Concealed",
};

const RESPONSE_LABELS: Readonly<Record<string, string>> = {
  standard: "Standard response",
  quick: "Quick response",
  esfr: "ESFR",
};

export const FIRE_SPRINKLER_CLASSES: readonly PackClass[] = [
  {
    id: FIRE_SPRINKLER_CLASS.head,
    label: "Fire sprinkler heads",
    parent: "mep.pipe_accessory",
    discipline: "fire_protection",
    ifc: {
      entity: "IfcFireSuppressionTerminal",
      predefinedType: "SPRINKLER",
      typeEntity: "IfcFireSuppressionTerminalType",
      exportOnly: true,
    },
    recognize: {
      elementKinds: ["part"],
      where: [partRecognitionCondition("fire_sprinkler.head", isSprinklerHeadPart)],
    },
    description:
      "NFPA 13 fire sprinkler head (pendent, upright, sidewall, concealed) carrying K-factor, temperature rating, response type, coverage type, and minimum operating pressure.",
  },
];

export const FIRE_SPRINKLER_PARAMETER_SETS: readonly PackParameterSet[] = [
  {
    id: "fire_sprinkler.head_parameters",
    label: "Fire sprinkler head parameters",
    parameters: [
      {
        key: FIRE_SPRINKLER_PARAM.headType,
        label: "Head orientation",
        classes: [FIRE_SPRINKLER_CLASS.head],
        valueType: "choice",
        choices: [...SPRINKLER_HEAD_TYPES],
        group: "Fire sprinkler",
        description: "Sprinkler orientation/style: pendent, upright, sidewall, or concealed (NFPA 13 §7.2).",
      },
      {
        key: FIRE_SPRINKLER_PARAM.kFactor,
        label: "K-factor",
        classes: [FIRE_SPRINKLER_CLASS.head],
        valueType: "quantity",
        kind: "k_factor",
        unit: "gpm/psi^0.5",
        group: "Fire sprinkler",
        description: "Nominal discharge coefficient K in gpm/psi^0.5 (e.g. 5.6, 8.0, 11.2, 14.0; NFPA 13 Table 7.2.2.1).",
      },
      {
        key: FIRE_SPRINKLER_PARAM.temperatureRatingF,
        label: "Temperature rating",
        classes: [FIRE_SPRINKLER_CLASS.head],
        valueType: "quantity",
        kind: "temperature",
        unit: "degF",
        group: "Fire sprinkler",
        description: "Nominal actuation temperature in °F (e.g. 155, 200, 286, 360; NFPA 13 Table 7.2.5.1).",
      },
      {
        key: FIRE_SPRINKLER_PARAM.temperatureClass,
        label: "Temperature classification",
        classes: [FIRE_SPRINKLER_CLASS.head],
        valueType: "choice",
        choices: [...SPRINKLER_TEMPERATURE_CLASSES],
        group: "Fire sprinkler",
        description: "NFPA 13 Table 7.2.5.1 temperature classification (ordinary, intermediate, high, extra_high).",
      },
      {
        key: FIRE_SPRINKLER_PARAM.responseType,
        label: "Response type",
        classes: [FIRE_SPRINKLER_CLASS.head],
        valueType: "choice",
        choices: [...SPRINKLER_RESPONSE_TYPES],
        group: "Fire sprinkler",
        description: "Thermal response classification: standard, quick, or esfr.",
      },
      {
        key: FIRE_SPRINKLER_PARAM.coverageType,
        label: "Coverage type",
        classes: [FIRE_SPRINKLER_CLASS.head],
        valueType: "choice",
        choices: [...SPRINKLER_COVERAGE_TYPES],
        group: "Fire sprinkler",
        description: "Standard spray or extended coverage sprinkler.",
      },
      {
        key: FIRE_SPRINKLER_PARAM.listedMaxAreaFt2,
        label: "Listed max coverage area",
        classes: [FIRE_SPRINKLER_CLASS.head],
        valueType: "quantity",
        kind: "area",
        unit: "ft2",
        group: "Fire sprinkler",
        description: "Optional manufacturer-listed maximum coverage area per sprinkler (extended coverage or ESFR).",
      },
      {
        key: FIRE_SPRINKLER_PARAM.listedMaxSpacingFt,
        label: "Listed max spacing",
        classes: [FIRE_SPRINKLER_CLASS.head],
        valueType: "quantity",
        kind: "length",
        unit: "ft",
        group: "Fire sprinkler",
        description: "Optional manufacturer-listed maximum spacing between sprinklers.",
      },
      {
        key: FIRE_SPRINKLER_PARAM.minPressurePsi,
        label: "Minimum operating pressure",
        classes: [FIRE_SPRINKLER_CLASS.head],
        valueType: "quantity",
        kind: "pressure",
        unit: "psi",
        group: "Fire sprinkler",
        description: "Minimum operating pressure in psi (minimum 7 psi per NFPA 13 §19.1.2 / §28.2.4.4.1).",
      },
      {
        key: FIRE_SPRINKLER_PARAM.dryListed,
        label: "Dry-type listed",
        classes: [FIRE_SPRINKLER_CLASS.head],
        valueType: "boolean",
        group: "Fire sprinkler",
        description: "Whether this sprinkler is listed for dry-pipe or pre-action installation (NFPA 13 §8.2.2).",
      },
      {
        key: FIRE_SPRINKLER_PARAM.basisNote,
        label: "Listing basis",
        classes: [FIRE_SPRINKLER_CLASS.head],
        valueType: "text",
        group: "Fire sprinkler",
        description: "Basis note or manufacturer listing reference.",
      },
    ],
  },
  {
    id: "fire_sprinkler.pipe_parameters",
    label: "Fire sprinkler pipe parameters",
    parameters: [
      {
        key: FIRE_SPRINKLER_PARAM.pipeRole,
        label: "Sprinkler pipe role",
        classes: ["mep.pipe"],
        valueType: "choice",
        choices: [...SPRINKLER_PIPE_ROLES],
        group: "Fire sprinkler",
        description: "Role on the shared pipe network: branch_line, cross_main, feed_main, riser, or armover.",
      },
      {
        key: FIRE_SPRINKLER_PARAM.hazenWilliamsC,
        label: "Hazen-Williams C-factor",
        classes: ["mep.pipe"],
        valueType: "quantity",
        kind: "dimensionless",
        unit: "1",
        group: "Fire sprinkler",
        description: "Hazen-Williams roughness coefficient C per NFPA 13 Table 28.2.4.8.1.",
      },
    ],
  },
  {
    id: "fire_sprinkler.space_parameters",
    label: "Fire sprinkler space hazard parameters",
    parameters: [
      {
        key: FIRE_SPRINKLER_PARAM.hazardClass,
        label: "Occupancy hazard class",
        classes: ["arch.room", "gen.space"],
        valueType: "choice",
        choices: [...HAZARD_CLASSES],
        group: "Fire sprinkler",
        description:
          "NFPA 13 §4.3 occupancy hazard classification: light, ordinary_1, ordinary_2, extra_1, extra_2, or unprotected_exempt.",
      },
      {
        key: FIRE_SPRINKLER_PARAM.ceilingConstruction,
        label: "Ceiling construction",
        classes: ["arch.room", "gen.space"],
        valueType: "choice",
        choices: [...CEILING_CONSTRUCTIONS],
        group: "Fire sprinkler",
        description: "Unobstructed vs. obstructed ceiling construction per NFPA 13 §3.3.43 / Table 10.2.4.2.1.",
      },
      {
        key: FIRE_SPRINKLER_PARAM.designDensityGpmFt2,
        label: "Design density override",
        classes: ["arch.room", "gen.space"],
        valueType: "quantity",
        kind: "density_sprinkler",
        unit: "gpm/ft2",
        group: "Fire sprinkler",
        description: "Optional explicit design density overriding NFPA 13 Table 19.2.3.1.1 default.",
      },
      {
        key: FIRE_SPRINKLER_PARAM.remoteAreaFt2,
        label: "Design remote area override",
        classes: ["arch.room", "gen.space"],
        valueType: "quantity",
        kind: "area",
        unit: "ft2",
        group: "Fire sprinkler",
        description: "Optional explicit area of sprinkler operation overriding NFPA 13 Table 19.2.3.1.1 default.",
      },
      {
        key: FIRE_SPRINKLER_PARAM.protectionRequired,
        label: "Sprinkler protection required",
        classes: ["arch.room", "gen.space"],
        valueType: "boolean",
        group: "Fire sprinkler",
        description: "Whether automatic sprinkler protection is required in this room or space.",
      },
      {
        key: FIRE_SPRINKLER_PARAM.hazardBasis,
        label: "Hazard classification basis",
        classes: ["arch.room", "gen.space"],
        valueType: "text",
        group: "Fire sprinkler",
        description: "Occupancy basis note and governing NFPA 13 section citation.",
      },
    ],
  },
];

const SPACE_CLASSES = ["arch.room", "gen.space"] as const;
const READS_PART_TYPE = { elementKinds: ["part_type", "run_segment", "run_fitting", "mep_system", "room", "space"] } as const;
const READS_SPACE_HEADS = { elementKinds: ["level", "room", "space", "part", "part_type"] } as const;

export const FIRE_SPRINKLER_FIELD_PROVIDER: FieldProvider = {
  id: "fire_sprinkler.fields",
  fields: [
    // Derived sprinkler head fields
    {
      path: "fire_sprinkler.head_type_label",
      label: "Head type",
      classes: [FIRE_SPRINKLER_CLASS.head],
      valueType: "text",
      writer: locked("Set fire_sprinkler.head_type on the sprinkler part type."),
      group: "Fire sprinkler",
      deps: READS_PART_TYPE,
      read: (el, ctx) => {
        if (el.kind !== "part") return null;
        const h = readSprinklerHead(ctx.elements, el);
        return h?.headType ? (HEAD_TYPE_LABELS[h.headType] ?? h.headType) : null;
      },
    },
    {
      path: "fire_sprinkler.response_label",
      label: "Response",
      classes: [FIRE_SPRINKLER_CLASS.head],
      valueType: "text",
      writer: locked("Set fire_sprinkler.response_type on the sprinkler part type."),
      group: "Fire sprinkler",
      deps: READS_PART_TYPE,
      read: (el, ctx) => {
        if (el.kind !== "part") return null;
        const h = readSprinklerHead(ctx.elements, el);
        return h?.responseType ? (RESPONSE_LABELS[h.responseType] ?? h.responseType) : null;
      },
    },
    {
      path: "fire_sprinkler.effective_k_factor",
      label: "K-factor",
      classes: [FIRE_SPRINKLER_CLASS.head],
      valueType: "quantity",
      kind: "k_factor",
      unit: "gpm/psi^0.5",
      writer: locked("Set fire_sprinkler.k_factor or fp_k_gpm_sqrt_psi on the sprinkler part or part type."),
      group: "Fire sprinkler",
      deps: READS_PART_TYPE,
      read: (el, ctx) => {
        if (el.kind !== "part") return null;
        return readSprinklerHead(ctx.elements, el)?.kFactor ?? null;
      },
    },
    {
      path: "fire_sprinkler.effective_temp_f",
      label: "Temperature rating",
      classes: [FIRE_SPRINKLER_CLASS.head],
      valueType: "quantity",
      kind: "temperature",
      unit: "degF",
      writer: locked("Set fire_sprinkler.temperature_rating_f or fp_temperature_rating_f on the sprinkler part or part type."),
      group: "Fire sprinkler",
      deps: READS_PART_TYPE,
      read: (el, ctx) => {
        if (el.kind !== "part") return null;
        return readSprinklerHead(ctx.elements, el)?.temperatureRatingF ?? null;
      },
    },
    {
      path: "fire_sprinkler.min_flow_gpm",
      label: "Min flow (gpm)",
      classes: [FIRE_SPRINKLER_CLASS.head],
      valueType: "quantity",
      kind: "flow_liquid",
      unit: "gpm",
      writer: locked("Computed as K * sqrt(P_min) per NFPA 13 §28.2.4.4."),
      group: "Fire sprinkler",
      deps: READS_PART_TYPE,
      read: (el, ctx) => {
        if (el.kind !== "part") return null;
        return readSprinklerHead(ctx.elements, el)?.minFlowGpm ?? null;
      },
    },
    {
      path: "fire_sprinkler.head_room",
      label: "Room",
      classes: [FIRE_SPRINKLER_CLASS.head],
      valueType: "text",
      writer: locked("Derived from the room or space containing this sprinkler head."),
      group: "Fire sprinkler",
      deps: READS_PART_TYPE,
      read: (el, ctx) => {
        if (el.kind !== "part") return null;
        const idx = sprinklerSpatialIndexOf({ elements: ctx.elements });
        const sp = idx.spaceByHeadId.get(el.id);
        return sp ? `${sp.number} ${sp.name}`.trim() : null;
      },
    },
    // Derived room/space hazard & coverage fields
    {
      path: "fire_sprinkler.hazard_label",
      label: "Hazard class",
      classes: SPACE_CLASSES,
      valueType: "text",
      writer: locked("Set fire_sprinkler.hazard_class on the room or space."),
      group: "Fire sprinkler",
      read: (el) => {
        if (el.kind !== "room" && el.kind !== "space") return null;
        const info = resolveSpaceHazard(el);
        if (info.hazardClass === "unprotected_exempt") return "Unprotected exempt (NFPA 13 §9.2)";
        return info.limits ? `${info.limits.label} (${info.limits.classificationClause})` : null;
      },
    },
    {
      path: "fire_sprinkler.required_density",
      label: "Design density",
      classes: SPACE_CLASSES,
      valueType: "quantity",
      kind: "density_sprinkler",
      unit: "gpm/ft2",
      writer: locked("Derived from NFPA 13 Table 19.2.3.1.1 (override via fire_sprinkler.design_density_gpm_ft2)."),
      group: "Fire sprinkler",
      read: (el) => {
        if (el.kind !== "room" && el.kind !== "space") return null;
        return resolveSpaceHazard(el).limits?.densityGpmFt2 ?? null;
      },
    },
    {
      path: "fire_sprinkler.required_remote_area",
      label: "Remote area",
      classes: SPACE_CLASSES,
      valueType: "quantity",
      kind: "area",
      unit: "ft2",
      writer: locked("Derived from NFPA 13 Table 19.2.3.1.1 (override via fire_sprinkler.remote_area_ft2)."),
      group: "Fire sprinkler",
      read: (el) => {
        if (el.kind !== "room" && el.kind !== "space") return null;
        return resolveSpaceHazard(el).limits?.remoteAreaFt2 ?? null;
      },
    },
    {
      path: "fire_sprinkler.max_area_per_head",
      label: "Max area / head",
      classes: SPACE_CLASSES,
      valueType: "quantity",
      kind: "area",
      unit: "ft2",
      writer: locked("Derived from NFPA 13 Table 10.2.4.2.1."),
      group: "Fire sprinkler",
      deps: READS_SPACE_HEADS,
      read: (el, ctx) => {
        if (el.kind !== "room" && el.kind !== "space") return null;
        return sprinklerSpatialIndexOf({ elements: ctx.elements }).evaluationsBySpaceId.get(el.id)?.effectiveLimits?.maxAreaFt2 ?? null;
      },
    },
    {
      path: "fire_sprinkler.max_head_spacing",
      label: "Max spacing",
      classes: SPACE_CLASSES,
      valueType: "quantity",
      kind: "length",
      unit: "ft",
      writer: locked("Derived from NFPA 13 Table 10.2.4.2.1."),
      group: "Fire sprinkler",
      deps: READS_SPACE_HEADS,
      read: (el, ctx) => {
        if (el.kind !== "room" && el.kind !== "space") return null;
        return sprinklerSpatialIndexOf({ elements: ctx.elements }).evaluationsBySpaceId.get(el.id)?.effectiveLimits?.maxSpacingFt ?? null;
      },
    },
    {
      path: "fire_sprinkler.head_count",
      label: "Heads",
      classes: SPACE_CLASSES,
      valueType: "quantity",
      kind: "count",
      unit: "ea",
      writer: locked("Count of fire sprinkler heads located inside this room or space."),
      group: "Fire sprinkler",
      deps: READS_SPACE_HEADS,
      read: (el, ctx) => {
        if (el.kind !== "room" && el.kind !== "space") return null;
        const idx = sprinklerSpatialIndexOf({ elements: ctx.elements });
        return idx.headsBySpaceId.get(el.id)?.length ?? 0;
      },
    },
    {
      path: "fire_sprinkler.largest_grid_area",
      label: "Largest S × L",
      classes: SPACE_CLASSES,
      valueType: "quantity",
      kind: "area",
      unit: "ft2",
      writer: locked("Largest head protection area in a complete standard-spray grid."),
      group: "Fire sprinkler",
      deps: READS_SPACE_HEADS,
      read: (el, ctx) => {
        if (el.kind !== "room" && el.kind !== "space") return null;
        const result = sprinklerSpatialIndexOf({ elements: ctx.elements }).evaluationsBySpaceId.get(el.id);
        if (!result || result.unprotected || !result.gridAreas.length || result.gridAreas.length !== result.heads.length) return null;
        return result.gridAreas.reduce((maximum, h) => Math.max(maximum, h.areaFt2), 0);
      },
    },
    {
      path: "fire_sprinkler.actual_area_per_head",
      label: "Average area / head",
      classes: SPACE_CLASSES,
      valueType: "quantity",
      kind: "area",
      unit: "ft2",
      writer: locked("Room area divided by sprinkler head count."),
      group: "Fire sprinkler",
      deps: READS_SPACE_HEADS,
      read: (el, ctx) => {
        if (el.kind !== "room" && el.kind !== "space") return null;
        const idx = sprinklerSpatialIndexOf({ elements: ctx.elements });
        const evalRes = idx.evaluationsBySpaceId.get(el.id);
        return evalRes?.actualAreaPerHeadFt2 !== null && evalRes?.actualAreaPerHeadFt2 !== undefined
          ? Number(evalRes.actualAreaPerHeadFt2.toFixed(1))
          : null;
      },
    },
  ],
};

const col = (path: string, heading: string, width?: number): ScheduleColumnDef => ({
  id: path,
  kind: "field",
  path,
  heading,
  ...(width ? { width } : {}),
});

export const FIRE_SPRINKLER_HEAD_SCHEDULE: ScheduleDefinitionV2 = {
  name: "Fire sprinkler head schedule",
  source: { kind: "classes", classes: [FIRE_SPRINKLER_CLASS.head], includeSubclasses: true },
  columns: [
    col("mark", "MARK"),
    col("fire_sprinkler.head_room", "ROOM"),
    col("fire_sprinkler.head_type_label", "TYPE"),
    col("fire_sprinkler.effective_k_factor", "K-FACTOR"),
    col("fire_sprinkler.effective_temp_f", "TEMP"),
    col("fire_sprinkler.response_label", "RESPONSE"),
    col("fire_sprinkler.min_flow_gpm", "MIN FLOW"),
  ],
  filters: [{ path: "fire_sprinkler.head_type_label", op: "present" }],
  sort: [{ path: "mark", direction: "asc" }],
  groups: [],
  grandTotals: false,
  itemize: true,
  presentation: { kind: "list" },
  display: { textSizeMm: 2.5, emptyText: "NO SPRINKLER HEADS" },
};

export const FIRE_SPRINKLER_HAZARD_SCHEDULE: ScheduleDefinitionV2 = {
  name: "Fire sprinkler hazard & coverage schedule",
  source: { kind: "classes", classes: ["arch.room"], includeSubclasses: true },
  columns: [
    col("number", "ROOM NO."),
    col("name", "ROOM NAME"),
    col("fire_sprinkler.hazard_label", "HAZARD CLASS"),
    col("fire_sprinkler.required_density", "DENSITY"),
    col("fire_sprinkler.max_area_per_head", "MAX AREA/HD"),
    col("fire_sprinkler.head_count", "HEADS"),
    col("fire_sprinkler.actual_area_per_head", "AVG AREA/HD"),
    col("fire_sprinkler.largest_grid_area", "LARGEST S × L"),
  ],
  filters: [{ path: FIRE_SPRINKLER_PARAM.hazardClass, op: "present" }],
  sort: [{ path: "number", direction: "asc" }],
  groups: [],
  grandTotals: false,
  itemize: true,
  presentation: { kind: "list" },
  display: { textSizeMm: 2.5, emptyText: "NO CLASSIFIED ROOMS" },
};

export const FIRE_SPRINKLER_LIBRARY_ROWS: readonly LibraryRow[] = [
  {
    section: "scheduleTemplates",
    item: {
      id: "fire_sprinkler:schedule_template:heads",
      revision: 1,
      key: "fire_sprinkler.heads",
      name: "Fire sprinkler head schedule",
      discipline: "fire_protection",
      description: "Scheduled fire sprinkler heads with orientation, K-factor, temperature rating, response type, and minimum discharge.",
      definition: FIRE_SPRINKLER_HEAD_SCHEDULE,
    },
  },
  {
    section: "scheduleTemplates",
    item: {
      id: "fire_sprinkler:schedule_template:hazard_spaces",
      revision: 1,
      key: "fire_sprinkler.hazard_spaces",
      name: "Fire sprinkler hazard & coverage schedule",
      discipline: "fire_protection",
      description: "Classified rooms with NFPA 13 hazard class, design density, max area per head, placed head count, average area and largest S × L.",
      definition: FIRE_SPRINKLER_HAZARD_SCHEDULE,
    },
  },
];

export const FIRE_SPRINKLER_TAG_PRESETS: readonly TagStylePresetRow[] = [
  {
    id: "fp.sprinkler_head",
    rank: 20,
    preset: {
      id: "fp.sprinkler_head",
      trade: "fire",
      name: "Sprinkler head mark and type",
      description: "Sprinkler head mark and K-factor/type summary.",
      lines: ["{mark}", "{type}"],
      box: "circle",
      appliesTo: ["part"],
    },
  },
];
