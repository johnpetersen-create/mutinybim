import { PARAM_UNIT_BINDINGS } from "@permitzip/bim-units";
import { partOrderBy, partStageNeed } from "../../qto/long-lead-timeline";
import { productValues } from "../../qto/product-values";
import type { ClassId, FieldProvider } from "../../registry/types";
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
      read: (el, ctx) => el.kind === "part" && ctx.elements[el.typeId]?.kind === "part_type" ? el.typeId : null,
    },
    {
      ...productField, path: "product_manufacturer", label: "Product manufacturer", valueType: "text",
      read: (el, ctx) => {
        const t = el.kind === "part" && ctx.elements[el.typeId];
        return t && t.kind === "part_type" ? productValues(t.definition.typeValues).manufacturer : null;
      },
    },
    {
      ...productField, path: "product_model", label: "Selected product model", valueType: "text",
      read: (el, ctx) => {
        const t = el.kind === "part" && ctx.elements[el.typeId];
        if (!t || t.kind !== "part_type") return null;
        const product = productValues(t.definition.typeValues);
        return product.manufacturer ? product.model : null;
      },
    },
    {
      ...productField, path: "sourced_lead_weeks", label: "Sourced lead time (weeks)", valueType: "quantity", ...PARAM_UNIT_BINDINGS.none,
      read: (el, ctx) => {
        const t = el.kind === "part" && ctx.elements[el.typeId];
        return t && t.kind === "part_type" ? productValues(t.definition.typeValues).weeks : null;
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
  ],
};
