import { areaRingsProblem, clipSegmentToPolygon, isLiveElement, elementsOfKind, type Vec2, type Zone } from "@permitzip/bim-kernel";
import type { ModelState, PackReadScope } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { SITE_LAYOUT_CLASS } from "./site-layout";
import { isZoneOfCivilClass, zoneOutlineOf } from "./site-zoning";

export const EDGE_ROLES = ["front", "side", "rear"] as const;
export type EdgeRole = (typeof EDGE_ROLES)[number];

const MM_PER_FT = 304.8;
const MM2_PER_FT2 = MM_PER_FT * MM_PER_FT;
const MM2_PER_M2 = 1e6;

const source = z.string().trim().min(1).max(240);
const positive = z.number().finite().positive();
const verified = z.boolean().optional();

/** A control with a value, or a stated "no such control applies", each with where it came from. */
const valueOrNone = <T extends z.ZodTypeAny>(value: T) => z.union([
  z.strictObject({ value, source, verified }),
  z.strictObject({ none: z.literal(true), source, verified }),
]);

/** The envelope controls, each stated with its source: shared with the massing fit check (`civil.massing_fit`). */
export const zoningControlsSchema = z.strictObject({
  maxHeightMm: z.strictObject({ value: positive, source, verified }).optional(),
  maxFar: z.union([
    valueOrNone(positive),
    z.strictObject({ fromParcel: z.literal(true), source: source.optional(), verified }),
  ]).optional(),
  maxCoveragePct: valueOrNone(z.number().finite().gt(0).max(100)).optional(),
});
export type ZoningControlsInput = z.input<typeof zoningControlsSchema>;

/** Derived parcel setbacks input: shared between `civil.site_yield_study` and `civil.massing_fit`. */
export const envelopeSetbackSchema = z.union([
  z.strictObject({ valueMm: z.number().finite().min(0).max(1e7), source, verified }),
  z.strictObject({ fromParcel: z.literal(true), source: source.optional(), verified }),
]);

export const envelopeInputSchema = z.strictObject({
  edges: z.array(z.enum(EDGE_ROLES)).max(500).readonly().optional(),
  setbacks: z.strictObject({
    front: envelopeSetbackSchema.optional(),
    side: envelopeSetbackSchema.optional(),
    rear: envelopeSetbackSchema.optional(),
  }).optional(),
});
export type EnvelopeInput = z.input<typeof envelopeInputSchema>;

/** Summarise derived setbacks by role for footprint source labels. */
export function derivedSetbackSummary(
  edges: readonly { readonly role: EdgeRole | null; readonly setbackMm: number | null }[],
  fmt: ReturnType<typeof formatter>,
): string {
  const seen = new Map<EdgeRole, number>();
  for (const e of edges) {
    if (e.role && e.setbackMm !== null && !seen.has(e.role)) seen.set(e.role, e.setbackMm);
  }
  return EDGE_ROLES.flatMap((r) => {
    const mm = seen.get(r);
    return mm === undefined ? [] : [`${r} ${fmt.length(mm)}`];
  }).join(", ");
}

export function containsOutline(boundary: readonly Vec2[], inner: readonly Vec2[]): boolean {
  return inner.every((point, i) => {
    const next = inner[(i + 1) % inner.length] ?? point;
    const length = Math.hypot(next.x - point.x, next.y - point.y);
    const pieces = clipSegmentToPolygon(point, next, boundary);
    return pieces.length > 0 && length - pieces.reduce((sum, [a, b]) => sum + Math.hypot(b.x - a.x, b.y - a.y), 0) <= 0.001;
  });
}

/** Area, length, count and ratio words for a display system, as the yield study prints them. */
export function formatter(display: "imperial" | "metric") {
  const n = (v: number, digits: number) => v.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: digits });
  return {
    area: (mm2: number) => display === "imperial" ? `${n(Math.round(mm2 / MM2_PER_FT2), 0)} sf` : `${n(Math.round(mm2 / MM2_PER_M2), 0)} m²`,
    length: (mm: number) => display === "imperial" ? `${n(mm / MM_PER_FT, 1)} ft` : `${n(mm / 1000, 2)} m`,
    count: (v: number) => n(v, 0),
    ratio: (v: number) => n(v, 3),
  };
}

/** The setback zone a study reads inside the parcel: the one named, or the only one there (shared with `civil.massing_fit`). */
export function findBuildable(model: ModelState, parcelOutline: readonly Vec2[], request: { readonly buildableZoneId?: string | undefined }, scope: PackReadScope | undefined) {
  if (request.buildableZoneId !== undefined) {
    const record = model.elements[request.buildableZoneId];
    if (!isLiveElement(record) || record.kind !== "zone") return { error: `No zone "${request.buildableZoneId}" in the script's reads. Add its id to reads.ids.` } as const;
    if (!isZoneOfCivilClass(record, SITE_LAYOUT_CLASS.setback)) return { error: `Zone "${request.buildableZoneId}" is not a building setback zone (civil.setback).` } as const;
    const outline = zoneOutlineOf(record);
    if (!outline) return { error: `Setback zone "${request.buildableZoneId}" has no outline.` } as const;
    if (areaRingsProblem(outline)) return { error: `Setback zone "${request.buildableZoneId}" has an invalid outline.` } as const;
    if (!containsOutline(parcelOutline, outline)) return { error: `Setback zone "${request.buildableZoneId}" is not inside the parcel.` } as const;
    return { zone: record, outline } as const;
  }
  if (!scope?.holdsAll("zone")) {
    return { error: "The script's reads do not hold every zone, so the setback zone inside the parcel can't be found. Add \"zone\" to reads.kinds or pass buildableZone." } as const;
  }
  const inside = ([...elementsOfKind(model.elements, "zone")] as Zone[]).flatMap((z) => {
    if (!isZoneOfCivilClass(z, SITE_LAYOUT_CLASS.setback)) return [];
    const outline = zoneOutlineOf(z);
    return outline && !areaRingsProblem(outline) && containsOutline(parcelOutline, outline) ? [{ zone: z, outline }] : [];
  });
  if (inside.length === 0) return { error: "No building setback zone (civil.setback) is drawn inside the parcel. Draw the buildable footprint with civil.siteZone, or pass envelope ({ edges, setbacks }) to derive it from parcel setbacks." } as const;
  if (inside.length > 1) return { error: `More than one setback zone is inside the parcel (${inside.map((s) => s.zone.id).join(", ")}). Pass buildableZone to choose one.` } as const;
  return inside[0] ?? { error: "No building setback zone (civil.setback) is drawn inside the parcel." } as const;
}
