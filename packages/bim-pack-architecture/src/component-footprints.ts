import { componentBaseMm, componentPlanOutline, DEFAULT_CUT_HEIGHT_MM, disciplineCovers, peerReads, VIEW_COMPONENT_FOOTPRINTS_FEATURE, type BimElement, type ClassPlanGraphicsRow, type ViewGraphicsRow } from "@permitzip/bim-kernel";
import { z } from "zod";

/**
 * Furniture and casework footprints in floor plans: the outline of a piece seen below the cut plane, dashed
 * when the whole piece is above it (an upper cabinet).
 *
 * A plan draws them only when it stores the setting, so a drawing made before the setting existed never
 * changes. A new plan with no discipline, or for the architect, starts with both on.
 */
export interface ComponentFootprints {
  /** Draw furniture. Absent: off. */
  readonly furniture?: boolean;
  /** Draw casework. Absent: off. */
  readonly casework?: boolean;
}

declare module "@permitzip/bim-kernel" {
  interface ViewGraphicsHints {
    /** Floor plans: which component footprints draw. Absent: none (a plan made before the setting). */
    readonly componentFootprints?: ComponentFootprints;
  }
}

/** The `ViewProps` key a plan keeps the setting under. */
export const COMPONENT_FOOTPRINTS_KEY = "componentFootprints";

const schema = z.object({ furniture: z.boolean().optional(), casework: z.boolean().optional() }).strict();

/** What a plan draws, with every absent switch off. */
export function componentFootprintsOf(props: { readonly componentFootprints?: ComponentFootprints } | undefined): Required<ComponentFootprints> {
  const stored = props?.componentFootprints;
  return { furniture: stored?.furniture === true, casework: stored?.casework === true };
}

/**
 * The record to store when some switches change: the plan's own, plus the change. A switch nobody has set stays
 * unset, since storing it as off would say someone chose that. Anything in a damaged record that isn't a switch
 * set on or off is dropped.
 */
export function changedComponentFootprints(props: { readonly componentFootprints?: ComponentFootprints } | undefined, change: ComponentFootprints): ComponentFootprints {
  const { furniture, casework } = props?.componentFootprints ?? {};
  const { furniture: nextFurniture, casework: nextCasework } = change;
  return {
    ...(typeof furniture === "boolean" ? { furniture } : {}),
    ...(typeof casework === "boolean" ? { casework } : {}),
    ...(nextFurniture === undefined ? {} : { furniture: nextFurniture }),
    ...(nextCasework === undefined ? {} : { casework: nextCasework }),
  };
}

const draws = (el: BimElement, props: { readonly componentFootprints?: ComponentFootprints } | undefined): boolean => {
  if (el.kind !== "component") return false;
  const shown = componentFootprintsOf(props);
  return el.category === "furniture" ? shown.furniture : el.category === "casework" && shown.casework;
};

/** Keeps the setting on the view. The outlines draw with their elements, so each follows its own phase, category and tone. */
export const COMPONENT_FOOTPRINT_VIEW_ROW: ViewGraphicsRow = {
  id: "architecture.component_footprints",
  label: "Furniture and casework footprints",
  hintsKey: COMPONENT_FOOTPRINTS_KEY,
  order: 0,
  draw: () => {},
  hintsSchema: schema,
  hintsRefusal: (_hints, viewType) => {
    if (viewType !== "floor_plan") return "Furniture and casework footprints draw on floor plans. Set them on a floor plan.";
    if (!peerReads(VIEW_COMPONENT_FOOTPRINTS_FEATURE)) return "Furniture and casework footprints can't be saved yet: the model server this model is open on is an older version. Try again once it is updated.";
    return null;
  },
  newViewHints: ({ viewType, discipline }) =>
    viewType === "floor_plan" && (discipline === undefined || disciplineCovers("architecture", discipline)) && peerReads(VIEW_COMPONENT_FOOTPRINTS_FEATURE)
      ? { furniture: true, casework: true }
      : null,
  drawsBox: (el, hints) => {
    const stored = schema.safeParse(hints);
    return stored.success && draws(el, { componentFootprints: stored.data });
  },
};

export const COMPONENT_FOOTPRINT_PLAN_GRAPHICS: ClassPlanGraphicsRow = {
  classId: "arch.component",
  label: "Furniture and casework footprints",
  planGraphics: (el, ctx) => {
    if (el.kind !== "component" || ctx.lookingUp || !draws(el, ctx.viewHints)) return null;
    // The same base the 3D view stands the piece on. A plan of every level has no one cut plane: each piece reads its own floor's.
    const cutMm = (ctx.levelId === "" ? undefined : ctx.cutHeightMmOf?.(el)) ?? DEFAULT_CUT_HEIGHT_MM;
    const overhead = componentBaseMm(el) >= cutMm;
    return [{ form: "polyline", points: componentPlanOutline(el), closed: true, pen: "thin", ...(overhead ? { dash: "hidden" } : {}) }];
  },
};
