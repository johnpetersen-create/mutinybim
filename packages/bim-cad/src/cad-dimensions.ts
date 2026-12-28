import {
  AngularZeroHandling,
  ArcLengthSymbolPosition,
  Color,
  DimensionAligned,
  DimensionAngular3Pt,
  DimensionArc,
  DimensionDiameter,
  DimensionRadius,
  DimensionLinear,
  DimensionStyle,
  DimensionTextBackgroundFillMode,
  DimensionTextVerticalAlignment,
  FractionFormat,
  LinearUnitFormat,
  MText,
  TextEntity,
  TextHorizontalAlignment,
  TextMovement,
  XYZ,
  ZeroHandling,
  type Dimension,
  type Entity,
} from "@node-projects/acad-ts";
import { formatLength, textWidth, type CurvedDimension, type DimensionSpan, type Vec2 } from "@permitzip/bim-kernel";
import type { CadDrawing } from "./cad-drawing";
import { CAP_PER_EM, directionOf, mtextWords } from "./cad-text";

export type Measurement = DimensionSpan | CurvedDimension;

/** Paper mm, as the sheet draws a dimension: where extension lines start and stop, and the tick across the line. */
const EXTENSION_GAP_MM = 1.5;
const EXTENSION_PAST_MM = 2;
const TICK_MM = 1.1;
/** Plotted arrow length, also used to reserve space when CAD puts arrows outside the rim. */
export const DIMENSION_ARROW_MM = 2.4;
const TEXT_GAP_MM = 1.2;

/** Millimetres in the unit each dimension format counts in. */
const COUNTED_MM: Readonly<Record<string, number>> = { ft_in: 25.4, in: 25.4, ft: 304.8, mm: 1, m: 1000 };

export interface DimensionScale {
  /** Drawing units in one mm of the building. */
  readonly unitsPerMm: number;
  /** Drawing units in one mm of paper, before the view's scale. */
  readonly paperUnitsPerMm: number;
  /** Times larger than on paper that things are drawn. */
  readonly scale: number;
}

/** Building mm in one mm of paper, whether the drawing holds the building at full size or as it prints. */
const buildingPerPaper = (at: DimensionScale) => (at.paperUnitsPerMm * at.scale) / at.unitsPerMm;

/** The most places, or halvings of an inch, a CAD dimension shows. */
const MOST_PLACES = 8;

/** Places it takes to write a rounding step exactly: halvings of an inch in base 2, decimals in base 10. */
function placesFor(step: number, base: 2 | 10): number {
  let places = 0;
  while (places < MOST_PLACES && Math.abs(step * base ** places - Math.round(step * base ** places)) > 1e-6) places += 1;
  return places;
}

const inInches = (units: string) => units === "ft_in" || units === "in";

/** The step a dimension rounds to, in the unit it counts in, and the places it shows, as `formatLength` has them. */
function roundingOf({ units, roundTo }: DimensionSpan["style"]): { readonly step: number; readonly places: number } {
  if (inInches(units)) return { step: roundTo, places: placesFor(roundTo, 2) };
  if (units === "m") return { step: roundTo / 1000, places: 3 };
  if (units !== "ft") return { step: roundTo, places: placesFor(roundTo, 10) };
  const step = roundTo > 0 && roundTo <= 1 ? roundTo : 0.01;
  return { step, places: step < 0.05 ? 2 : step < 0.5 ? 1 : 0 };
}

/** Whether CAD writes a length this style has printed the same way: a whole step, half, quarter and so on of an inch, or no more decimals than it shows. */
function cadWritesAlike(style: DimensionSpan["style"], printed: string): boolean {
  const { step, places } = roundingOf(style);
  if (!inInches(style.units)) return placesFor(step, 10) <= places && (/\.(\d+)/.exec(printed)?.[1]?.length ?? 0) <= places;
  const halvings = -Math.log2(step);
  return Number.isInteger(step) || (Number.isInteger(halvings) && halvings <= MOST_PLACES);
}

// CAD includes the style prefix in <> when it regenerates a measurement.
const CURVE_STYLE = {
  angular: { name: "ANGLE-", prefix: "" },
  arc_length: { name: "ARC-", prefix: "" },
  radial: { name: "RADIUS-", prefix: "R " },
  diameter: { name: "DIAMETER-", prefix: "Ø " },
} as const;

