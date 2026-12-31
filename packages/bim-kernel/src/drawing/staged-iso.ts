// SPDX-License-Identifier: Apache-2.0
import type { Command } from "../commands";

/**
 * Shared staged isometric picture primitives used by assembly install sheets
 * (#2288) and prefabricated spool sheets (#2293).
 *
 * Trade-neutral: computes orthographic south-west isometric scale fitting,
 * per-step hidden/greyed/hatched visibility sets, and the standard saved 3D
 * view + viewport command sequence so every staged-view consumer shares one
 * rule instead of duplicating geometry or visibility logic.
 */

/** A 3D crop box as `create_3d_view` takes it, model mm. */
export interface IsometricCropBox {
  readonly center: { readonly x: number; readonly y: number; readonly z: number };
  readonly halfSize: { readonly x: number; readonly y: number; readonly z: number };
  readonly rotationDeg: number;
}

/** Paper-space placement rectangle for one isometric picture, paper mm (top-left origin). */
export interface IsometricCell {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** Standard drawing scales (model units per paper unit) tried in ascending order. */
export const DEFAULT_ISOMETRIC_SCALES = [4, 8, 12, 16, 24, 32, 48, 64, 96, 128, 192] as const;

export interface FitIsometricScaleOptions {
  /** Allowed standard scale denominators, ascending. Defaults to `DEFAULT_ISOMETRIC_SCALES`. */
  readonly scales?: readonly number[];
  /** Horizontal fill factor within `cell.width` (0..1). Defaults to 0.85. */
  readonly widthFill?: number;
  /** Vertical fill factor within `cell.height` (0..1). Defaults to 0.75. */
  readonly heightFill?: number;
  /**
   * When true and the box still overflows the largest scale in `scales`,
   * fall back to `Math.ceil(needed)` (up to `maxScale`, default 100000); when
   * false, clamp to the largest scale in `scales`. Defaults to false.
   */
  readonly allowCustomScale?: boolean;
  readonly maxScale?: number;
}

/**
 * Largest standard scale denominator at which a south-west isometric
 * projection of `cropBox` fits inside `cell`, or null when the cell or
 * computed scale is invalid.
 */
export function fitIsometricScale(
  cropBox: IsometricCropBox,
  cell: IsometricCell,
  options: FitIsometricScaleOptions = {},
): number | null {
  if (![cell.x, cell.y, cell.width, cell.height].every(Number.isFinite) || cell.width <= 0 || cell.height <= 0) {
    return null;
  }
  const scales = options.scales ?? DEFAULT_ISOMETRIC_SCALES;
  const widthFill = options.widthFill ?? 0.85;
  const heightFill = options.heightFill ?? 0.75;
  const maxScale = options.maxScale ?? 100000;
  // South-west isometric projection of the crop box:
  // (x + y) across at cos 30 deg, (x + y) sin 30 deg plus z high.
  const across = 2 * (cropBox.halfSize.x + cropBox.halfSize.y);
  const width = across * Math.cos(Math.PI / 6);
  const height = across * Math.sin(Math.PI / 6) + 2 * cropBox.halfSize.z;
  const needed = Math.max(width / (cell.width * widthFill), height / (cell.height * heightFill));
  if (!Number.isFinite(needed) || needed > maxScale) return null;
  const chosen = scales.find((s) => s >= needed);
  if (chosen !== undefined) return chosen;
  if (options.allowCustomScale) return Math.max(1, Math.ceil(needed));
  return scales[scales.length - 1] ?? 192;
}

/** Per-step element visibility breakdown for a staged assembly or spool sequence. */
export interface StagedStepVisibility {
  /** Elements not yet installed once this step is done: hidden in this step's view. */
  readonly hidden: readonly string[];
  /** Elements installed in earlier steps: drawn halftone (greyed) in this step's view. */
  readonly greyed: readonly string[];
  /** Elements added in this step: drawn in ink and hatched so they read in black and white. */
  readonly hatched: readonly string[];
}

/**
 * Compute deterministic hidden / greyed / hatched element lists for each step
 * of a staged sequence. `universe` lists every element that participates in
 * the staged view (in canonical order); an element named again in a later step
 * is treated as belonging to that step (hatched, not greyed).
 */
export function stagedStepVisibility(
  universe: readonly string[],
  stepElements: readonly (readonly string[])[],
): readonly StagedStepVisibility[] {
  const installed = new Set<string>();
  return stepElements.map((els) => {
    const own = new Set(els);
    const earlier = new Set(installed);
    for (const id of els) {
      installed.add(id);
      earlier.delete(id);
    }
    return {
      hidden: universe.filter((id) => !installed.has(id)),
      greyed: universe.filter((id) => earlier.has(id)),
      hatched: universe.filter((id) => own.has(id)),
    };
  });
}

/** Specification for creating one staged 3D isometric view and placing it on a sheet. */
export interface StagedIsoViewSpec {
  readonly viewId: string;
  readonly viewportId: string;
  readonly sheetId: string;
  readonly name: string;
  readonly cropBox: IsometricCropBox;
  readonly scale: number;
  readonly center: { readonly x: number; readonly y: number };
  readonly discipline?: string;
  readonly locked?: boolean;
  readonly phaseId?: string;
  readonly hiddenElementIds?: readonly string[];
  readonly halftoneElementIds?: readonly string[];
  readonly hatchedElementIds?: readonly string[];
}

/**
 * Standard command triple (`create_3d_view`, `set_view_properties`,
 * `place_viewport`) for one staged isometric picture. Shared by install sheets
 * and spool sheets so view setup never drifts between them.
 */
export function stagedIsoViewCommands(spec: StagedIsoViewSpec): readonly Command[] {
  const props: NonNullable<Extract<Command, { type: "set_view_properties" }>["props"]> = {
    detailLevel: "fine",
    scale: spec.scale,
    ...(spec.discipline !== undefined ? { discipline: spec.discipline } : {}),
    ...(spec.locked ? { locked: true } : {}),
    ...(spec.phaseId !== undefined ? { phaseId: spec.phaseId } : {}),
    ...(spec.hiddenElementIds && spec.hiddenElementIds.length > 0 ? { hiddenElementIds: [...spec.hiddenElementIds] } : {}),
    ...(spec.halftoneElementIds && spec.halftoneElementIds.length > 0 ? { halftoneElementIds: [...spec.halftoneElementIds] } : {}),
    ...(spec.hatchedElementIds && spec.hatchedElementIds.length > 0 ? { hatchedElementIds: [...spec.hatchedElementIds] } : {}),
  };
  return [
    {
      type: "create_3d_view",
      viewId: spec.viewId,
      name: spec.name,
      cropBox: spec.cropBox,
      lookFrom: "south_west",
      projection: "orthographic",
      showCropBox: false,
    },
    { type: "set_view_properties", viewId: spec.viewId, props },
    {
      type: "place_viewport",
      viewportId: spec.viewportId,
      sheetId: spec.sheetId,
      viewId: spec.viewId,
      center: spec.center,
      scale: spec.scale,
    },
  ];
}
