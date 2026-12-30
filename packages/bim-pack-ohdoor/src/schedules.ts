import {
  type BimElement,
  type Command,
  type FieldProvider,
  type FieldWriter,
  type LibraryRow,
  type ModelState,
  type Opening,
  type ScheduleColumnDef,
  type ScheduleDefinitionV2,
} from "@permitzip/bim-kernel";
import type { PackReadDef } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { ohdoorRollingCommands, ohdoorSectionalCommands } from "./commands";
import { OHDOOR_CLASS, OHDOOR_DEFAULT_BASIS, OHDOOR_READ } from "./ids";
import { resolveRollingSpec, resolveSectionalSpec } from "./door-spec";

type Field = NonNullable<FieldProvider["fields"]>[number];
const ALL_OHDOOR_CLASSES = [OHDOOR_CLASS.sectional, OHDOOR_CLASS.rolling] as const;
const locked = (reason: string): FieldWriter => ({ kind: "none", reason });

const LIFT_LABELS: Readonly<Record<string, string>> = {
  standard: "Standard lift",
  high_lift: "High lift",
  vertical_lift: "Vertical lift",
  follow_roof: "Follow roof pitch",
};

const OPERATOR_LABELS: Readonly<Record<string, string>> = {
  manual: "Manual",
  trolley: "Trolley",
  jackshaft: "Jackshaft",
  chain_hoist: "Chain hoist",
};

function isOhdoor(el: BimElement): el is Opening {
  return el.kind === "opening" && (el.classId === OHDOOR_CLASS.sectional || el.classId === OHDOOR_CLASS.rolling);
}

const READS_TYPE = { elementKinds: ["element_type"] } as const;

const mmField = (path: string, label: string, read: (el: Opening, elements: Readonly<Record<string, BimElement>>) => number | null): Field => ({
  path,
  label,
  classes: ALL_OHDOOR_CLASSES,
  valueType: "quantity",
  kind: "length",
  unit: "mm",
  writer: locked("Computed from overhead door class and parameters (override via ohdoor.* parameters)."),
  group: "Clearance zones",
  deps: READS_TYPE,
  read: (el, ctx) => (isOhdoor(el) ? read(el, ctx.elements) : null),
});