function styleFor(span: Measurement, at: DimensionScale, drawing: CadDrawing): DimensionStyle {
  const { units, roundTo, textSizeMm } = span.style;
  const kind = "kind" in span ? span.kind : undefined;
  // The sheet always draws arrows without a centre mark for radii and diameters.
  const radial = kind === "radial" || kind === "diameter";
  const terminator = radial ? "arrow" : span.style.terminator;
  const name = `DIM-${kind ? CURVE_STYLE[kind].name : ""}${units.toUpperCase().replace("_", "-")}-${roundTo}-${terminator.toUpperCase()}-${textSizeMm}-AT-${Math.round(buildingPerPaper(at) * 1000) / 1000}${span.moved ? "-MOVED" : ""}${span.mask ? "-MASKED" : ""}`;
  return drawing.dimensionStyle(name, (style) => {
    const mm = at.paperUnitsPerMm;
    style.style = drawing.textStyle();
    // Sizes are kept as they print and multiplied by the view's scale, so a drafter changes the scale in one place.
    style.scaleFactor = at.scale;
    style.textHeight = textSizeMm * mm;
    style.arrowSize = DIMENSION_ARROW_MM * mm;
    style.tickSize = terminator === "tick" ? TICK_MM * mm : 0;
    style.extensionLineOffset = EXTENSION_GAP_MM * mm;
    style.extensionLineExtension = EXTENSION_PAST_MM * mm;
    style.dimensionLineGap = TEXT_GAP_MM * mm;
    style.textVerticalAlignment = DimensionTextVerticalAlignment.Above;
    // Without this, CAD would pull the dimension line along to text that was moved.
    if (span.moved) style.textMovement = TextMovement.FreeTextPosition;
    if (span.mask) style.textBackgroundFillMode = DimensionTextBackgroundFillMode.DrawingBackgroundColor;
    style.textInsideHorizontal = true;
    style.textOutsideHorizontal = true;
    style.linearScaleFactor = 1 / (at.unitsPerMm * (COUNTED_MM[units] ?? 1));
    style.fractionFormat = FractionFormat.None;
    if (radial) {
      style.centerMarkSize = 0;
      // DIMTOFL keeps the line across the circle when the text sits outside it.
      style.textOutsideExtensions = true;
    }
    if (kind) style.prefix = CURVE_STYLE[kind].prefix;
    if (kind === "arc_length") style.arcLengthSymbolPosition = ArcLengthSymbolPosition.None;
    if (kind === "angular") {
      style.angularDecimalPlaces = 1;
      style.angularZeroHandling = AngularZeroHandling.SupressTrailingZeroes;
      return;
    }
    const { step, places } = roundingOf(span.style);
    style.rounding = step;
    style.decimalPlaces = places;
    style.linearUnitFormat = units === "ft_in" ? LinearUnitFormat.Architectural : units === "in" ? LinearUnitFormat.Fractional : LinearUnitFormat.Decimal;
    style.zeroHandling = inInches(units) ? ZeroHandling.ShowZeroFeetAndInches : units === "mm" ? ZeroHandling.SuppressDecimalTrailingZeroes : ZeroHandling.SuppressZeroFeetAndInches;
    if (units === "in") style.suffix = '"';
    if (units === "ft") style.suffix = "'";
  });
}

/** The distance a dimension measures, in building mm. */
export function measuredMm(span: DimensionSpan, scale: number): number {
  return Math.abs((span.b.x - span.a.x) * span.axis.x + (span.b.y - span.a.y) * span.axis.y) * scale;
}

/**
 * What a dimension says: empty for the distance alone, `<>` where the distance stands among other words, so the number
 * still follows the drawing, and the words themselves when someone typed over the number or CAD would write it another way.
 */
export function dimensionText(span: Pick<DimensionSpan, "label" | "around" | "style">, measuredMm: number, stylePrefix = ""): string {
  const { label, around, style } = span;
  // Halfway between two steps the drawing's own coordinates could round either way.
  const [low = "", high = ""] = [-1e-4, 1e-4].map((off) => formatLength(measuredMm + off, style));
  if (around && low === high && cadWritesAlike(style, low) && label === `${around.before}${stylePrefix}${low}${around.after}`) {
    return around.before + around.after === "" ? "" : `${mtextWords(around.before)}<>${mtextWords(around.after)}`;
  }
  return label.trim() === "" ? " " : mtextWords(label);
}

function curvedDimension(span: CurvedDimension, xyz: (p: Vec2) => XYZ): Dimension {
  const center = xyz(span.center);
  const rim = xyz(span.rim);
  if (!("end" in span)) {
    const diameter = span.kind === "diameter";
    const dimension = diameter ? new DimensionDiameter() : new DimensionRadius();
    dimension.definitionPoint = diameter ? new XYZ(2 * center.x - rim.x, 2 * center.y - rim.y, 0) : center;
    dimension.angleVertex = rim;
    return dimension;
  }

  const end = xyz(span.end);
  const angle = (p: XYZ) => Math.atan2(p.y - center.y, p.x - center.x);
  // A turned plan may reverse the order of the two rays. Measure the shorter, counterclockwise arc.
  const [a, b] = Math.sin(angle(end) - angle(rim)) > 0 ? [rim, end] : [end, rim];
  const dimension = span.kind === "angular" ? new DimensionAngular3Pt() : new DimensionArc();
  dimension.definitionPoint = xyz(span.lineAt);
  dimension.firstPoint = a;
  dimension.secondPoint = b;
  if (dimension instanceof DimensionAngular3Pt) dimension.angleVertex = center;
  else {
    dimension.center = center;
    dimension.startAngle = angle(a);
    dimension.endAngle = angle(b);
    if (dimension.endAngle < dimension.startAngle) dimension.endAngle += 2 * Math.PI;
  }
  return dimension;
}

