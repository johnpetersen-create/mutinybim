import { beamSizeComponents, fineLengthText, columnVerticalSpan, lineLengthsMm, memberSectionOutline, DEFAULT_SETTINGS, type BimElement, type FieldProvider, type FieldWriter, type ModelState } from "@permitzip/bim-kernel";
import { activePackSet, elementTypeValue } from "@permitzip/bim-pack/runtime";
import { to, type Quantity } from "@permitzip/bim-units";
import { foundationPart, laidFootingFamily } from "./foundation-layout/footing-links";
import { readFootingButts } from "./footing-butt";
import { outlineExtent, readFootingOutline, readFootingSteps, perimeter, polygonArea } from "./footing-outline";
import { drawnFootingThicknessMm, pedestalHeightMm, pedestalIsRound, pileLengthMm, precastSectionOf } from "./bodies";
import { beamDepthMm, beamLabelOf, STRUCT_KEYS, frameSupportsOf, memberSectionOf, sectionNameOf, type FrameSupports, type FrameFooting } from "./frame";
import { foundationCandidates, hasFootingReaction, LOAD_PATH_READ_KINDS, pedestalFootings, supportBearings, structuralLoadPath, type BeamLoadResult, type ColumnLoadResult, type FootingLoadResult } from "./load-path";
import { evaluateBeamServiceability, STRUCTURAL_SERVICEABILITY_POLICY_DEPS, STRUCTURAL_SERVICEABILITY_READ_KINDS } from "./serviceability";
import { SLAB_TYPE_FIELDS } from "./slab-types";
import { FOUNDATION_INSTANCE_FIELDS, FOUNDATION_TYPE_FIELDS } from "./foundation-types";

/**
 * The structural classes' own fields (beam length/section/loads, column
 * size/height/top-level/section/loads, footing dimensions/thickness/loads),
 * read from the kernel's stored records and cached gravity load path.
 */

type Field = NonNullable<FieldProvider["fields"]>[number];
type Elements = Readonly<Record<string, BimElement>>;

const locked = (reason: string): FieldWriter => ({ kind: "none", reason });
const finite = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const textOrNull = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);
const deflectionRatio = (span: Quantity<"length">, deflection: Quantity<"length">): string => {
  const magnitude = Math.abs(deflection);
  if (!(magnitude > 1e-9)) return "—";
  const ratio = Math.round(span / magnitude);
  if (!Number.isFinite(ratio) || ratio <= 0) return "—";
  return ratio > 9999 ? ">L/9999" : `L/${ratio}`;
};

const READS_TYPE = { elementKinds: ["element_type", "part_type"] } as const;
const READS_PEDESTAL = { elementKinds: ["level", "column", "component", "element_type", "part_type", "organization"] } as const;
// One index per support set, reused for every pedestal schedule row.
const foundationRows = new WeakMap<FrameSupports, {
  byId: ReadonlyMap<string, FrameFooting>;
  columns: ReadonlyMap<string, string[]>;
  pads: ReadonlyMap<string, string>;
}>();
function foundationIndex(elements: Elements) {
  const supports = frameSupportsOf({ elements });
  const hit = foundationRows.get(supports);
  if (hit) return hit;
  const byId = new Map(supports.footings.map(f => [f.id, f]));
  const columns = new Map<string, string[]>();
  const pads = new Map<string, string>(pedestalFootings(supports.footings, { elements }));
  const columnResolvedPads = new Map<string, Set<string>>();
  for (const [id, on] of supportBearings(supports)) {
    if (on?.kind !== "pedestal") continue;
    const col = supports.columnById.get(id);
    const row = columns.get(on.id) ?? [];
    row.push(col?.label ?? id);
    columns.set(on.id, row);
    if (col) {
      for (const pad of foundationCandidates(supports.footings, col, { elements })) {
        let set = columnResolvedPads.get(on.id);
        if (!set) columnResolvedPads.set(on.id, (set = new Set<string>()));
        set.add(pad.id);
      }
    }
  }
  for (const [pedId, padIds] of columnResolvedPads) {
    if (padIds.size === 1) {
      const [onlyPad] = padIds;
      if (onlyPad) pads.set(pedId, onlyPad);
    } else {
      pads.delete(pedId);
    }
  }
  for (const names of columns.values()) names.sort();
  const index = { byId, columns, pads };
  foundationRows.set(supports, index);
  return index;
}
const pedestalSupport = (els: Elements, el: BimElement) => foundationIndex(els).byId.get(el.id);
const READS_FRAME = { elementKinds: LOAD_PATH_READ_KINDS } as const;
const READS_SERVICEABILITY = { elementKinds: STRUCTURAL_SERVICEABILITY_READ_KINDS, policy: STRUCTURAL_SERVICEABILITY_POLICY_DEPS } as const;

