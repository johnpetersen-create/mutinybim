// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import {
  asElementId, crossesSiteProjectionSeam, draftElements, finish, guard, isLiveElement, lengthText, recordsOfKinds, refuse, SITE_ID, siteOf, siteOriginFromElement,
  TrackedReader, unitSystemOf, wgs84ToLocalSiteMm,
  type BimElement, type ElementId, type ElementKindItem, type ModelState, type PlanGraphic, type SiteGeoOrigin, type Vec2,
} from "@permitzip/bim-kernel";
import type { CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import type { PackCommandDef, PackReadDef } from "@permitzip/bim-pack/runtime";

/**
 * Street centerlines from an OpenStreetMap extract, kept as reference linework.
 *
 * One element holds one extract: its streets, the credit, license and date the
 * person gave, and where on earth the site stood when it was placed. It is never
 * a feature line, a survey or a road design. A grading surface can't take it, an
 * IFC file leaves it out, and it stores no width and no elevation, because the
 * source measured neither for this site.
 *
 * The file is read offline. Nothing here downloads anything.
 *
 * Position: WGS84 latitude and longitude, laid flat on a plane that touches the
 * earth at the site (`wgs84ToLocalSiteMm`). The flat map takes one length for a
 * degree of longitude. Away from the site's latitude that length is off by
 * tan(latitude) x north / earth radius, so the error at a point is east x north x
 * tan(latitude) / earth radius. It is largest on a circle's diagonals, at radius²
 * / 2. That is 0.24 m at 2 km from a site at 37.5°, which is why 2 km is the limit.
 */

export const STREET_REFERENCE_KIND = "civil.street_reference";
export const IMPORT_STREET_REFERENCE = "civil.import_street_reference";
export const STREET_REFERENCE_READ_ID = "civil.street_references";
export const STREET_REFERENCE_SHEET_ID = "civil.street_reference";

export const MAX_STREET_REFERENCE_RADIUS_MM = 2_000_000;
export const MAX_REFERENCE_STREETS = 500;
const MAX_REFERENCE_POINTS = 20_000;
const MAX_FILE_CHARACTERS = 20_000_000;
const EARTH_RADIUS_MM = 6_378_137_000;
/** Two points closer than this are one point. */
const SAME_POINT_MM = 1;

/** `highway` values that say no street stands there now. */
const NOT_BUILT: ReadonlySet<string> = new Set(["proposed", "construction", "planned", "abandoned", "razed", "disused"]);

const id = z.string().trim().min(1).max(120);
const point = z.object({ x: z.number().finite(), y: z.number().finite() });

function isDay(text: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const day = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().startsWith(text);
}

const source = z.object({
  attribution: z.string().trim().min(1).max(300),
  license: z.string().trim().min(1).max(120),
  extractedOn: z.string().refine(isDay, "Give the extract date as a day, such as 2026-12-01."),
});
const street = z.object({
  sourceId: z.string().min(1),
  name: z.string().optional(),
  roadClass: z.string().min(1),
  /** The parts inside the circle, in the source's order. */
  paths: z.array(z.array(point).min(2)).min(1),
});
const placedWith = z.object({
  latitudeDeg: z.number().finite(), longitudeDeg: z.number().finite(), trueNorthDeg: z.number().finite(), basePointMm: point,
});
const leftOut = z.object({
  outside: z.number().int(), notBuilt: z.number().int(), otherClass: z.number().int(), noId: z.number().int(), unreadable: z.number().int(),
});
const recordSchema = z.looseObject({
  kind: z.literal(STREET_REFERENCE_KIND), id, name: z.string().min(1), source, radiusMm: z.number().positive(),
  placedWith, streets: z.array(street).min(1), leftOut,
});
const commandSchema = z.object({
  type: z.literal(IMPORT_STREET_REFERENCE), id, name: z.string().trim().min(1).max(120),
  geoJson: z.string().max(MAX_FILE_CHARACTERS), source: source.strict(),
  radiusMm: z.number().positive().max(MAX_STREET_REFERENCE_RADIUS_MM),
  roadClasses: z.array(z.string().trim().min(1).max(60)).min(1).max(40).optional(),
  levelId: id.optional(), replace: z.boolean().optional(),
}).strict();

export type ReferenceStreet = z.output<typeof street>;
export type StreetReferenceLeftOut = z.output<typeof leftOut>;
export interface StreetReference {
  readonly id: string;
  readonly name: string;
  readonly source: z.output<typeof source>;
  readonly radiusMm: number;
  readonly placedWith: z.output<typeof placedWith>;
  readonly streets: readonly ReferenceStreet[];
  readonly leftOut: StreetReferenceLeftOut;
}

export function readStreetReference(record: object): StreetReference | null {
  const parsed = recordSchema.safeParse(record);
  return parsed.success ? parsed.data : null;
}

// ---- Reading the file ----

const feature = z.looseObject({
  type: z.literal("Feature"),
  id: z.union([z.string(), z.number()]).optional(),
  properties: z.record(z.string(), z.unknown()).nullish(),
  geometry: z.looseObject({ type: z.string(), coordinates: z.unknown() }).nullish(),
});
const collection = z.looseObject({ type: z.literal("FeatureCollection"), features: z.array(z.unknown()) });
const lonLat = z.array(z.number().finite()).min(2);

/** The way an OpenStreetMap export names itself: `way/123`, on the feature or in its `@id` or `id` tag. */
function wayId(row: z.output<typeof feature>): string | null {
  for (const raw of [row.id, row.properties?.["@id"], row.properties?.id]) {
    const match = typeof raw === "string" ? /^(?:way\/)?(\d+)$/.exec(raw.trim()) : typeof raw === "number" && Number.isSafeInteger(raw) && raw > 0 ? [raw, String(raw)] : null;
    if (match) return `way/${match[1]}`;
  }
  return null;
}

/** To a tenth of a millimetre, like the points the map gives. */
const roundMm = (mm: number): number => Math.round(mm * 10) / 10;

/** The parts of a path within `radius` of `centre`, each ending on the circle where it leaves. */
export function pathInsideCircle(path: readonly Vec2[], centre: Vec2, radius: number): Vec2[][] {
  const parts: Vec2[][] = [];
  let open: Vec2[] | null = null;
  const push = (at: Vec2): void => {
    const last = open?.at(-1);
    if (open && last && Math.hypot(at.x - last.x, at.y - last.y) >= SAME_POINT_MM) open.push(at);
  };
  const close = (): void => {
    if (open && open.length > 1) parts.push(open);
    open = null;
  };
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i];
    if (!a || !b) continue;
    const d = { x: b.x - a.x, y: b.y - a.y }, f = { x: a.x - centre.x, y: a.y - centre.y };
    const dd = d.x * d.x + d.y * d.y;
    if (dd === 0) continue;
    // |a + t d - centre| = radius
    const half = (f.x * d.x + f.y * d.y) / dd;
    const root = half * half - (f.x * f.x + f.y * f.y - radius * radius) / dd;
    if (root <= 0) { close(); continue; }
    const from = Math.max(0, -half - Math.sqrt(root)), to = Math.min(1, -half + Math.sqrt(root));
    if (from >= to) { close(); continue; }
    const at = (t: number): Vec2 => (t === 0 ? a : t === 1 ? b : { x: roundMm(a.x + d.x * t), y: roundMm(a.y + d.y * t) });
    if (from > 0) close();
    if (!open) open = [at(from)];
    push(at(to));
    if (to < 1) close();
  }
  close();
  return parts;
}

