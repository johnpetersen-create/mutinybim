import {
  slopeArrowPrimitives,
  spotElevationPrimitives,
  type BimElement,
  type PlanGraphic,
  type Primitive,
  type Vec2,
} from "@permitzip/bim-kernel";
import {
  extractGradingContourChains,
  extractGradingContours,
  uprightRotationDeg,
  type GradingContourChain,
  type GradingContourOptions,
} from "./contours";
import { NON_GRADING_FEATURE_LINE_ROLES, readFeatureLines, resolveFeatureLinePoints, type FeatureLine, type ResolvedFeatureLinePoint } from "./feature-lines";
import { gradingSurfaceQuery, readGradingSurfaces, type GradingSurface } from "./surfaces";
import { civilElevationFrame, type CivilElevationReference } from "./vertical-datum";

export {
  extractGradingContourChains,
  extractGradingContours,
  type GradingContourChain,
  type GradingContourOptions,
};

/**
 * Live grading spot / drainage slope-arrow annotation generation backed by
 * kernel survey primitives (contour extraction lives in `./contours`).
 */

const FT_MM = 304.8;
const M_MM = 1000;

export interface GradingAnnotationOptions {
  /** Proposed grading surface element id; defaults to the first proposed surface in the model. */
  readonly surfaceId?: string;
  /** Include live spot elevation markers (`TC`/`BC`, `EP`, `FFE`, `HP`/`LP`, `TW`/`BW`). Default true. */
  readonly includeSpots?: boolean;
  /** Include drainage slope arrows from feature lines and proposed TIN. Default true. */
  readonly includeSlopeArrows?: boolean;
  /** Grid spacing (mm) for sampling proposed TIN drainage slope arrows (default 10,000 mm). */
  readonly slopeSampleSpacingMm?: number;
  /** Drawing scale denominator passed to kernel primitive builders (default 240 for 1" = 20'). */
  readonly scale?: number;
  /** Display unit for elevation text ("ft" | "m"); defaults to the model's `units`, else the proposed surface's unit system. */
  readonly unit?: "ft" | "m";
  /** The model's units (`unitSystemOf(model)`): metric spots print in metres, imperial in feet. */
  readonly units?: "imperial" | "metric";
  /** Slope label format ("percent" | "ratio"); default "percent". */
  readonly slopeFormat?: "percent" | "ratio";
  /** Optional model-to-paper transform forwarded to `spotElevationPrimitives` / `slopeArrowPrimitives`. */
  readonly toPaper?: (p: Vec2) => Vec2;
  /**
   * Which elevations spot labels print: `"datum"` in the site's vertical datum when one is set
   * (`civilElevationFrame`), `"project"` (default) in project elevations. Slopes are the same either way.
   */
  readonly elevations?: CivilElevationReference;
}

export interface GradingSpotAnnotation {
  readonly at: Vec2;
  /** Model elevation (mm above project zero). */
  readonly elevationMm: number;
  /** The elevation the label prints (mm): in the vertical datum when `GradingAnnotationsResult.datum` names one. */
  readonly labelElevationMm: number;
  readonly prefix: string;
  readonly secondaryElevationMm?: number;
  readonly secondaryPrefix?: string;
  readonly sourceElementId: string;
  readonly label: string;
}

export interface GradingSlopeAnnotation {
  readonly from: Vec2;
  readonly to: Vec2;
  readonly startElevMm: number;
  readonly endElevMm: number;
  readonly slopePct: number;
  readonly sourceElementId: string;
}

export interface GradingAnnotationsResult {
  /** The vertical datum spot labels print in ("NAVD88"), or null for project elevations. */
  readonly datum: string | null;
  readonly spots: readonly GradingSpotAnnotation[];
  readonly slopeArrows: readonly GradingSlopeAnnotation[];
  readonly planGraphics: readonly PlanGraphic[];
  readonly primitives: readonly Primitive[];
}