function linearDimension(span: DimensionSpan, mapPt: (p: Vec2) => Vec2, xyz: (p: Vec2) => XYZ): DimensionAligned {
  if (span.aligned) {
    const aligned = new DimensionAligned(xyz(span.a), xyz(span.b));
    aligned.definitionPoint = xyz(span.lineAt);
    return aligned;
  }
  const from = mapPt(span.a);
  const to = mapPt({ x: span.a.x + span.axis.x, y: span.a.y + span.axis.y });
  const dimension = new DimensionLinear();
  dimension.firstPoint = xyz(span.a);
  dimension.secondPoint = xyz(span.b);
  dimension.definitionPoint = xyz(span.lineAt);
  // Kept from 0 up to half a turn: a line and its reverse measure the same way.
  const angle = Math.atan2(to.y - from.y, to.x - from.x);
  dimension.rotation = Math.abs(angle) < 1e-9 || Math.abs(Math.abs(angle) - Math.PI) < 1e-9 ? 0 : angle < 0 ? angle + Math.PI : angle;
  return dimension;
}

function labelFor(span: Measurement, at: DimensionScale): string {
  const scale = buildingPerPaper(at);
  if (!("kind" in span)) return dimensionText(span, measuredMm(span, scale));
  const fixed = span.label.trim() ? mtextWords(span.label) : " ";
  if (!span.around) return fixed;
  const { before, after } = span.around;
  if (span.kind === "angular") return before || after ? `${mtextWords(before)}<>${mtextWords(after)}` : "";
  const radius = Math.hypot(span.rim.x - span.center.x, span.rim.y - span.center.y) * scale;
  if (span.kind === "arc_length") {
    const angle = (p: Vec2) => Math.atan2(p.y - span.center.y, p.x - span.center.x);
    const sweep = Math.abs(angle(span.rim) - angle(span.end));
    return dimensionText(span, radius * Math.min(sweep, 2 * Math.PI - sweep));
  }
  return dimensionText(span, span.kind === "diameter" ? radius * 2 : radius, CURVE_STYLE[span.kind].prefix);
}

/** Which way a label runs from the point it is placed by: 1 right, -1 left, 0 both ways from its middle. */
function sideOf(label: Entity | undefined): number {
  // Attachment points count left, centre, right along each row.
  if (label instanceof MText) return 1 - ((label.attachmentPoint - 1) % 3);
  if (!(label instanceof TextEntity)) return 0;
  return label.horizontalAlignment === TextHorizontalAlignment.Left ? 1 : label.horizontalAlignment === TextHorizontalAlignment.Right ? -1 : 0;
}

/** Each dimension keeps the exact picture printed on the sheet and its editable measurement. */
export function cadDimension(span: Measurement, picture: readonly Entity[], mapPt: (p: Vec2) => Vec2, at: DimensionScale, drawing: CadDrawing): Dimension {
  const xyz = (p: Vec2) => {
    const q = mapPt(p);
    return new XYZ(q.x, q.y, 0);
  };
  const dimension = "kind" in span ? curvedDimension(span, xyz) : linearDimension(span, mapPt, xyz);
  // CAD records the negative angle from the drawing x axis to the printed horizontal.
  dimension.horizontalDirection = -directionOf(mapPt, span.textAt, 0).angle;
  // Vertical and radial dimensions put an end of the label at textAt. CAD
  // stores its centre. Offset along the paper baseline before mapping the turn.
  const side = sideOf(picture.find((entity) => entity instanceof TextEntity || entity instanceof MText));
  const halfWidth = side ? textWidth("regular", span.label, span.style.textSizeMm / CAP_PER_EM) / 2 : 0;
  dimension.textMiddlePoint = xyz({ x: span.textAt.x + side * halfWidth, y: span.textAt.y - span.style.textSizeMm / 2 });
  dimension.isTextUserDefinedLocation = span.moved === true;
  dimension.style = styleFor(span, at, drawing);
  dimension.text = labelFor(span, at);

  const block = drawing.dimensionBlock();
  const layer = drawing.layer("0");
  for (const entity of picture) {
    entity.layer = layer;
    if (entity.color.isByLayer) entity.color = Color.byBlock;
    block.entities.add(entity);
  }
  dimension.block = block;
  return dimension;
}