export interface StreetExtract {
  readonly streets: readonly ReferenceStreet[];
  readonly leftOut: StreetReferenceLeftOut;
}

/** The streets of one GeoJSON extract, placed on the plan and cut to a circle about the site. Says why when it can't be used. */
export function readStreetExtract(
  geoJson: string, origin: SiteGeoOrigin, radiusMm: number, roadClasses?: readonly string[],
): StreetExtract | { readonly problem: string } {
  let raw: unknown;
  try { raw = JSON.parse(geoJson); } catch { return { problem: "The street file isn't valid JSON. Export it from OpenStreetMap as GeoJSON." }; }
  const file = collection.safeParse(raw);
  if (!file.success) return { problem: "The street file isn't a GeoJSON FeatureCollection. Export it from OpenStreetMap as GeoJSON." };
  const wanted = roadClasses ? new Set(roadClasses) : null;
  const centre = origin.basePointMm ?? { x: 0, y: 0 };
  const left = { outside: 0, notBuilt: 0, otherClass: 0, noId: 0, unreadable: 0 };
  const seen = new Map<string, string>();
  const streets: ReferenceStreet[] = [];
  let points = 0;
  for (const item of file.data.features) {
    const row = feature.safeParse(item);
    if (!row.success) { left.unreadable++; continue; }
    const { properties, geometry } = row.data;
    const highway = properties?.highway;
    // Crossings, signals and stops are points tagged `highway`; plazas are areas. Neither has a centerline.
    if (typeof highway !== "string" || geometry?.type !== "LineString" || properties?.area === "yes") continue;
    const roadClass = highway.trim();
    if (!roadClass) { left.unreadable++; continue; }
    if (NOT_BUILT.has(roadClass)) { left.notBuilt++; continue; }
    if (wanted && !wanted.has(roadClass)) { left.otherClass++; continue; }
    const sourceId = wayId(row.data);
    if (!sourceId) { left.noId++; continue; }
    const line = z.array(lonLat).min(2).safeParse(geometry.coordinates);
    if (!line.success || line.data.some(([lon = 0, lat = 0]) => Math.abs(lon) > 180 || Math.abs(lat) > 90)) { left.unreadable++; continue; }
    // Never clip a false chord through the site from a way on the far side of the globe.
    if (line.data.some(([lon = 0], i, coords) => i > 0 && crossesSiteProjectionSeam(coords[i - 1]?.[0] ?? lon, lon, origin))) {
      left.unreadable++;
      continue;
    }
    const shape = JSON.stringify(line.data);
    const before = seen.get(sourceId);
    if (before === shape) continue;
    if (before !== undefined) return { problem: `The street file holds ${sourceId} twice, with different points. Export one area at a time.` };
    seen.set(sourceId, shape);
    const path = line.data.map(([lon = 0, lat = 0]) => wgs84ToLocalSiteMm(lat, lon, origin));
    const paths = pathInsideCircle(path, centre, radiusMm);
    if (paths.length === 0) { left.outside++; continue; }
    points += paths.reduce((n, p) => n + p.length, 0);
    const name = typeof properties?.name === "string" ? properties.name.trim().slice(0, 120) : "";
    streets.push({ sourceId, ...(name ? { name } : {}), roadClass: roadClass.slice(0, 60), paths });
  }
  if (streets.length === 0) return { problem: "No street in the file crosses the circle. Check the site's latitude and longitude, or use a larger radius." };
  if (streets.length > MAX_REFERENCE_STREETS) return { problem: `${streets.length} streets cross the circle. The most is ${MAX_REFERENCE_STREETS}. Use a smaller radius, or name the road classes to keep.` };
  if (points > MAX_REFERENCE_POINTS) return { problem: `The streets in the circle have ${points} points. The most is ${MAX_REFERENCE_POINTS}. Use a smaller radius, or name the road classes to keep.` };
  return { streets: streets.sort((a, b) => Number(a.sourceId.slice(4)) - Number(b.sourceId.slice(4))), leftOut: left };
}