export const OHDOOR_FIELD_PROVIDER: FieldProvider = {
  id: "ohdoor.fields",
  fields: [
    {
      path: "ohdoor.door_kind",
      label: "Overhead type",
      classes: ALL_OHDOOR_CLASSES,
      valueType: "text",
      writer: locked("Set the door class to ohdoor.sectional or ohdoor.rolling."),
      group: "Door operation",
      read: (el) => (el.kind !== "opening" ? null : el.classId === OHDOOR_CLASS.sectional ? "Sectional (08 36 00)" : el.classId === OHDOOR_CLASS.rolling ? "Rolling (08 33 00)" : null),
    },
    {
      path: "ohdoor.lift_type_label",
      label: "Lift / coil type",
      classes: ALL_OHDOOR_CLASSES,
      valueType: "text",
      writer: locked("Set ohdoor.lift_type on the door type."),
      group: "Door operation",
      deps: READS_TYPE,
      read: (el, ctx) => {
        if (!isOhdoor(el)) return null;
        if (el.classId === OHDOOR_CLASS.rolling) return "Coiling (rolling)";
        const spec = resolveSectionalSpec(el, ctx.elements);
        return LIFT_LABELS[spec.liftType] ?? spec.liftType;
      },
    },
    {
      path: "ohdoor.operator_label",
      label: "Operator",
      classes: ALL_OHDOOR_CLASSES,
      valueType: "text",
      writer: locked("Set ohdoor.operator on the door type."),
      group: "Door operation",
      deps: READS_TYPE,
      read: (el, ctx) => {
        if (!isOhdoor(el)) return null;
        const op = el.classId === OHDOOR_CLASS.rolling
          ? resolveRollingSpec(el, ctx.elements).operator
          : resolveSectionalSpec(el, ctx.elements).operator;
        return OPERATOR_LABELS[op] ?? op;
      },
    },
    mmField("ohdoor.required_headroom", "Required headroom", (el, elements) =>
      el.classId === OHDOOR_CLASS.rolling ? resolveRollingSpec(el, elements).headroomMm : resolveSectionalSpec(el, elements).headroomMm,
    ),
    mmField("ohdoor.required_backroom", "Required backroom", (el, elements) =>
      el.classId === OHDOOR_CLASS.rolling ? resolveRollingSpec(el, elements).backroomMm : resolveSectionalSpec(el, elements).backroomMm,
    ),
    mmField("ohdoor.required_sideroom_left", "Required sideroom L", (el, elements) =>
      el.classId === OHDOOR_CLASS.rolling ? resolveRollingSpec(el, elements).sideroomLeftMm : resolveSectionalSpec(el, elements).sideroomLeftMm,
    ),
    mmField("ohdoor.required_sideroom_right", "Required sideroom R", (el, elements) =>
      el.classId === OHDOOR_CLASS.rolling ? resolveRollingSpec(el, elements).sideroomRightMm : resolveSectionalSpec(el, elements).sideroomRightMm,
    ),
    {
      path: "ohdoor.operator_electrical_load",
      label: "Operator electrical load",
      classes: ALL_OHDOOR_CLASSES,
      valueType: "text",
      writer: locked("Set ohdoor.operator_voltage_v, ohdoor.operator_phase, ohdoor.operator_hp or ohdoor.operator_va."),
      group: "Electrical",
      deps: READS_TYPE,
      read: (el, ctx) => {
        if (!isOhdoor(el)) return null;
        return el.classId === OHDOOR_CLASS.rolling
          ? resolveRollingSpec(el, ctx.elements).electrical.label
          : resolveSectionalSpec(el, ctx.elements).electrical.label;
      },
    },
    {
      path: "ohdoor.planning_note",
      label: "Clearance basis",
      classes: ALL_OHDOOR_CLASSES,
      valueType: "text",
      writer: locked("Set ohdoor.planning_basis on the door type after verifying with the manufacturer submittal."),
      group: "Clearance zones",
      deps: READS_TYPE,
      read: (el, ctx) => {
        if (!isOhdoor(el)) return null;
        return el.classId === OHDOOR_CLASS.rolling
          ? resolveRollingSpec(el, ctx.elements).planningBasis
          : resolveSectionalSpec(el, ctx.elements).planningBasis;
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

export const OHDOOR_SCHEDULE: ScheduleDefinitionV2 = {
  name: "Overhead door schedule",
  source: { kind: "classes", classes: [...ALL_OHDOOR_CLASSES], includeSubclasses: true },
  columns: [
    col("mark", "MARK"),
    col("ohdoor.door_kind", "TYPE"),
    col("width", "WIDTH"),
    col("height", "HEIGHT"),
    col("ohdoor.lift_type_label", "LIFT / COIL"),
    col("ohdoor.operator_label", "OPERATOR"),
    col("ohdoor.required_headroom", "HEADROOM"),
    col("ohdoor.required_backroom", "BACKROOM"),
    col("ohdoor.required_sideroom_left", "SIDE L"),
    col("ohdoor.required_sideroom_right", "SIDE R"),
    col("ohdoor.operator_electrical_load", "ELECTRICAL"),
    col("ohdoor.planning_note", "BASIS"),
  ],
  filters: [],
  sort: [{ path: "mark", direction: "asc" }],
  groups: [],
  grandTotals: false,
  itemize: true,
  presentation: { kind: "list" },
  display: { textSizeMm: 2.5, emptyText: "NONE" },
};

export const OHDOOR_LIBRARY_ROWS: readonly LibraryRow[] = [
  {
    section: "scheduleTemplates",
    item: {
      id: "ohdoor:schedule_template:overhead_door_schedule",
      revision: 1,
      key: "ohdoor.overhead_door_schedule",
      name: OHDOOR_SCHEDULE.name,
      discipline: "architecture",
      description: "Sectional and rolling overhead doors with lift type, operator, generic headroom/backroom/sideroom and electrical load.",
      definition: { ...OHDOOR_SCHEDULE },
    },
  },
];

export interface OhdoorScheduleRow {
  readonly elementId: string;
  readonly mark: string;
  readonly classId: string;
  readonly widthMm: number;
  readonly heightMm: number;
  readonly liftType: string;
  readonly operator: string;
  readonly headroomMm: number;
  readonly backroomMm: number;
  readonly sideroomLeftMm: number;
  readonly sideroomRightMm: number;
  readonly operatorServiceMm: number;
  readonly electrical: {
    readonly motorized: boolean;
    readonly voltageV: number | null;
    readonly phase: string | null;
    readonly hp: number | null;
    readonly va: number | null;
    readonly label: string;
  };
  readonly planningBasis: string;
}

export function buildOhdoorSchedule(model: ModelState): readonly OhdoorScheduleRow[] {
  const rows: OhdoorScheduleRow[] = [];
  for (const el of Object.values(model.elements)) {
    if (!isOhdoor(el)) continue;
    if (el.classId === OHDOOR_CLASS.rolling) {
      const spec = resolveRollingSpec(el, model.elements);
      rows.push({
        elementId: el.id,
        mark: el.mark || el.id,
        classId: el.classId,
        widthMm: el.width,
        heightMm: el.height,
        liftType: "coiling",
        operator: spec.operator,
        headroomMm: spec.headroomMm,
        backroomMm: spec.backroomMm,
        sideroomLeftMm: spec.sideroomLeftMm,
        sideroomRightMm: spec.sideroomRightMm,
        operatorServiceMm: spec.operatorServiceMm,
        electrical: spec.electrical,
        planningBasis: spec.planningBasis,
      });
    } else {
      const spec = resolveSectionalSpec(el, model.elements);
      rows.push({
        elementId: el.id,
        mark: el.mark || el.id,
        classId: el.classId ?? OHDOOR_CLASS.sectional,
        widthMm: el.width,
        heightMm: el.height,
        liftType: spec.liftType,
        operator: spec.operator,
        headroomMm: spec.headroomMm,
        backroomMm: spec.backroomMm,
        sideroomLeftMm: spec.sideroomLeftMm,
        sideroomRightMm: spec.sideroomRightMm,
        operatorServiceMm: spec.operatorServiceMm,
        electrical: spec.electrical,
        planningBasis: spec.planningBasis,
      });
    }
  }
  return rows.sort((a, b) => a.mark.localeCompare(b.mark, "en", { numeric: true }));
}

const SHOWCASE_INPUT = z.object({
  levelId: z.string().min(1),
  idPrefix: z.string().min(1).optional(),
  origin: z.object({ x: z.number().finite(), y: z.number().finite() }).optional(),
});

/**
 * Warehouse dock wall showcase: 3 sectional dock doors (standard, high lift, vertical lift)
 * plus 1 rolling coiling service door and an overhead sprinkler main that passes through the
 * high-lift headroom zone while clearing the standard-lift door and vertical-lift bay.
 */
export function buildOhdoorShowcaseCommands(
  levelId: string,
  idPrefix = "ohdoor-demo",
  origin: { readonly x: number; readonly y: number } = { x: 100000, y: 62000 },
): readonly Command[] {
  const id = (suffix: string) => `${idPrefix}-${suffix}`;
  const pt = (dx: number, dy: number) => ({ x: origin.x + dx, y: origin.y + dy });

  const commands: Command[] = [
    {
      type: "create_element",
      elementId: id("wall"),
      kind: "wall",
      levelId,
      size: { thicknessMm: 250, heightMm: 7200 },
      placement: { kind: "line", start: pt(0, 0), end: pt(24000, 0) },
    },
    // Bay 1: Standard-lift sectional door (10'x10', trolley operator)
    ...ohdoorSectionalCommands({
      elementId: id("door-std"),
      typeId: id("type-std"),
      typeName: "Dock Door — Standard Lift 10'-0\" × 10'-0\"",
      hostId: id("wall"),
      mark: "OHD-1",
      s: 3500,
      side: 1,
      widthMm: 3048,
      heightMm: 3048,
      liftType: "standard",
      trackSizeMm: 51,
      trackRadiusMm: 381,
      operator: "trolley",
      operatorVoltageV: 120,
      operatorPhase: "1",
      operatorHp: 0.5,
      planningBasis: OHDOOR_DEFAULT_BASIS,
    }),
    // Bay 2: High-lift sectional door (10'x10', 48" high lift, jackshaft operator)
    ...ohdoorSectionalCommands({
      elementId: id("door-hl"),
      typeId: id("type-hl"),
      typeName: "Dock Door — High Lift 10'-0\" × 10'-0\"",
      hostId: id("wall"),
      mark: "OHD-2",
      s: 9500,
      side: 1,
      widthMm: 3048,
      heightMm: 3048,
      liftType: "high_lift",
      trackSizeMm: 76,
      trackRadiusMm: 381,
      highLiftMm: 1219,
      operator: "jackshaft",
      operatorSide: "right",
      operatorVoltageV: 208,
      operatorPhase: "3",
      operatorHp: 0.75,
      planningBasis: OHDOOR_DEFAULT_BASIS,
    }),
    // Bay 3: Vertical-lift sectional door (10'x10', jackshaft operator)
    ...ohdoorSectionalCommands({
      elementId: id("door-vl"),
      typeId: id("type-vl"),
      typeName: "Dock Door — Vertical Lift 10'-0\" × 10'-0\"",
      hostId: id("wall"),
      mark: "OHD-3",
      s: 15500,
      side: 1,
      widthMm: 3048,
      heightMm: 3048,
      liftType: "vertical_lift",
      trackSizeMm: 76,
      operator: "jackshaft",
      operatorSide: "right",
      operatorVoltageV: 208,
      operatorPhase: "3",
      operatorHp: 1,
      planningBasis: OHDOOR_DEFAULT_BASIS,
    }),
    // Bay 4: Rolling coiling service door (10'x10', overhead hood + jamb guides + jackshaft operator)
    ...ohdoorRollingCommands({
      elementId: id("door-roll"),
      typeId: id("type-roll"),
      typeName: "Service Door — Rolling Coiling 10'-0\" × 10'-0\"",
      hostId: id("wall"),
      mark: "OHD-4",
      s: 21000,
      side: 1,
      widthMm: 3048,
      heightMm: 3048,
      operator: "jackshaft",
      operatorSide: "right",
      operatorVoltageV: 208,
      operatorPhase: "3",
      operatorHp: 0.75,
      planningBasis: OHDOOR_DEFAULT_BASIS,
    }),
    // Overhead cold-water main at y = +1925 mm inside wall, z = 4795 mm (pipe bottom = 4738 mm):
    // - Clears OHD-1 standard lift headroom (headroom top = 3048 + 483 = 3531 mm)
    // - Clears OHD-2 high-lift steel tracks by ~42 mm (track top = 4695.5 mm) while intruding ~63 mm into headroom (top = 4801 mm)!
    // - Clears OHD-3 vertical lift (backroom/headroom depth = 600 mm from wall face)
    // - Clears OHD-4 rolling hood (hood clearance depth = 584 mm from wall face)
    {
      type: "route_run",
      idPrefix: id("pipe"),
      levelId,
      domain: "pipe",
      size: { shape: "pipe", nominalMm: 101.6, material: "black_steel" },
      elevationMm: 4795,
      insulation: null,
      system: { id: id("cw-main"), kind: "domestic_cold_water", name: "Dock cold water main" },
      points: [pt(1500, 1925), pt(22500, 1925)],
    },
  ];

  // Add a dedicated Showcase plan view + sheet when invoked with the default Showcase prefix.
  if (idPrefix === "ohdoor-demo") {
    commands.push(
      {
        type: "create_view",
        viewId: id("view-plan"),
        name: "Warehouse Dock Doors — Plan & Clearances",
        viewType: "floor_plan",
        crop: { min: pt(-1500, -1500), max: pt(25500, 6500) },
        props: { level: "Level 1", scale: 48, discipline: "architecture", viewTopMm: 7500, cutHeightMm: 1200, visualStyle: "hidden_line" },
      },
      {
        type: "create_sheet",
        sheetId: id("sheet-a110"),
        number: "A-110",
        name: "OVERHEAD DOORS — SECTIONAL & ROLLING CLEARANCES",
        discipline: "architecture",
        group: "Architectural",
        sortOrder: 110,
      },
      {
        type: "place_viewport",
        viewportId: id("vp-plan"),
        sheetId: id("sheet-a110"),
        viewId: id("view-plan"),
        center: { x: 420, y: 270 },
      },
      {
        type: "create_text_note",
        itemId: id("note-summary"),
        ownerId: id("sheet-a110"),
        at: { x: 55, y: 495 },
        width: 560,
        textSize: 4,
        paragraphs: [
          { runs: [{ text: "OVERHEAD DOORS ADD-ON (08 33 00 / 08 36 00) — GENERIC PLANNING CLEARANCES", bold: true }] },
          { runs: [{ text: "OHD-1 Standard Lift  |  OHD-2 High Lift (48 in.)  |  OHD-3 Vertical Lift  |  OHD-4 Rolling Coiling Door" }] },
          { runs: [{ text: "The 4 in. overhead pipe at 4795 mm clears OHD-1, OHD-3 and OHD-4, misses OHD-2 steel tracks, and triggers clearance-intrusion in OHD-2's high-lift headroom zone." }] },
          { runs: [{ text: "All clearance values are generic planning defaults — verify against project and manufacturer submittal." }] },
        ],
      },
    );
  }

  return commands;
}

export const OHDOOR_READS: readonly PackReadDef[] = [
  {
    id: OHDOOR_READ.schedule,
    label: "Overhead door schedule: sectional and rolling doors with lift type, operator, generic planning clearances and electrical load",
    run: (model, _input, scope) => {
      const missing = ["opening", "element_type"].filter((kind) => scope !== undefined && !scope.holdsAll(kind));
      if (missing.length) return { refused: "Request all records of these kinds to read the overhead door schedule: " + missing.join(", ") };
      return { planningBasis: OHDOOR_DEFAULT_BASIS, rows: buildOhdoorSchedule(model) };
    },
  },
  {
    id: OHDOOR_READ.showcaseCommands,
    label: "Overhead doors Showcase: warehouse wall with standard, high-lift, vertical-lift sectional doors, rolling coiling door and coordination pipe",
    run: (model, input) => {
      const parsed = SHOWCASE_INPUT.safeParse(input);
      if (!parsed.success) {
        return {
          refused: `${OHDOOR_READ.showcaseCommands} input: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
        };
      }
      const lvl = model.elements[parsed.data.levelId];
      if (!lvl || lvl.kind !== "level") {
        return { refused: `No level ${parsed.data.levelId} found in the current read scope.` };
      }
      return {
        commands: buildOhdoorShowcaseCommands(parsed.data.levelId, parsed.data.idPrefix, parsed.data.origin),
      };
    },
  },
];