function isImperialSurface(surface: GradingSurface): boolean {
  return surface.linearUnit === "ft" || surface.linearUnit === "in";
}

function defaultSpotPrefix(role: FeatureLine["role"], vertexLabel: string | undefined): string {
  if (vertexLabel && vertexLabel.trim() !== "") return vertexLabel.trim();
  switch (role) {
    case "building_pad":
      return "FFE";
    case "curb_top":
      return "TC";
    case "curb_bottom":
      return "BC";
    case "gutter":
      return "G";
    case "sidewalk":
      return "EP";
    case "swale":
      return "SW";
    case "retaining_wall_top":
      return "TW";
    case "retaining_wall_bottom":
      return "BW";
    case "daylight":
      return "DL";
    case "ada_route":
    case "ada_stall":
    case "ada_ramp":
      return "ADA";
    case "breakline":
    case "parcel_boundary":
    case "setback_line":
    case "easement_line":
    case "fire_lane":
    case "parking_striping":
    case "site_fence":
    case "silt_fence":
    case "super_silt_fence":
    case "diversion_dike":
    case "swept_path":
      return "EG";
  }
}

function formatElevText(elevMm: number, unit: "ft" | "m"): string {
  return (unit === "m" ? elevMm / M_MM : elevMm / FT_MM).toFixed(2);
}

function findNearbyVertex(
  candidates: readonly { readonly line: FeatureLine; readonly pts: readonly ResolvedFeatureLinePoint[] }[],
  at: Vec2,
  maxDistMm: number,
): { readonly elevMm: number; readonly prefix: string; readonly key: string } | null {
  let bestDist = maxDistMm;
  let best: { readonly elevMm: number; readonly prefix: string; readonly key: string } | null = null;
  for (const c of candidates) {
    for (const p of c.pts) {
      const d = Math.hypot(p.xMm - at.x, p.yMm - at.y);
      if (d <= bestDist) {
        bestDist = d;
        best = {
          elevMm: p.elevationMm,
          prefix: defaultSpotPrefix(c.line.role, p.label),
          key: `${c.line.id}:${p.index}`,
        };
      }
    }
  }
  return best;
}

function planGraphicsForSpot(spot: GradingSpotAnnotation, scale: number): PlanGraphic[] {
  const r = 1.5 * scale;
  return [
    { form: "line", a: { x: spot.at.x - r, y: spot.at.y }, b: { x: spot.at.x + r, y: spot.at.y }, pen: "thin" },
    { form: "line", a: { x: spot.at.x, y: spot.at.y - r }, b: { x: spot.at.x, y: spot.at.y + r }, pen: "thin" },
    {
      form: "text",
      at: { x: spot.at.x + 2.2 * scale, y: spot.at.y + 0.6 * scale },
      text: spot.label,
      heightMm: 2.0,
      rotationDeg: 0,
      anchor: "start",
    },
  ];
}

function planGraphicsForSlopeArrow(arrow: GradingSlopeAnnotation, scale: number, format: "percent" | "ratio"): PlanGraphic[] {
  const dx = arrow.to.x - arrow.from.x;
  const dy = arrow.to.y - arrow.from.y;
  const distMm = Math.hypot(dx, dy);
  if (distMm < 1e-6) return [];
  const tail = arrow.startElevMm >= arrow.endElevMm ? arrow.from : arrow.to;
  const tip = arrow.startElevMm >= arrow.endElevMm ? arrow.to : arrow.from;
  const ux = (tip.x - tail.x) / distMm;
  const uy = (tip.y - tail.y) / distMm;
  const nx = -uy;
  const ny = ux;
  const headLen = Math.min(distMm * 0.35, 2.4 * scale);
  const headHalfW = headLen * 0.42;
  const wingBase = { x: tip.x - ux * headLen, y: tip.y - uy * headLen };
  const wingL = { x: wingBase.x + nx * headHalfW, y: wingBase.y + ny * headHalfW };
  const wingR = { x: wingBase.x - nx * headHalfW, y: wingBase.y - ny * headHalfW };
  const mid = { x: (tail.x + tip.x) / 2, y: (tail.y + tip.y) / 2 };
  const label =
    format === "ratio"
      ? arrow.slopePct < 1e-4
        ? "FLAT"
        : `${(100 / arrow.slopePct).toFixed(1)}:1`
      : `${arrow.slopePct.toFixed(2)}%`;

  return [
    { form: "line", a: tail, b: tip, pen: "medium" },
    { form: "line", a: tip, b: wingL, pen: "medium" },
    { form: "line", a: tip, b: wingR, pen: "medium" },
    {
      form: "text",
      at: { x: mid.x + nx * (1.8 * scale), y: mid.y + ny * (1.8 * scale) },
      text: label,
      heightMm: 1.9,
      rotationDeg: uprightRotationDeg(tip.x - tail.x, tip.y - tail.y),
      anchor: "middle",
    },
  ];
}