// ---- The record ----

/** The largest position error the flat map adds inside the circle, mm. */
export function flatMapErrorMm(latitudeDeg: number, radiusMm: number): number {
  return ((radiusMm * radiusMm) / 2) * Math.abs(Math.tan((latitudeDeg * Math.PI) / 180)) / EARTH_RADIUS_MM;
}

const sameOrigin = (a: StreetReference["placedWith"], b: SiteGeoOrigin | null): boolean =>
  b !== null && a.latitudeDeg === b.latitudeDeg && a.longitudeDeg === b.longitudeDeg && a.trueNorthDeg === (b.trueNorthDeg ?? 0)
  && a.basePointMm.x === (b.basePointMm?.x ?? 0) && a.basePointMm.y === (b.basePointMm?.y ?? 0);

const lengthOf = (path: readonly Vec2[]): number => path.reduce((sum, p, i) => {
  const q = path[i - 1];
  return q ? sum + Math.hypot(p.x - q.x, p.y - q.y) : 0;
}, 0);

const creditOf = (ref: StreetReference): string => `${ref.source.attribution}, ${ref.source.license}, ${ref.source.extractedOn}. Reference only, not surveyed.`;

/** Each street name once, just above the longest straight of the streets that carry it. */
function nameGraphics(ref: StreetReference, scale: number): PlanGraphic[] {
  const best = new Map<string, { a: Vec2; b: Vec2; length: number }>();
  for (const s of ref.streets) {
    if (!s.name) continue;
    for (const path of s.paths) {
      for (let i = 1; i < path.length; i++) {
        const a = path[i - 1], b = path[i];
        if (!a || !b) continue;
        const length = Math.hypot(b.x - a.x, b.y - a.y);
        if (length > (best.get(s.name)?.length ?? 0)) best.set(s.name, { a, b, length });
      }
    }
  }
  return [...best].map(([name, { a, b }]) => {
    let deg = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
    if (deg > 90) deg -= 180;
    if (deg <= -90) deg += 180;
    const turn = (deg * Math.PI) / 180, off = scale;
    return { form: "text", at: { x: (a.x + b.x) / 2 - Math.sin(turn) * off, y: (a.y + b.y) / 2 + Math.cos(turn) * off }, text: name.toUpperCase(), heightMm: 2, rotationDeg: deg, anchor: "middle" };
  });
}

