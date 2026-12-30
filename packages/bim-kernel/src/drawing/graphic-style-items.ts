// SPDX-License-Identifier: Apache-2.0
import type { DrawingItem } from "../documents";
import type { HatchPattern, LinePattern, RegionFill } from "../annotation/detailing";
import type { GraphicStyleEntry } from "../organization/model";
import { LINEWORK_ITEM_SHAPES, layerGraphicStyle, type GraphicStyleFields } from "./graphic-style";
import type { Pen, Tone } from "./sheet";

/**
 * A scripted detail item under a graphic style, expressed as ordinary drawing items. The painter draws these with the
 * item drawing it already has (`drawDetailItem`, the line and rectangle cases), so a styled item is the same native
 * geometry with different pens, fill and pattern: there is no second renderer.
 *
 * The drawing order the three parts give a detail (fills, linework, outlines) is applied by the caller, and only in a
 * detail that has a styled item.
 */
export interface StyledItemPlan {
  /** A region's fill and hatch, no boundary. Drawn under all linework. */
  readonly fill?: DrawingItem;
  /** Linework (and a region's own items other than the above): drawn in authored order. */
  readonly line?: DrawingItem;
  /** A region's boundary, drawn over the linework. */
  readonly outline?: DrawingItem;
}

const PENS: ReadonlySet<string> = new Set(["thin", "medium", "wide", "heavy"]);
/** A style's pen name as a pen. A name the painters can't draw never reaches here (printing refuses it), so it reads as unset. */
export const penNamed = (name: string | undefined): Pen | undefined => (name !== undefined && PENS.has(name) ? (name as Pen) : undefined);

export const setsAppearance = (style: GraphicStyleEntry): boolean => Object.keys(layerGraphicStyle(style, undefined).fields).length > 0;

/** True when a region states neither a fill kind nor a pattern of its own. */
export const choosesNoFill = (fill: RegionFill | undefined): boolean => !fill || fill.fromStyle === true;

/** A region whose style only says what its outline is: the outline, with no fill and no hatch behind it. */
function outlineOnly(item: DrawingItem): StyledItemPlan | null {
  if (item.fill?.boundary === false) return {};
  const tone = item.fill?.tone ?? item.lineStyle?.tone;
  return { outline: { ...item, shape: "polyline", closed: true, fill: undefined, lineStyle: { ...item.lineStyle, weight: item.lineStyle?.weight ?? "thin", ...(tone ? { tone } : {}) } } as DrawingItem };
}

/** Shapes a detail draws as annotation: they go on top of the styled drawing, never under it. */
const ANNOTATION_SHAPES: ReadonlySet<string> = new Set(["text", "dimension", "tag", "callout", "cloud", "figure", "field_block", "markup"]);
export const isAnnotationShape = (shape: DrawingItem["shape"]): boolean => ANNOTATION_SHAPES.has(shape);

/**
 * The region's own fill choices, as style fields, so they can be laid over the style. Nothing for an item with no fill.
 * A fill marked `fromStyle` chose no kind or pattern: only its hatch spacing is its own.
 */
function ownFillFields(fill: RegionFill | undefined): GraphicStyleFields {
  if (!fill) return {};
  if (fill.fromStyle) return fill.spacingMm !== undefined ? { hatchSpacingMm: fill.spacingMm } : {};
  return fill.pattern === "solid"
    ? { fill: "solid", ...(fill.grey !== undefined ? { grey: fill.grey } : {}) }
    : { fill: "hatch", hatch: fill.pattern, ...(fill.spacingMm !== undefined ? { hatchSpacingMm: fill.spacingMm } : {}) };
}

/**
 * The plan for one item under `style`, or null when the item draws as it always did (a shape the style doesn't apply
 * to, or a masking region, which is white by definition). The item's own fill, weight, pattern and tone always win
 * over the style's.
 */
export function styledItemPlan(item: DrawingItem, style: GraphicStyleEntry): StyledItemPlan | null {
  // A style that sets only a line role leaves the item drawn as it is; a graphics profile reads the role itself.
  if (!setsAppearance(style)) return item.shape === "region" && !item.fill?.masking && choosesNoFill(item.fill) ? outlineOnly(item) : null;
  if (item.shape === "region") {
    if (item.fill?.masking) return null;
    const own = ownFillFields(item.fill);
    const layered = layerGraphicStyle(style, {
      ...own,
      ...(item.lineStyle?.weight ? { cutPen: item.lineStyle.weight } : {}),
      ...(item.lineStyle?.pattern ? { linePattern: item.lineStyle.pattern } : {}),
    }).fields;
    const fillTone: Tone | undefined = item.fill?.tone ?? layered.tone;
    const lineTone: Tone | undefined = item.lineStyle?.tone ?? layered.tone;
    let fill: RegionFill | null;
    switch (layered.fill) {
      case "transparent":
        fill = null;
        break;
      case "opaque":
        fill = { pattern: "solid", grey: 1 };
        break;
      case "solid":
        fill = { pattern: "solid", grey: layered.grey ?? 0.8, ...(fillTone ? { tone: fillTone } : {}) };
        break;
      case "hatch":
        fill = { pattern: (layered.hatch ?? "diagonal") as HatchPattern, ...(layered.hatchSpacingMm !== undefined ? { spacingMm: layered.hatchSpacingMm } : {}), ...(fillTone ? { tone: fillTone } : {}) };
        break;
      default:
        // The style sets no fill: the region keeps the one it has (or the region default).
        fill = item.fill ? { ...item.fill } : { pattern: "solid" };
    }
    const pen = penNamed(layered.cutPen) ?? "thin";
    const pattern = layered.linePattern as LinePattern | undefined;
    const fillColour = item.fill?.colour;
    const lineColour = item.lineStyle?.colour;
    return {
      ...(fill ? { fill: { ...item, fill: { ...fill, ...(fillColour ? { colour: fillColour } : {}), boundary: false }, lineStyle: undefined } as DrawingItem } : {}),
      ...(item.fill?.boundary === false
        ? {}
        : {
            outline: {
              ...item,
              shape: "polyline",
              closed: true,
              fill: undefined,
              lineStyle: { weight: pen, ...(pattern ? { pattern } : {}), ...(lineTone ? { tone: lineTone } : {}), ...(lineColour ? { colour: lineColour } : {}) },
            } as DrawingItem,
          }),
    };
  }
  if (LINEWORK_ITEM_SHAPES.includes(item.shape)) {
    const layered = layerGraphicStyle(style, {
      ...(item.lineStyle?.weight ? { projectionPen: item.lineStyle.weight } : {}),
      ...(item.lineStyle?.pattern ? { linePattern: item.lineStyle.pattern } : {}),
      ...(item.lineStyle?.tone ? { tone: item.lineStyle.tone } : {}),
    }).fields;
    const weight = penNamed(layered.projectionPen);
    const pattern = layered.linePattern as LinePattern | undefined;
    const lineStyle = {
      ...item.lineStyle,
      ...(weight ? { weight } : {}),
      ...(pattern ? { pattern } : {}),
      ...(layered.tone ? { tone: layered.tone } : {}),
    };
    return { line: { ...item, lineStyle } };
  }
  return null;
}
