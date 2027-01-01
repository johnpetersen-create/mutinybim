import { PARAM_UNIT_BINDINGS } from "@permitzip/bim-units";
import { newWorkReader } from "../../cost/phase-work";
import { livePartType } from "../../parts";
import { partDisplayName } from "../../part-display-name";
import { partOrderBy, partStageNeed, runSegmentOrderBy } from "../../qto/long-lead-timeline";
import { measureElement } from "../../qto/measure";
import { PRODUCT_SELECTION_STATES, productValues } from "../../qto/product-values";
import { runSegmentProduct } from "../../qto/run-bill-of-materials";
import { systemRunFields } from "./system-run-fields";
import { BUILTIN_CLASSES } from "../../registry/builtin";
import type { ClassId, FieldProvider } from "../../registry/types";
import { segmentAxisLengthMm } from "../../routing/geometry";
import { sizeLabel } from "../../routing/rules";
import type { BimElement } from "../../types";
import { locked, textOrNull } from "./support";

/**
 * Placement fields every part class shares: whether it is drawn yet
 * ("Placed" / "Not placed yet", ROADMAP F1) and, for a planned part, the
 * level it will probably go on. A schedule filtered on Placement is the
 * "Not placed yet" list as a table.
 */

export const PLACEMENT_PLACED = "Placed";
export const PLACEMENT_PLANNED = "Not placed yet";
/** Built by the job, or there before it (the Existing phase, or an earlier one). */
export const WORK_NEW = "New";
export const WORK_EXISTING = "Existing";

/** Every class a part is recognised as (registry/builtin.ts part categories). */
export const PART_CLASSES: readonly ClassId[] = [
  "mep.mechanical_equipment",
  "mep.air_terminal",
  "mep.duct_accessory",
  "mep.pipe_accessory",
  "mep.plumbing_fixture",
  "mep.electrical_equipment",
  "mep.electrical_device",
  "mep.lighting_fixture",
  "gen.generic_model",
];

/** Every built-in run-segment class, derived from recognition rules so the kernel names no trades. */
const RUN_CLASSES: readonly ClassId[] = BUILTIN_CLASSES.filter((c) => c.recognize?.elementKinds?.includes("run_segment")).map((c) => c.id);
const TIMELINE_CLASSES: readonly ClassId[] = [...PART_CLASSES, ...RUN_CLASSES];

const PLACE_IT = "Place it from Not placed yet, or take it off the drawing with Unplace.";

function placementText(el: BimElement): string | null {
  if (el.kind !== "part") return null;
  return el.planned === undefined ? PLACEMENT_PLACED : PLACEMENT_PLANNED;
}

// A placed part's product fields must exist in the schema even when no family
// has declared optional product parameters. The schedule registry reader records
// each part's type ID, so filtered rows can be reconsidered when that type changes.
const productField = {
  classes: PART_CLASSES,
  group: "Identity",
  deps: { trackedKinds: ["part_type"] },
  writer: locked("Edit the part type to change its product information."),
} as const;

// Read the part's stage record and its type: re-read when either changes.
const stageField = {
  classes: PART_CLASSES,
  group: "Construction",
  deps: { trackedKinds: ["part_type", "construction_stage"] },
  writer: locked("Assign the part to a 4D stage, or edit the stage's planned start or the type's lead time."),
} as const;

// Unified long-lead timeline fields shared by placed parts and run segments (#2285).
const timelineProductField = {
  classes: TIMELINE_CLASSES,
  group: "Identity",
  deps: { trackedKinds: ["part_type", "mep_system"] },
  writer: locked("Edit the part type or run system product information."),
} as const;

const timelineStageField = {
  classes: TIMELINE_CLASSES,
  group: "Construction",
  deps: { trackedKinds: ["part_type", "mep_system", "construction_stage"] },
  writer: locked("Assign the element to a 4D stage, or edit the stage's planned start or the stored lead time."),
} as const;