export const STREET_REFERENCE_KIND_ROW: ElementKindItem = {
  kind: STREET_REFERENCE_KIND,
  label: "Street reference",
  // Someone else's map, not a built thing or a design: never an IFC product.
  nature: "record",
  // It says where on earth the site is.
  play: false,
  upgrade: { newForOlderPeers: true },
  read: (record) => readStreetReference(record)
    ? { ok: true }
    : { ok: false, reason: "A street reference needs its credit, license and extract date, the site location it was placed with, and at least one street." },
  anchor: (el) => readStreetReference(el)?.placedWith.basePointMm ?? null,
  tagText: (el) => {
    const ref = readStreetReference(el);
    return ref ? `${ref.name}: ${creditOf(ref)}` : null;
  },
  planGraphics: (el, ctx) => {
    if (ctx.lookingUp) return [];
    if (ctx.discipline !== undefined && ctx.discipline !== "civil" && ctx.discipline !== "site") return [];
    const ref = readStreetReference(el);
    if (!ref) return null;
    const low = ref.streets.flatMap((s) => s.paths.flat()).reduce((y, p) => Math.min(y, p.y), Infinity);
    return [
      ...ref.streets.flatMap((s) => s.paths.map((points): PlanGraphic => ({ form: "polyline", points, closed: false, pen: "thin", dash: "center", tone: "halftone" }))),
      ...nameGraphics(ref, ctx.scale),
      { form: "text", at: { x: ref.placedWith.basePointMm.x, y: low }, text: creditOf(ref), heightMm: 1.8, rotationDeg: 0, anchor: "middle", paperOffsetMm: { x: 0, y: 3 } },
    ];
  },
};