interface LoadPathIndex {
  readonly beams: ReadonlyMap<string, BeamLoadResult>;
  readonly columns: ReadonlyMap<string, ColumnLoadResult>;
  readonly footings: ReadonlyMap<string, FootingLoadResult>;
}

const loadPathCache = new WeakMap<Elements, WeakMap<object, Map<number, LoadPathIndex>>>();

function loadPathFor(elements: Elements, connectorToleranceMm = DEFAULT_SETTINGS.connectorToleranceMm): LoadPathIndex {
  const packSet = activePackSet();
  let bySet = loadPathCache.get(elements);
  if (!bySet) {
    bySet = new WeakMap();
    loadPathCache.set(elements, bySet);
  }
  let byTolerance = bySet.get(packSet);
  if (!byTolerance) {
    byTolerance = new Map();
    bySet.set(packSet, byTolerance);
  }
  const hit = byTolerance.get(connectorToleranceMm);
  if (hit) return hit;
  const model: ModelState = { modelId: "", revision: 0 as ModelState["revision"], settings: { ...DEFAULT_SETTINGS, connectorToleranceMm }, elements: elements as ModelState["elements"], connections: [] };
  const result = structuralLoadPath(model);
  // A member nothing was counted on has no calculated force: its fields are blank, never a printed zero.
  const idx: LoadPathIndex = {
    beams: new Map(result.beams.filter((b) => b.loadCounted).map((b) => [b.id, b] as const)),
    columns: new Map(result.columns.filter((c) => c.loadCounted).map((c) => [c.id, c] as const)),
    footings: new Map([...result.footings, ...result.pedestals].filter(hasFootingReaction).map((f) => [f.id, f] as const)),
  };
  byTolerance.set(connectorToleranceMm, idx);
  return idx;
}

const mmLength = (path: string, label: string, classes: readonly string[], read: (el: BimElement, els: Elements) => number | null, writer: FieldWriter = locked("Edit it in the model."), deps?: Field["deps"]): Field => ({
  path,
  label,
  classes,
  valueType: "quantity",
  kind: "length",
  unit: "mm",
  writer,
  group: "Dimensions",
  ...(deps ? { deps } : {}),
  read: (el, ctx) => finite(read(el, ctx.elements)),
});

const forceField = (path: string, label: string, classes: readonly string[], read: (el: BimElement, idx: LoadPathIndex) => number | null): Field => ({
  path,
  label,
  classes,
  valueType: "quantity",
  kind: "force",
  unit: "N",
  writer: locked("Computed by the gravity load path."),
  group: "Loads",
  deps: READS_FRAME,
  read: (el, ctx) => finite(read(el, loadPathFor(ctx.elements, ctx.connectorToleranceMm))),
});

function sectionDisplayOf(elements: Elements, el: BimElement): string | null {
  const name = sectionNameOf(elements, el);
  if (!name) return null;
  return memberSectionOf(elements, el)?.label ?? name;
}