function segmentLengthM(elements: Readonly<Record<string, BimElement>>, el: BimElement): number | null {
  if (el.kind !== "run_segment") return null;
  const m = measureElement(elements, el);
  const primary = m?.rule.measures.find((d) => d.primary) ?? m?.rule.measures[0];
  const v = primary ? m?.values[primary.key] : undefined;
  return typeof v === "number" && Number.isFinite(v) ? v : segmentAxisLengthMm(el) / 1000;
}

export const PLACEMENT_FIELD_PROVIDER: FieldProvider = {
  id: "placement",
  fields: [
    {
      path: "placement",
      label: "Placement",
      classes: PART_CLASSES,
      valueType: "choice",
      choices: [PLACEMENT_PLACED, PLACEMENT_PLANNED],
      writer: locked(PLACE_IT),
      group: "Location",
      description: "Placed: drawn in the model. Not placed yet: it exists (circuits, schedules, one-line) but nobody has drawn it.",
      read: (el) => placementText(el),
    },
    {
      path: "planned_level",
      label: "Planned level",
      classes: PART_CLASSES,
      valueType: "text",
      writer: locked(PLACE_IT),
      deps: { elementKinds: ["level"] },
      group: "Location",
      description: "The level a part that isn't placed yet will probably go on.",
      read: (el, ctx) => {
        if (el.kind !== "part" || el.planned?.levelHint === undefined) return null;
        const level = ctx.elements[el.planned.levelHint];
        return level?.kind === "level" ? textOrNull(level.name) : null;
      },
    },
    {
      ...productField, path: "part_type_id", label: "Part type ID", valueType: "text",
      read: (el, ctx) => el.kind === "part" && livePartType(ctx.elements, el) ? el.typeId : null,
    },
    {
      ...productField, path: "product_manufacturer", label: "Product manufacturer", valueType: "text",
      read: (el, ctx) => {
        const t = el.kind === "part" && livePartType(ctx.elements, el);
        return t ? productValues(t.definition.typeValues).manufacturer : null;
      },
    },
    {
      ...productField, path: "product_model", label: "Selected product model", valueType: "text",
      read: (el, ctx) => {
        const t = el.kind === "part" && livePartType(ctx.elements, el);
        if (!t) return null;
        const product = productValues(t.definition.typeValues);
        return product.manufacturer ? product.model : null;
      },
    },
    {
      ...productField, path: "product_selection_state", label: "Product selection", valueType: "choice", choices: PRODUCT_SELECTION_STATES,
      read: (el, ctx) => {
        const t = el.kind === "part" && livePartType(ctx.elements, el);
        return t ? productValues(t.definition.typeValues).selectionState : null;
      },
    },
    {
      ...productField, path: "product_display", label: "Product", valueType: "text",
      read: (el, ctx) => {
        const t = el.kind === "part" && livePartType(ctx.elements, el);
        return t ? productValues(t.definition.typeValues).productSummary : null;
      },
    },
    {
      ...productField, path: "sourced_lead_weeks", label: "Sourced lead time (weeks)", valueType: "quantity", ...PARAM_UNIT_BINDINGS.none,
      read: (el, ctx) => {
        const t = el.kind === "part" && livePartType(ctx.elements, el);
        return t ? productValues(t.definition.typeValues).weeks : null;
      },
    },
    // The 4D stage a part is in and the date its type must be ordered by (#2285 long-lead timeline).
    {
      ...stageField, path: "construction_stage_name", label: "Construction stage", valueType: "text",
      description: "The 4D construction stage the part is assigned to.",
      read: (el, ctx) => (el.kind === "part" ? partStageNeed(ctx.elements, el, ctx.trackRead)?.stageName ?? null : null),
    },
    {
      ...stageField, path: "stage_need_by", label: "Need by (stage start)", valueType: "text",
      description: "The planned start of the part's 4D stage (YYYY-MM-DD): the date it is needed on site.",
      read: (el, ctx) => (el.kind === "part" ? partStageNeed(ctx.elements, el, ctx.trackRead)?.plannedStart ?? null : null),
    },
    {
      ...stageField, path: "lead_order_by", label: "Order by", valueType: "text",
      description: "The stage's planned start less the type's stored lead time, in weeks (YYYY-MM-DD). Empty with no stage date or no sourced lead time.",
      read: (el, ctx) => partOrderBy(ctx.elements, el, ctx.trackRead),
    },
    // Unified long-lead timeline fields spanning placed parts and run segments (#2285).
    {
      ...timelineProductField, path: "timeline_item_key", label: "Timeline item key", valueType: "text",
      read: (el, ctx) => {
        if (el.kind === "part") {
          if (el.planned !== undefined) return null;
          ctx.trackRead?.(el.typeId);
          return livePartType(ctx.elements, el) ? `part:${el.typeId}` : null;
        }
        if (el.kind === "run_segment") {
          const product = runSegmentProduct(ctx.elements, el, ctx.trackRead);
          if (!product) return null;
          return product.hasSizeOverrides ? `run:${el.systemId}:${product.size}` : `run:${el.systemId}`;
        }
        return null;
      },
    },
    {
      ...timelineProductField, path: "timeline_family", label: "Family / System", valueType: "text",
      read: (el, ctx) => {
        if (el.kind === "part") {
          ctx.trackRead?.(el.typeId);
          const t = livePartType(ctx.elements, el);
          return t ? textOrNull(t.definition.familyName) : null;
        }
        if (el.kind === "run_segment") {
          const product = runSegmentProduct(ctx.elements, el, ctx.trackRead);
          return product ? textOrNull(product.system.name) : null;
        }
        return null;
      },
    },
    {
      ...timelineProductField, path: "timeline_type", label: "Type / Size", valueType: "text",
      deps: { trackedKinds: ["part_type", "mep_system"], elementKinds: ["run_segment", "organization"] },
      read: (el, ctx) => {
        if (el.kind === "part") {
          ctx.trackRead?.(el.typeId);
          const t = livePartType(ctx.elements, el);
          return t ? textOrNull(partDisplayName(t.definition, ctx.unitSystem)) : null;
        }
        if (el.kind === "run_segment") {
          const product = runSegmentProduct(ctx.elements, el, ctx.trackRead);
          if (!product) return null;
          if (product.hasSizeOverrides) return textOrNull(sizeLabel(el.size, ctx.unitSystem));
          // The sizes to buy: what was there before the job names its own size only.
          const runs = newWorkReader(ctx.elements)(el) ? systemRunFields(ctx.elements, el.systemId, "new") : null;
          return textOrNull(runs?.sizes ?? sizeLabel(el.size, ctx.unitSystem));
        }
        return null;
      },
    },
    {
      ...timelineProductField, path: "timeline_product_display", label: "Product", valueType: "text",
      read: (el, ctx) => {
        if (el.kind === "part") {
          ctx.trackRead?.(el.typeId);
          const t = livePartType(ctx.elements, el);
          return t ? productValues(t.definition.typeValues).productSummary : null;
        }
        if (el.kind === "run_segment") {
          return runSegmentProduct(ctx.elements, el, ctx.trackRead)?.productSummary ?? null;
        }
        return null;
      },
    },
    {
      ...timelineProductField, path: "timeline_product_selection_state", label: "Product selection", valueType: "choice", choices: PRODUCT_SELECTION_STATES,
      read: (el, ctx) => {
        if (el.kind === "part") {
          ctx.trackRead?.(el.typeId);
          const t = livePartType(ctx.elements, el);
          return t ? productValues(t.definition.typeValues).selectionState : null;
        }
        if (el.kind === "run_segment") {
          return runSegmentProduct(ctx.elements, el, ctx.trackRead)?.selectionState ?? null;
        }
        return null;
      },
    },
    {
      ...timelineProductField, path: "timeline_lead_weeks", label: "Sourced lead time (weeks)", valueType: "quantity", ...PARAM_UNIT_BINDINGS.none,
      read: (el, ctx) => {
        if (el.kind === "part") {
          ctx.trackRead?.(el.typeId);
          const t = livePartType(ctx.elements, el);
          return t ? productValues(t.definition.typeValues).weeks : null;
        }
        if (el.kind === "run_segment") {
          return runSegmentProduct(ctx.elements, el, ctx.trackRead)?.weeks ?? null;
        }
        return null;
      },
    },
    {
      ...timelineProductField, path: "timeline_lead_source", label: "Lead time source", valueType: "text",
      read: (el, ctx) => {
        if (el.kind === "part") {
          ctx.trackRead?.(el.typeId);
          const t = livePartType(ctx.elements, el);
          if (!t) return null;
          const p = productValues(t.definition.typeValues);
          return p.weeks !== null ? p.source : null;
        }
        if (el.kind === "run_segment") {
          const p = runSegmentProduct(ctx.elements, el, ctx.trackRead);
          return p && p.weeks !== null ? p.source : null;
        }
        return null;
      },
    },
    {
      ...timelineStageField, path: "timeline_stage_name", label: "Construction stage", valueType: "text",
      read: (el, ctx) => (el.kind === "part" || el.kind === "run_segment" ? partStageNeed(ctx.elements, el, ctx.trackRead)?.stageName ?? null : null),
    },
    {
      ...timelineStageField, path: "timeline_need_by", label: "Need by (stage start)", valueType: "text",
      read: (el, ctx) => (el.kind === "part" || el.kind === "run_segment" ? partStageNeed(ctx.elements, el, ctx.trackRead)?.plannedStart ?? null : null),
    },
    {
      ...timelineStageField, path: "timeline_order_by", label: "Order by", valueType: "text",
      read: (el, ctx) => {
        if (el.kind === "part") {
          ctx.trackRead?.(el.typeId);
          return partOrderBy(ctx.elements, el, ctx.trackRead);
        }
        if (el.kind === "run_segment") return runSegmentOrderBy(ctx.elements, el, ctx.trackRead);
        return null;
      },
    },
    {
      ...timelineProductField, path: "timeline_part_family", label: "Timeline part family", valueType: "text",
      read: (el, ctx) => {
        if (el.kind === "part") {
          ctx.trackRead?.(el.typeId);
          const t = livePartType(ctx.elements, el);
          return t ? textOrNull(t.definition.familyName) : null;
        }
        return el.kind === "run_segment" ? "__run__" : null;
      },
    },
    {
      ...timelineProductField, path: "timeline_run_kind", label: "Timeline run system kind", valueType: "text",
      read: (el, ctx) => {
        if (el.kind === "run_segment") {
          const p = runSegmentProduct(ctx.elements, el, ctx.trackRead);
          return p ? textOrNull(String(p.system.systemKind)) : null;
        }
        return el.kind === "part" ? "__part__" : null;
      },
    },
    {
      path: "timeline_run_length",
      label: "Run length",
      classes: TIMELINE_CLASSES,
      valueType: "quantity",
      kind: "length",
      unit: "m",
      aggregation: "sum",
      writer: locked("Measured from the run geometry."),
      group: "Quantities",
      read: (el, ctx) => segmentLengthM(ctx.elements, el),
    },
    {
      path: "new_or_existing",
      label: "New or existing",
      classes: TIMELINE_CLASSES,
      valueType: "choice",
      choices: [WORK_NEW, WORK_EXISTING],
      deps: { elementKinds: ["organization"] },
      writer: locked("Change the phase it was created in."),
      group: "Construction",
      description: "New: the job builds it. Existing: it was there before the job, whether it stays or is demolished.",
      read: (el, ctx) => (el.kind === "part" || el.kind === "run_segment" ? (newWorkReader(ctx.elements)(el) ? WORK_NEW : WORK_EXISTING) : null),
    },
  ],
};