export const IMPORT_STREET_REFERENCE_COMMAND: PackCommandDef = {
  type: IMPORT_STREET_REFERENCE,
  schema: commandSchema,
  execute(model, command) {
    return guard(() => {
      const parsed = commandSchema.safeParse(command);
      if (!parsed.success) {
        refuse("invalid_value", `Give the street reference an id, a name, the GeoJSON text, a radius of up to ${lengthText(MAX_STREET_REFERENCE_RADIUS_MM, unitSystemOf(model))}, and the source's credit, license and extract date (YYYY-MM-DD).`);
      }
      const given = parsed.data;
      const reader = new TrackedReader(model);
      const refId = asElementId(given.id);
      const before = reader.find(refId);
      if (before && String(before.kind) !== STREET_REFERENCE_KIND) refuse("wrong_kind", `${refId} is another kind of element. Choose another id.`, [refId]);
      if (before && !given.replace) refuse("already_exists", `Street reference ${refId} already exists. Choose another id, or set replace to put this extract in its place.`, [refId]);
      const site = reader.find(asElementId(SITE_ID));
      const origin = siteOriginFromElement(site?.kind === "site" ? site : null);
      if (!origin) refuse("invalid_value", "Set the site's latitude and longitude first. Street points are placed from them.", [asElementId(SITE_ID)]);
      const read = readStreetExtract(given.geoJson, origin, given.radiusMm, given.roadClasses);
      if ("problem" in read) refuse("invalid_value", read.problem);
      const level = given.levelId === undefined ? undefined : reader.get(asElementId(given.levelId));
      if (level && level.kind !== "level") refuse("wrong_kind", "Choose a level for the street reference.", [level.id]);
      const ref: StreetReference = {
        id: given.id, name: given.name, source: given.source, radiusMm: given.radiusMm,
        placedWith: { latitudeDeg: origin.latitudeDeg, longitudeDeg: origin.longitudeDeg, trueNorthDeg: origin.trueNorthDeg ?? 0, basePointMm: origin.basePointMm ?? { x: 0, y: 0 } },
        ...read,
      };
      const working = draftElements(model.elements);
      const record = {
        ...before, ...ref, kind: STREET_REFERENCE_KIND, id: refId, version: before?.version ?? 0, authoredRev: before?.authoredRev ?? {},
        ...(level ? { levelId: level.id, partition: { zone: "Z1", discipline: "civil", ...before?.partition, level: level.name } } : {}),
      };
      working[refId] = record as BimElement;
      return finish(reader, working, [refId], [], () => [], {
        summary: [`${before ? "Replaced" : "Placed"} street reference ${ref.name}: ${ref.streets.length} streets from ${ref.source.attribution}, ${ref.source.extractedOn}. Reference only, not surveyed.`],
      });
    });
  },
};

// ---- What is placed ----

export interface StreetReferenceReport extends StreetReference {
  /** `site_changed`: the site's location, true north or base point is not what the streets were placed with. Import them again. */
  readonly status: "current" | "site_changed";
  readonly surveyed: false;
  readonly streetCount: number;
  readonly lengthMm: number;
  /** The most the flat map can shift a point inside the circle, mm. The source's own error is not known. */
  readonly flatMapErrorMm: number;
}