/**
 * Extract live spot elevations (`TC`/`BC`, `EP`, `FFE`, `HP`/`LP`, `TW`/`BW`)
 * and `%` drainage slope arrows from feature lines and the proposed grading TIN
 * using `@permitzip/bim-kernel`'s `spotElevationPrimitives` and `slopeArrowPrimitives`.
 */
export function generateGradingAnnotations(
  elements: Readonly<Record<string, BimElement>>,
  options?: GradingAnnotationOptions,
): GradingAnnotationsResult {
  const includeSpots = options?.includeSpots !== false;
  const includeSlopeArrows = options?.includeSlopeArrows !== false;
  const scale = Math.max(1e-3, options?.scale ?? 240);
  const slopeFormat = options?.slopeFormat ?? "percent";
  const slopeSampleSpacingMm = Math.max(1000, options?.slopeSampleSpacingMm ?? 10_000);

  const { surfaces } = readGradingSurfaces(elements);
  const targetSurface = options?.surfaceId
    ? surfaces.find((s) => s.id === options.surfaceId)
    : (surfaces.find((s) => s.role === "proposed") ?? surfaces[0]);

  const unit: "ft" | "m" =
    options?.unit ?? (options?.units !== undefined ? (options.units === "metric" ? "m" : "ft") : targetSurface && !isImperialSurface(targetSurface) ? "m" : "ft");
  const { featureLines } = readFeatureLines(elements);
  const frame = civilElevationFrame(elements, options?.elevations);
  const printed = (zMm: number): number => zMm + frame.offsetMm;

  const resolvedLines = featureLines.map((line) => ({
    line,
    pts: resolveFeatureLinePoints(line, elements),
  }));

  const spots: GradingSpotAnnotation[] = [];
  const slopeArrows: GradingSlopeAnnotation[] = [];
  const planGraphics: PlanGraphic[] = [];
  const primitives: Primitive[] = [];

  if (includeSpots) {
    const curbBottomCandidates = resolvedLines.filter(
      (r) => r.line.role === "curb_bottom" || r.line.role === "gutter",
    );
    const wallBottomCandidates = resolvedLines.filter((r) => r.line.role === "retaining_wall_bottom");
    const consumedSecondary = new Set<string>();

    const emitSpot = (
      at: Vec2,
      elevationMm: number,
      prefix: string,
      sourceElementId: string,
      secondary?: { readonly elevationMm: number; readonly prefix: string },
    ): void => {
      const primaryStr = `${prefix} ${formatElevText(printed(elevationMm), unit)}`;
      const label = secondary
        ? `${primaryStr} / ${secondary.prefix} ${formatElevText(printed(secondary.elevationMm), unit)}`
        : primaryStr;
      const spot: GradingSpotAnnotation = {
        at,
        elevationMm,
        labelElevationMm: printed(elevationMm),
        prefix,
        ...(secondary !== undefined
          ? { secondaryElevationMm: secondary.elevationMm, secondaryPrefix: secondary.prefix }
          : {}),
        sourceElementId,
        label,
      };
      spots.push(spot);
      primitives.push(
        ...spotElevationPrimitives({
          at,
          elevationMm: printed(elevationMm),
          prefix,
          ...(secondary !== undefined
            ? { secondaryElevationMm: printed(secondary.elevationMm), secondaryPrefix: secondary.prefix }
            : {}),
          unit,
          scale,
          ...(options?.toPaper ? { toPaper: options.toPaper } : {}),
        }),
      );
      planGraphics.push(...planGraphicsForSpot(spot, scale));
    };

    for (const { line, pts } of resolvedLines) {
      if (NON_GRADING_FEATURE_LINE_ROLES.has(line.role) || pts.length === 0) continue;

      // A ramped or stepped pad has no single floor height. Never
      // average the vertex heights into an invented spot elevation.
      if (line.role === "building_pad" && line.closed && pts.every((p) => p.elevationMm === pts[0]?.elevationMm)) {
        let sx = 0;
        let sy = 0;
        for (const p of pts) {
          sx += p.xMm;
          sy += p.yMm;
        }
        emitSpot(
          { x: sx / pts.length, y: sy / pts.length },
          pts[0]!.elevationMm,
          "FFE",
          line.id,
        );
        continue;
      }

      for (let i = 0; i < pts.length; i++) {
        const p = pts[i]!;
        const vKey = `${line.id}:${p.index}`;
        if (consumedSecondary.has(vKey)) continue;

        // Detect interior local high points (HP) and low points (LP) along open or closed lines.
        let inferredPrefix = line.role === "building_pad" && !p.label ? "PAD" : defaultSpotPrefix(line.role, p.label);
        if (p.label === undefined && pts.length >= 3) {
          const prev = i > 0 ? pts[i - 1] : line.closed ? pts[pts.length - 1] : undefined;
          const next = i + 1 < pts.length ? pts[i + 1] : line.closed ? pts[0] : undefined;
          if (prev && next) {
            if (p.elevationMm > prev.elevationMm + 1 && p.elevationMm > next.elevationMm + 1) {
              inferredPrefix = "HP";
            } else if (p.elevationMm < prev.elevationMm - 1 && p.elevationMm < next.elevationMm - 1) {
              inferredPrefix = "LP";
            }
          }
        }

        let secondary: { readonly elevationMm: number; readonly prefix: string } | undefined;
        if (line.role === "curb_top") {
          const match = findNearbyVertex(curbBottomCandidates, { x: p.xMm, y: p.yMm }, 650);
          if (match) {
            consumedSecondary.add(match.key);
            secondary = { elevationMm: match.elevMm, prefix: match.prefix === "G" ? "BC" : match.prefix };
          }
        } else if (line.role === "retaining_wall_top") {
          const match = findNearbyVertex(wallBottomCandidates, { x: p.xMm, y: p.yMm }, 650);
          if (match) {
            consumedSecondary.add(match.key);
            secondary = { elevationMm: match.elevMm, prefix: match.prefix };
          }
        }

        const isEndpoint = i === 0 || i === pts.length - 1;
        const isExtremum = inferredPrefix === "HP" || inferredPrefix === "LP";
        if (p.label !== undefined || isEndpoint || isExtremum || secondary !== undefined) {
          emitSpot({ x: p.xMm, y: p.yMm }, p.elevationMm, inferredPrefix, line.id, secondary);
        }
      }
    }
  }

  if (includeSlopeArrows) {
    const emitArrow = (from: Vec2, toPt: Vec2, startElevMm: number, endElevMm: number, sourceElementId: string): void => {
      const distMm = Math.hypot(toPt.x - from.x, toPt.y - from.y);
      if (distMm < 10) return;
      const slopePct = (Math.abs(endElevMm - startElevMm) / distMm) * 100;
      const arrow: GradingSlopeAnnotation = {
        from,
        to: toPt,
        startElevMm,
        endElevMm,
        slopePct,
        sourceElementId,
      };
      slopeArrows.push(arrow);
      primitives.push(
        ...slopeArrowPrimitives({
          from,
          to: toPt,
          startElevMm,
          endElevMm,
          format: slopeFormat,
          scale,
          ...(options?.toPaper ? { toPaper: options.toPaper } : {}),
        }),
      );
      planGraphics.push(...planGraphicsForSlopeArrow(arrow, scale, slopeFormat));
    };

    // Slope arrows along drainage / paved / ADA feature line segments.
    const slopedRoles = new Set<FeatureLine["role"]>([
      "gutter",
      "curb_bottom",
      "curb_top",
      "sidewalk",
      "swale",
      "ada_route",
      "ada_ramp",
      "ada_stall",
      "daylight",
    ]);

    for (const { line, pts } of resolvedLines) {
      if (!slopedRoles.has(line.role) || pts.length < 2) continue;
      const segCount = line.closed ? pts.length : pts.length - 1;
      for (let i = 0; i < segCount; i++) {
        const a = pts[i]!;
        const b = pts[(i + 1) % pts.length]!;
        const dx = b.xMm - a.xMm;
        const dy = b.yMm - a.yMm;
        const segLen = Math.hypot(dx, dy);
        if (segLen < 500) continue;
        // Draw centered arrow covering up to 60% of the segment (capped to 4,500 mm) so symbols stay tidy.
        const arrowLen = Math.min(segLen * 0.6, 4500);
        const halfT = (arrowLen * 0.5) / segLen;
        const t0 = 0.5 - halfT;
        const t1 = 0.5 + halfT;
        const from: Vec2 = { x: a.xMm + dx * t0, y: a.yMm + dy * t0 };
        const toPt: Vec2 = { x: a.xMm + dx * t1, y: a.yMm + dy * t1 };
        const z0 = a.elevationMm + (b.elevationMm - a.elevationMm) * t0;
        const z1 = a.elevationMm + (b.elevationMm - a.elevationMm) * t1;
        emitArrow(from, toPt, z0, z1, line.id);
      }
    }

    // Grid-sampled steepest-descent slope arrows on the proposed TIN.
    if (targetSurface) {
      const targetEl = elements[targetSurface.id];
      const evaluator = targetEl ? gradingSurfaceQuery(targetEl) : null;
      if (evaluator) {
        const bounds = evaluator.boundsMm();
        const halfStep = slopeSampleSpacingMm * 0.5;
        const arrowLen = Math.min(slopeSampleSpacingMm * 0.45, 3600);
        for (let y = bounds.minY + halfStep; y < bounds.maxY; y += slopeSampleSpacingMm) {
          for (let x = bounds.minX + halfStep; x < bounds.maxX; x += slopeSampleSpacingMm) {
            const zCenter = evaluator.elevationAt(x, y);
            const slope = evaluator.slopeAt?.(x, y) ?? null;
            if (zCenter === null || !slope || slope.magnitude < 0.001) continue;
            // Steepest descent points along (-riseX, -riseY).
            const ux = -slope.riseX / slope.magnitude;
            const uy = -slope.riseY / slope.magnitude;
            const from: Vec2 = { x: x - ux * (arrowLen * 0.5), y: y - uy * (arrowLen * 0.5) };
            const toPt: Vec2 = { x: x + ux * (arrowLen * 0.5), y: y + uy * (arrowLen * 0.5) };
            const zFrom = evaluator.elevationAt(from.x, from.y);
            const zTo = evaluator.elevationAt(toPt.x, toPt.y);
            if (zFrom === null || zTo === null) continue;
            emitArrow(from, toPt, zFrom, zTo, targetSurface.id);
          }
        }
      }
    }
  }

  return { datum: frame.datum, spots, slopeArrows, planGraphics, primitives };
}