function columnTopLevelName(elements: Elements, el: BimElement): string | null {
  if (el.kind !== "column") return null;
  const p = el.placement;
  if (p && (p.kind === "point" || p.kind === "line") && p.topLevelId !== undefined) {
    const top = elements[p.topLevelId];
    return top?.kind === "level" ? top.name : p.topLevelId;
  }
  if (typeof el.height === "number" && el.height > 0) return "Unconnected";
  const span = columnVerticalSpan(elements, el, 0);
  if (span.topLevelId) {
    const top = elements[span.topLevelId];
    return top?.kind === "level" ? top.name : span.topLevelId;
  }
  return "Unconnected";
}

export const STRUCTURAL_FIELD_PROVIDER: FieldProvider = {
  id: "struct.members",
  fields: [
    // Slab type, direct note and tag fields (slab-types.ts)
    ...SLAB_TYPE_FIELDS,
    // Foundation construction types and the marks, mismatch and concrete groups read from them (foundation-types.ts)
    ...FOUNDATION_TYPE_FIELDS,
    ...FOUNDATION_INSTANCE_FIELDS,
    // Original four fields (paths, labels, and groups preserved)
    mmLength("length", "Length", ["struct.beam"], (el) => (el.kind === "beam" ? lineLengthsMm(el).lengthMm : null), locked("Drag the beam's ends.")),
    mmLength("width", "Width", ["struct.column", "struct.footing", "struct.pedestal"], (el) => (el.kind === "column" ? el.size.x : el.kind === "component" ? outlineExtent(el.values, el.size).x : null)),
    mmLength("depth", "Depth", ["struct.column", "struct.footing", "struct.pedestal"], (el) => (el.kind === "column" ? el.size.y : el.kind === "component" ? outlineExtent(el.values, el.size).y : null)),
    { path: "material", label: "Material", classes: ["struct.column"], valueType: "choice", choices: ["concrete", "steel"], writer: locked("Edit it in the model."), group: "Identity", read: (el) => (el.kind === "column" ? el.material : null) },

    // Column height, level constraints & section metadata
    mmLength("height", "Height", ["struct.column"], (el, els) => (el.kind === "column" ? columnVerticalSpan(els, el, 0).heightMm : null), locked("Edit the column's top level or height in the model."), { elementKinds: ["level"] }),
    { path: "top_level", label: "Top level", classes: ["struct.column"], valueType: "text", writer: locked("Edit the column's top level in the model."), group: "Location", deps: { elementKinds: ["level"] }, read: (el, ctx) => columnTopLevelName(ctx.elements, el) },
    mmLength("base_offset", "Base offset", ["struct.column"], (el) => (el.kind === "column" && el.placement?.kind === "point" ? el.placement.offsetMm : null)),
    mmLength("top_offset", "Top offset", ["struct.column"], (el) => (el.kind === "column" && (el.placement?.kind === "point" || el.placement?.kind === "line") ? (el.placement.topOffsetMm ?? 0) : null)),
    { path: "section", label: "Section", classes: ["struct.column", "struct.beam"], valueType: "text", writer: locked("Set struct.section on the member or its type."), group: "Structural", deps: READS_TYPE, read: (el, ctx) => sectionDisplayOf(ctx.elements, el) },
    {
      path: "struct.beam_label", label: "Beam label", classes: ["struct.beam"], valueType: "text",
      writer: locked("Set the steel beam's section or the beam's mark on the member or its type."),
      group: "Structural", deps: READS_TYPE, read: (el, ctx) => beamLabelOf(ctx.elements, el),
    },
    { path: "material.id", label: "Material ID", classes: ["struct.beam"], valueType: "text", writer: locked("Set the material on the member or its type."), group: "Identity", deps: READS_TYPE, read: (el, ctx) => textOrNull(elementTypeValue(ctx.elements, el, "material.id")) },
    { path: "grade", label: "Material grade", classes: ["struct.column", "struct.beam"], valueType: "text", writer: locked("Set struct.grade on the member or its type."), group: "Structural", deps: READS_TYPE, read: (el, ctx) => textOrNull(elementTypeValue(ctx.elements, el, "struct.grade")) },
    {
      path: "start_support",
      label: "Start support member id",
      classes: ["struct.beam"],
      valueType: "text",
      key: STRUCT_KEYS.startSupport,
      binding: "instance",
      writer: { kind: "command", command: "set_element_values", argument: STRUCT_KEYS.startSupport },
      group: "Supports",
      description: "Optional explicit receiving girder id. The beam end must meet that girder in plan and elevation within model connector tolerance. A steel beam end here may also name its column or wall for struct.steel_connectivity.",
      deps: READS_FRAME,
      read: (el) => (el.kind === "beam" ? textOrNull(el.values?.[STRUCT_KEYS.startSupport]) : null),
    },
    {
      path: "end_support",
      label: "End support member id",
      classes: ["struct.beam"],
      valueType: "text",
      key: STRUCT_KEYS.endSupport,
      binding: "instance",
      writer: { kind: "command", command: "set_element_values", argument: STRUCT_KEYS.endSupport },
      group: "Supports",
      description: "Optional explicit receiving girder id. The beam end must meet that girder in plan and elevation within model connector tolerance. A steel beam end here may also name its column or wall for struct.steel_connectivity.",
      deps: READS_FRAME,
      read: (el) => (el.kind === "beam" ? textOrNull(el.values?.[STRUCT_KEYS.endSupport]) : null),
    },

    // Read the same width the body uses, including a double tee's selected flange width.
    mmLength(
      "width",
      "Width",
      ["struct.beam"],
      (el, els) => {
        if (el.kind !== "beam") return null;
        if (memberSectionOutline(el)) return el.widthMm ?? null;
        const precast = precastSectionOf(els, el);
        return precast ? to(precast.width, "mm") : beamSizeComponents(els, el).widthMm ?? null;
      },
      locked("Its section or its own stated size sets the width. Change it in the model."),
      READS_TYPE,
    ),
    // Beam nominal depth: its own outline's overall depth, else its section's, else the rectangle it states, as drawn.
    // A steel beam whose section is unresolved draws no body, so a size left from an earlier section is not its depth.
    mmLength(
      "depth",
      "Depth",
      ["struct.beam"],
      (el, els) => (el.kind === "beam" ? beamDepthMm(els, el) : null),
      locked("Its section or its own stated size sets the depth. Change it in the model."),
      READS_TYPE,
    ),
    {
      path: "max_moment",
      label: "Max moment",
      classes: ["struct.beam"],
      valueType: "quantity",
      kind: "moment",
      unit: "N.m",
      writer: locked("Computed by the gravity load path."),
      group: "Loads",
      deps: READS_FRAME,
      read: (el, ctx) => {
        const b = loadPathFor(ctx.elements, ctx.connectorToleranceMm).beams.get(el.id);
        return b ? finite(b.maxMoment) : null;
      },
    },
    forceField("max_shear", "Max shear", ["struct.beam"], (el, idx) => {
      const beam = idx.beams.get(el.id);
      return beam ? finite(beam.maxShear) : null;
    }),
    forceField("end_reaction", "End reaction", ["struct.beam"], (el, idx) => {
      const b = idx.beams.get(el.id);
      return b ? Math.max(b.startReaction.total, b.endReaction.total) : null;
    }),
    {
      path: "max_deflection",
      label: "Total-load max deflection",
      classes: ["struct.beam"],
      valueType: "quantity",
      kind: "length",
      unit: "in",
      writer: locked("Computed by the gravity load path when E and section Ix are set."),
      group: "Loads",
      deps: READS_FRAME,
      read: (el, ctx) => {
        const b = loadPathFor(ctx.elements, ctx.connectorToleranceMm).beams.get(el.id);
        return b?.maxDeflection !== undefined ? finite(to(b.maxDeflection, "in")) : null;
      },
    },
    {
      path: "deflection_ratio",
      label: "Total-load deflection ratio (L/Δ)",
      classes: ["struct.beam"],
      valueType: "text",
      writer: locked("Computed by the gravity load path when E and section Ix are set."),
      group: "Loads",
      deps: READS_FRAME,
      read: (el, ctx) => {
        const b = loadPathFor(ctx.elements, ctx.connectorToleranceMm).beams.get(el.id);
        if (b?.maxDeflection === undefined) return null;
        return deflectionRatio(b.span, b.maxDeflection);
      },
    },
    {
      path: "deflection_input_status",
      label: "Deflection input status",
      classes: ["struct.beam"],
      valueType: "text",
      writer: locked("Computed by the gravity load path from the inputs it could read."),
      group: "Loads",
      deps: READS_FRAME,
      read: (el, ctx) => loadPathFor(ctx.elements, ctx.connectorToleranceMm).beams.get(el.id)?.deflectionInputStatus ?? "Unavailable",
    },
    {
      path: "max_live_deflection",
      label: "Live-load max deflection",
      classes: ["struct.beam"],
      valueType: "quantity",
      kind: "length",
      unit: "in",
      writer: locked("Computed by the gravity load path when E and section Ix are set."),
      group: "Loads",
      deps: READS_FRAME,
      read: (el, ctx) => {
        const b = loadPathFor(ctx.elements, ctx.connectorToleranceMm).beams.get(el.id);
        return b?.maxLiveDeflection !== undefined ? finite(to(b.maxLiveDeflection, "in")) : null;
      },
    },
    {
      path: "live_deflection_ratio",
      label: "Live-load deflection ratio (L/Δ)",
      classes: ["struct.beam"],
      valueType: "text",
      writer: locked("Computed by the gravity load path when E and section Ix are set."),
      group: "Loads",
      deps: READS_FRAME,
      read: (el, ctx) => {
        const b = loadPathFor(ctx.elements, ctx.connectorToleranceMm).beams.get(el.id);
        return b?.maxLiveDeflection === undefined ? null : deflectionRatio(b.span, b.maxLiveDeflection);
      },
    },
    {
      path: "serviceability_status",
      label: "Serviceability status",
      classes: ["struct.beam"],
      valueType: "text",
      writer: locked("Evaluated against the firm/project struct.deflection_limits policy table, design limits, and explicit member criteria."),
      group: "Serviceability",
      deps: READS_SERVICEABILITY,
      read: (el, ctx) => evaluateBeamServiceability(ctx.elements, el, ctx.policy, ctx.connectorToleranceMm).statusLabel,
    },
    {
      path: "serviceability_utilization",
      label: "Serviceability utilization",
      classes: ["struct.beam"],
      valueType: "quantity",
      kind: "dimensionless",
      unit: "1",
      writer: locked("Computed as actual deflection divided by governing allowable deflection from firm/project policy."),
      group: "Serviceability",
      deps: READS_SERVICEABILITY,
      read: (el, ctx) => {
        const ev = evaluateBeamServiceability(ctx.elements, el, ctx.policy, ctx.connectorToleranceMm);
        return ev.governing ? finite(Number(ev.governing.utilization.toFixed(4))) : null;
      },
    },
    {
      path: "serviceability_allowable_deflection",
      label: "Allowable deflection",
      classes: ["struct.beam"],
      valueType: "quantity",
      kind: "length",
      unit: "in",
      writer: locked("Governing allowable deflection resolved from firm/project policy criteria."),
      group: "Serviceability",
      deps: READS_SERVICEABILITY,
      read: (el, ctx) => {
        const ev = evaluateBeamServiceability(ctx.elements, el, ctx.policy, ctx.connectorToleranceMm);
        return ev.governing ? finite(ev.governing.allowableDeflectionIn) : null;
      },
    },
    {
      path: "serviceability_governing_criterion",
      label: "Governing serviceability criterion",
      classes: ["struct.beam"],
      valueType: "text",
      writer: locked("Governing deflection limit criterion and policy source."),
      group: "Serviceability",
      deps: READS_SERVICEABILITY,
      read: (el, ctx) => {
        const ev = evaluateBeamServiceability(ctx.elements, el, ctx.policy, ctx.connectorToleranceMm);
        return ev.governing ? ev.governing.source : ev.reason;
      },
    },

    mmLength("diameter", "Diameter", ["struct.pile"], (el) => (el.kind === "component" ? el.size.x : null)),
    mmLength(
      "pile_length",
      "Pile length",
      ["struct.pile"],
      (el, els) => (el.kind === "component" ? pileLengthMm(els, el) : null),
      locked("Set struct.pile_length_mm on the pile or its type."),
      READS_TYPE,
    ),

    {
      path: "footing_kind",
      label: "Footing kind",
      classes: ["struct.footing"],
      valueType: "text",
      writer: locked("The footing class determines its kind."),
      group: "Identity",
      read: (el) => {
        if (el.kind !== "component") return null;
        if (el.classId === "struct.pile_cap") return "Pile cap";
        if (el.classId === "struct.footing_pad") return "Pad";
        if (laidFootingFamily(el) === "continuous") {
          const part = foundationPart(el);
          return part === "leg" ? "Step leg" : part === "infill" ? "Step infill" : "Continuous";
        }
        return "Unspecified";
      },
    },
    // Footprint: the exact polygon when stated, else the width × depth rectangle.
    {
      path: "footing_shape",
      label: "Footing shape",
      classes: ["struct.footing"],
      valueType: "text",
      writer: locked("Set struct.footing_outline, or join footings."),
      group: "Identity",
      read: (el) => {
        if (el.kind !== "component") return null;
        const o = readFootingOutline(el.values);
        return o.kind === "ok" ? o.curved ? "Curved" : `Polygonal (${o.points.length} corners)` : o.kind === "invalid" ? "Outline can't be used" : "Rectangular";
      },
    },
    // The pads a strip footing runs into (a link: each keeps its own row).
    {
      path: "butts_to",
      label: "Butts to",
      classes: ["struct.footing"],
      valueType: "text",
      writer: locked("Use building.buttFooting or building.unbuttFooting."),
      group: "Identity",
      deps: { elementKinds: ["component"] },
      read: (el, ctx) => {
        if (el.kind !== "component") return null;
        const b = readFootingButts(el.values);
        if (b.kind === "none") return "";
        if (b.kind === "invalid") return "Link can't be used";
        return b.butts.pads.map((id) => { const e = ctx.elements[id]; const m = e && "values" in e ? (e.values as Record<string, unknown> | undefined)?.mark : undefined; return typeof m === "string" && m ? m : id; }).join(", ");
      },
    },
    // A stepped bottom: the depths a joined footing of different thicknesses keeps, mm below its top.
    {
      path: "bottom_steps",
      label: "Bottom steps",
      classes: ["struct.footing"],
      valueType: "text",
      writer: locked("Join footings of different thickness (building.joinFootings) to make a stepped bottom."),
      group: "Dimensions",
      read: (el, ctx) => {
        if (el.kind !== "component") return null;
        const st = readFootingSteps(el.values);
        if (st.kind === "invalid") return "Steps can't be used";
        return st.kind === "ok" ? `Stepped: ${st.steps.map((s) => fineLengthText(s.thicknessMm, ctx.unitSystem)).join(", ")}` : "One thickness";
      },
    },
    {
      path: "footprint_area",
      label: "Footprint area",
      classes: ["struct.footing"],
      valueType: "quantity",
      kind: "area",
      unit: "m2",
      writer: locked("Edit the footing's size or outline."),
      group: "Dimensions",
      read: (el) => {
        if (el.kind !== "component") return null;
        const o = readFootingOutline(el.values);
        if (o.kind === "invalid") return null;
        return (o.kind === "ok" ? polygonArea(o.points) : Math.abs(el.size.x * el.size.y)) / 1e6;
      },
    },
    mmLength("footprint_perimeter", "Footprint perimeter", ["struct.footing"], (el) => {
      if (el.kind !== "component") return null;
      const o = readFootingOutline(el.values);
      return o.kind === "invalid" ? null : o.kind === "ok" ? perimeter(o.points) : 2 * (Math.abs(el.size.x) + Math.abs(el.size.y));
    }),
    // A stepped footing stores a maximum for its envelope. Only a uniform footing has a single thickness.
    mmLength(
      "thickness",
      "Thickness",
      ["struct.footing"],
      (el, els) => el.kind === "component" && readFootingSteps(el.values).kind === "none" ? drawnFootingThicknessMm(els, el) : null,
      locked("Set struct.footing_thickness_mm on the footing or its type."),
      READS_TYPE,
    ),

    // Foundation pedestals: their own height, shape, elevations and what they stand on and carry. A pedestal is
    // never a "footing" or a "column" in a schedule: `foundation_role` says which it is.
    {
      path: "foundation_role",
      label: "Foundation role",
      classes: ["struct.footing", "struct.pedestal"],
      valueType: "text",
      writer: locked("The element's class determines its role."),
      group: "Identity",
      read: (el) => (el.kind === "component" ? (el.classId === "struct.pedestal" || el.category === "pedestal" ? "Pedestal" : "Footing") : null),
    },
    mmLength("pedestal_height", "Pedestal height", ["struct.pedestal"], (el, els) => (el.kind === "component" ? pedestalHeightMm(els, el) : null), locked("Set struct.pedestal_height_mm on the pedestal or its type."), READS_TYPE),
    {
      path: "pedestal_shape",
      label: "Pedestal shape",
      classes: ["struct.pedestal"],
      valueType: "text",
      writer: locked("Set struct.pedestal_shape on the pedestal or its type."),
      group: "Structural",
      deps: READS_TYPE,
      read: (el, ctx) => (el.kind === "component" ? (pedestalIsRound(ctx.elements, el) ? "Round" : "Rectangular") : null),
    },
    mmLength("bottom_elevation", "Bottom elevation", ["struct.pedestal"], (el, els) => pedestalSupport(els, el)?.pedestal?.baseZMm ?? null, locked("Move the pedestal or its level to change its bottom elevation."), READS_PEDESTAL),
    mmLength("top_elevation", "Top elevation", ["struct.pedestal"], (el, els) => pedestalSupport(els, el)?.topZMm ?? null, locked("Change the pedestal's height or bottom elevation to move its top."), READS_PEDESTAL),
    {
      path: "footing_below",
      label: "Footing below",
      classes: ["struct.pedestal"],
      valueType: "text",
      writer: locked("Found from the footing whose plan holds the pedestal's centre and whose top meets its bottom."),
      group: "Relationships",
      deps: READS_PEDESTAL,
      read: (el, ctx) => {
        const index = foundationIndex(ctx.elements);
        const footingId = index.pads.get(el.id);
        return footingId ? index.byId.get(footingId)?.label ?? footingId : null;
      },
    },
    {
      path: "supported_columns",
      label: "Supported columns",
      classes: ["struct.pedestal"],
      valueType: "text",
      writer: locked("Found from the columns that bear on the pedestal."),
      group: "Relationships",
      deps: READS_PEDESTAL,
      read: (el, ctx) => {
        return foundationIndex(ctx.elements).columns.get(el.id)?.join(", ") ?? null;
      },
    },

    // Live gravity load path reactions on columns & footings (dead, live, equipment, total)
    forceField("gravity_dead", "Dead load", ["struct.column", "struct.footing", "struct.pedestal"], (el, idx) => idx.columns.get(el.id)?.load.dead ?? idx.footings.get(el.id)?.load.dead ?? null),
    forceField("gravity_live", "Live load", ["struct.column", "struct.footing", "struct.pedestal"], (el, idx) => idx.columns.get(el.id)?.load.live ?? idx.footings.get(el.id)?.load.live ?? null),
    forceField("gravity_equipment", "Equipment load", ["struct.column", "struct.footing", "struct.pedestal"], (el, idx) => idx.columns.get(el.id)?.load.equipment ?? idx.footings.get(el.id)?.load.equipment ?? null),
    forceField("gravity_total", "Gravity load", ["struct.column", "struct.footing", "struct.pedestal"], (el, idx) => idx.columns.get(el.id)?.load.total ?? idx.footings.get(el.id)?.load.total ?? null),
  ],
};