export function evaluateStreetReferences(model: ModelState): readonly StreetReferenceReport[] {
  const site = model.elements[SITE_ID];
  const origin = siteOriginFromElement(site?.kind === "site" ? siteOf(model) : null);
  return [...recordsOfKinds(model.elements, [STREET_REFERENCE_KIND])].filter(isLiveElement).flatMap((el): StreetReferenceReport[] => {
    const ref = readStreetReference(el);
    if (!ref) return [];
    const { id: refId, name, source: from, radiusMm, placedWith: placed, streets, leftOut: left } = ref;
    return [{
      id: refId, name, source: from, radiusMm, placedWith: placed, streets, leftOut: left,
      status: sameOrigin(placed, origin) ? "current" : "site_changed", surveyed: false, streetCount: streets.length,
      lengthMm: streets.reduce((sum, s) => sum + s.paths.reduce((n, p) => n + lengthOf(p), 0), 0),
      flatMapErrorMm: flatMapErrorMm(placed.latitudeDeg, radiusMm),
    }];
  }).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export const CIVIL_STREET_REFERENCE_READ = {
  id: STREET_REFERENCE_READ_ID,
  label: "Streets placed from a map extract: their paths, source, date, and whether the site has moved since",
  run(model, _input, scope) {
    if (!scope?.complete && !(scope?.holdsAll(STREET_REFERENCE_KIND) && scope.holdsAll("site"))) {
      return { refused: `To read the street references, add "${STREET_REFERENCE_KIND}" and "site" to reads.kinds, with no level or zone filter.` };
    }
    return evaluateStreetReferences(model);
  },
} satisfies PackReadDef;

const LEFT_OUT_WORDS: Readonly<Record<keyof StreetReferenceLeftOut, string>> = {
  outside: "outside the circle", notBuilt: "not built (proposed, under construction or gone)", otherClass: "of a class not asked for",
  noId: "without an OpenStreetMap way number", unreadable: "with points that can't be read",
};

export const STREET_REFERENCE_SHEET: CalcSheetTemplateRow = {
  id: STREET_REFERENCE_SHEET_ID,
  label: "Street reference",
  discipline: "civil",
  build(model, request) {
    const wanted = request.options?.referenceId;
    if (typeof wanted !== "string") return { refused: "Street reference: choose the street reference to list." };
    const ref = evaluateStreetReferences(model).find((r) => r.id === wanted);
    if (!ref) return { refused: `Street reference: ${wanted} is not in the model.` };
    const units = unitSystemOf(model);
    const len = (mm: number): string => lengthText(mm, units);
    const left = (Object.keys(LEFT_OUT_WORDS) as (keyof StreetReferenceLeftOut)[]).filter((k) => ref.leftOut[k] > 0);
    return {
      template: STREET_REFERENCE_SHEET_ID,
      title: "Street reference",
      inputs: [
        { key: "streets", label: "Streets inside the circle", unit: "streets", bind: { from: "typed", value: ref.streetCount }, basis: `${len(ref.radiusMm)} about the site's base point` },
      ],
      lookups: [], steps: [], checks: [], citations: [],
      sections: [
        {
          title: "Source", headers: ["What", "Value"], rows: [
            ["Credit", ref.source.attribution], ["License", ref.source.license], ["Extract date", ref.source.extractedOn],
            ["Standing", "Reference only. Not surveyed. No widths or elevations."],
            ["Placed from", `${ref.placedWith.latitudeDeg}, ${ref.placedWith.longitudeDeg} (WGS84), true north ${ref.placedWith.trueNorthDeg}°`],
            ["Error from the flat map", `up to ${len(ref.flatMapErrorMm)}. The source's own error is not known.`],
            ["Site", ref.status === "current" ? "Same location as when placed" : "Moved since. Import the streets again."],
            ...left.map((k) => ["Left out", `${ref.leftOut[k]} ${LEFT_OUT_WORDS[k]}`]),
          ],
        },
        {
          title: "Streets", headers: ["Source ID", "Name", "Class in the source", "Length shown"],
          rows: ref.streets.map((s) => [s.sourceId, s.name ?? "Not given", s.roadClass.replace(/_/g, " "), len(s.paths.reduce((n, p) => n + lengthOf(p), 0))]),
        },
      ],
      result: { key: "streets", label: "Streets inside the circle" },
      reads: [ref.id as ElementId, SITE_ID as ElementId],
    };
  },
};
