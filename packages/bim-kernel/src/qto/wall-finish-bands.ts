// SPDX-License-Identifier: Apache-2.0
/**
 * Finishes that cover only some heights of a wall face, such as tile to 1.2 m with paint above: the area of each band,
 * the area it leaves to the wall's own finish, and whether a height the caller requires is covered.
 *
 * Built on the measured faces of `roomWallFinishes`. The required heights are the caller's own, each with its source.
 * No code height is built in, and "covered" says only that a band is there, not that its assembly is suitable.
 */
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { contentDigestOfSync } from "../authorship/content-digest";
import { utf8Bytes, type ContentDigest } from "../authorship/canonical";
import { canonicalJson } from "../canonical";
import { elementsOfKind } from "../store";
import type { ElementId, ModelState } from "../types";
import { roomWallFinishes, wallFacePart, type RoomFaceNotMeasured, type RoomNotRead, type RoomWallFace, type WallFacePart } from "./room-wall-finishes";

/** One wall face. Without a side, every face of the wall that the room shows. Without a room, in every room read. */
export interface WallBandFace {
  readonly wallId: string;
  /** Looking from the wall's start to its end. `end`: a bare end of the wall. */
  readonly side?: "left" | "right" | "end";
  readonly spaceId?: string;
}

/** Where a band or a requirement applies: all the faces of some rooms, some faces, or both. One of the two must be given. */
export interface WallBandPlace {
  readonly spaceIds?: readonly string[];
  readonly faces?: readonly WallBandFace[];
}

export interface WallFinishBand extends WallBandPlace {
  readonly id: string;
  readonly materialId: string;
  /** Heights above the room's level. `from` is the floor when left out. */
  readonly from?: Measure;
  readonly to: Measure;
}

export interface WallCoverRequirement extends WallBandPlace {
  readonly id: string;
  /** Who sets the height, such as a specification section or the project's own standard. */
  readonly source: string;
  readonly from?: Measure;
  readonly to: Measure;
  /** Only these materials count, in a band or as the wall's own finish. Left out: any band counts, and the wall's own finish doesn't. */
  readonly materialIds?: readonly string[];
}

export interface WallFinishBandOptions {
  readonly bands: readonly WallFinishBand[];
  readonly required?: readonly WallCoverRequirement[];
}

interface OnFace {
  readonly spaceId: ElementId;
  readonly roomNumber: string;
  readonly roomName: string;
  readonly wallId: ElementId;
  readonly side: RoomWallFace["side"];
}

interface FaceArea {
  readonly grossArea: Measure;
  /** Null when an opening on this wall can't be placed. */
  readonly openingsArea: Measure | null;
  readonly netArea: Measure | null;
}

export interface WallBandRow extends OnFace, FaceArea {
  readonly bandId: string;
  readonly materialId: string;
  readonly length: Measure;
  /** Where the band starts and stops on this face, above the room's level. */
  readonly bottom: Measure;
  readonly top: Measure;
  /** The face ends before the band does: at a ceiling, or at the wall's own top or base. */
  readonly cutByFace: boolean;
}

/** What the bands leave to the wall's own finish, on a face that has at least one band. */
export interface WallBandRemainder extends OnFace, FaceArea {
  /** Null when the wall's own finish can't be told. */
  readonly materialId: string | null;
}

export interface WallUncovered {
  readonly from: Measure;
  readonly to: Measure;
  /** Bare wall there, less openings. Null when an opening can't be placed. */
  readonly area: Measure | null;
}

export type WallCoverStatus =
  | "covered"
  /** `uncovered` says where. */
  | "short"
  /** The wall or ceiling stops within the required heights, so there is less wall than the requirement asks to cover. */
  | "face_too_low"
  /** An opening whose size or place isn't known is on this wall, or the wall's own finish can't be told. */
  | "not_known";

export interface WallCoverRow extends OnFace {
  readonly requirementId: string;
  readonly source: string;
  readonly status: WallCoverStatus;
  readonly uncovered: readonly WallUncovered[];
}

export interface WallFinishBandTotal {
  readonly bandId: string;
  readonly materialId: string;
  readonly faces: number;
  readonly grossArea: Measure;
  /** Null when any of its faces has no net area. */
  readonly netArea: Measure | null;
}

export interface WallFinishBandTakeoff {
  readonly rows: readonly WallBandRow[];
  readonly totals: readonly WallFinishBandTotal[];
  readonly remainders: readonly WallBandRemainder[];
  readonly cover: readonly WallCoverRow[];
  /** Edges in a named room, or on a named wall, that have no measured face. */
  readonly notMeasured: readonly { readonly spaceId: ElementId; readonly elementId: ElementId; readonly lengthMm: number; readonly reason: RoomFaceNotMeasured }[];
  readonly notRead: readonly { readonly spaceId: string; readonly reason: RoomNotRead }[];
  /** Named faces that no room read shows, such as an outside face, with the band or requirement that names them. */
  readonly facesNotFound: readonly (WallBandFace & { readonly usedBy: string })[];
  /** Every named face was found and measured, with its net areas. It says nothing of `cover`. */
  readonly complete: boolean;
  /** The same digest means the same result. Keep it with a copy: once a wall, opening or band behind it changes, a new one differs. */
  readonly digest: ContentDigest;
}

const m2 = (value: number): Measure => measure("area", value, "m2");
const mm = (value: number): Measure => measure("length", value, "mm");
/** Array.isArray without its narrowing to any[]. */
const isList = (value: unknown): boolean => Array.isArray(value);
const text = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
const SIDES: ReadonlySet<unknown> = new Set(["left", "right", "end"]);
/** Heights this close are the same height, mm. */
const SAME_MM = 0.5;
/** Bare wall smaller than this is round-off, m². */
const NOTHING_M2 = 1e-6;

/** Heights in mm above the room's level. */
type Span = readonly [from: number, to: number];
interface Placed<T> { readonly spec: T; readonly name: string; readonly span: Span }

function heightOf(value: Measure | undefined, what: string, name: string): number {
  if (value === undefined) return 0;
  const v = value.kind === "length" ? measureIn(value, "mm") : NaN;
  if (!Number.isFinite(v) || v < 0) throw new RangeError(`${name}: ${what} must be a height above the floor, 0 or more.`);
  return v;
}

function check<T extends WallFinishBand | WallCoverRequirement>(specs: readonly T[], noun: string): Placed<T>[] {
  const ids = new Set<string>();
  return specs.map((spec, i) => {
    if (!text(spec?.id)) throw new RangeError(`${noun} ${i + 1} needs an id.`);
    const name = `${noun} "${spec.id}"`;
    if (ids.has(spec.id)) throw new RangeError(`${name} is listed twice. Give each its own id.`);
    ids.add(spec.id);
    if (spec.to === undefined) throw new RangeError(`${name} needs a top height, to.`);
    const span: Span = [heightOf(spec.from, "from", name), heightOf(spec.to, "to", name)];
    if (span[1] - span[0] <= SAME_MM) throw new RangeError(`${name}: to must be above from.`);
    if (spec.spaceIds === undefined && spec.faces === undefined) throw new RangeError(`${name}: say where it goes, with spaceIds, faces or both.`);
    for (const [key, list] of [["spaceIds", spec.spaceIds], ["faces", spec.faces]] as const) {
      if (list !== undefined && (!isList(list) || list.length === 0)) throw new RangeError(`${name}: ${key} must list at least one. Leave it out if it isn't needed.`);
    }
    if (spec.spaceIds?.some((id) => !text(id))) throw new RangeError(`${name}: spaceIds must be a list of room ids.`);
    for (const f of spec.faces ?? []) {
      if (!text(f?.wallId)) throw new RangeError(`${name}: every face needs a wallId.`);
      if (f.side !== undefined && !SIDES.has(f.side)) throw new RangeError(`${name}: side must be left, right or end, looking from the wall's start to its end.`);
      if (f.spaceId !== undefined && !text(f.spaceId)) throw new RangeError(`${name}: a face's spaceId must be a room's id.`);
    }
    return { spec, name, span };
  });
}

const names = (f: WallBandFace, spaceId: string, wallId: string, side?: RoomWallFace["side"]): boolean =>
  f.wallId === wallId && (f.spaceId ?? spaceId) === spaceId && (side === undefined || (f.side ?? side) === side);
const inPlace = (place: WallBandPlace, spaceId: string, wallId: string, side?: RoomWallFace["side"]): boolean =>
  (place.spaceIds?.includes(spaceId) ?? false) || (place.faces?.some((f) => names(f, spaceId, wallId, side)) ?? false);

/** What is left of `whole` once the spans, which may overlap, are taken out. */
function outside(whole: Span, spans: readonly Span[]): Span[] {
  const left: Span[] = [];
  let reached = whole[0];
  for (const [a, b] of [...spans].sort((x, y) => x[0] - y[0])) {
    if (a - reached > SAME_MM) left.push([reached, Math.min(a, whole[1])]);
    reached = Math.max(reached, b);
    if (reached >= whole[1]) break;
  }
  if (whole[1] - reached > SAME_MM) left.push([reached, whole[1]]);
  return left.filter(([a, b]) => b - a > SAME_MM);
}

const areaOf = (parts: readonly (WallFacePart | null)[]): FaceArea => {
  const gross = parts.reduce((sum, p) => sum + (p?.grossM2 ?? 0), 0);
  const net = parts.reduce<number | null>((sum, p) => (sum === null || p?.netM2 === null ? null : sum + (p?.netM2 ?? 0)), 0);
  return { grossArea: m2(gross), openingsArea: net === null ? null : m2(Math.max(0, gross - net)), netArea: net === null ? null : m2(net) };
};

/** Bands of finish on wall faces, and the heights they must cover. Throws a `RangeError` saying which input is wrong. */
export function wallFinishBands(model: Pick<ModelState, "elements">, options: WallFinishBandOptions): WallFinishBandTakeoff {
  if (!isList(options?.bands)) throw new RangeError("bands must be a list. Give an empty one to check only the walls' own finishes.");
  if (options.required !== undefined && !isList(options.required)) throw new RangeError("required must be a list.");
  const bands = check(options.bands, "Band");
  const required = check(options.required ?? [], "Requirement");
  if (bands.length + required.length === 0) throw new RangeError("Give at least one band or requirement.");
  for (const { spec, name } of bands) if (!text(spec.materialId)) throw new RangeError(`${name} needs a materialId.`);
  for (const { spec, name } of required) {
    if (!text(spec.source)) throw new RangeError(`${name} needs a source: say who sets the height.`);
    if (spec.materialIds !== undefined && (!isList(spec.materialIds) || spec.materialIds.length === 0 || !spec.materialIds.every(text))) throw new RangeError(`${name}: materialIds must list at least one material id. Leave it out if any band will do.`);
  }

  const places: readonly { readonly place: WallBandPlace; readonly usedBy: string }[] = [...bands, ...required].map(({ spec, name }) => ({ place: spec, usedBy: name }));
  const asked = new Set(places.flatMap(({ place }) => [...(place.spaceIds ?? []), ...(place.faces ?? []).flatMap((f) => (f.spaceId !== undefined ? [f.spaceId] : []))]));
  // A face that names no room could be in any of them.
  const anyRoom = places.some(({ place }) => place.faces?.some((f) => f.spaceId === undefined));
  const every = anyRoom ? elementsOfKind(model.elements, "space").map((el) => el.id) : [];
  const read = roomWallFinishes(model, { spaceIds: [...asked, ...every] });

  const rows: WallBandRow[] = [];
  const remainders: WallBandRemainder[] = [];
  const cover: WallCoverRow[] = [];
  const found = new Set<WallBandFace>();
  for (const room of read.rooms) for (const face of room.faces) {
    for (const { place } of places) for (const f of place.faces ?? []) if (names(f, room.spaceId, face.wallId, face.side)) found.add(f);
    const here = bands.filter(({ spec }) => inPlace(spec, room.spaceId, face.wallId, face.side)).sort((a, b) => a.span[0] - b.span[0]);
    const rules = required.filter(({ spec }) => inPlace(spec, room.spaceId, face.wallId, face.side));
    if (here.length + rules.length === 0) continue;
    const on: OnFace = { spaceId: room.spaceId, roomNumber: room.number, roomName: room.name, wallId: face.wallId, side: face.side };
    const part = ([from, to]: Span) => wallFacePart(model, room.spaceId, face, from, to);
    const before = rows.length;
    here.forEach((band, i) => {
      const above = here[i + 1];
      if (above && band.span[1] - above.span[0] > SAME_MM) throw new RangeError(`${band.name} and ${above.name} overlap on wall ${face.wallId} in room ${room.number}. End one where the other starts.`);
      const p = part(band.span);
      if (!p) return;
      rows.push({
        ...on, bandId: band.spec.id, materialId: band.spec.materialId, length: mm(face.lengthMm), bottom: mm(p.bottomMm), top: mm(p.topMm),
        cutByFace: p.cutByFace,
        ...areaOf([p]),
      });
    });
    if (rows.length > before) {
      const left = outside([face.bottomMm, face.topMm], here.map((b) => b.span));
      remainders.push({ ...on, materialId: face.material?.materialId ?? null, ...areaOf(left.map(part)) });
    }

    for (const { spec, span } of rules) {
      const accepted = here.filter((b) => spec.materialIds?.includes(b.spec.materialId) ?? true);
      const others = here.filter((b) => !accepted.includes(b)).map((b) => b.span);
      const gaps = outside(span, accepted.map((b) => b.span));
      // An incompatible band hides the base, even if the base material is unknown.
      const ownCounts = spec.materialIds !== undefined && (face.material === null || spec.materialIds.includes(face.material.materialId));
      const onOwn = ownCounts ? gaps.flatMap((o) => outside(o, others)) : [];
      const known = ownCounts ? gaps.flatMap((o) => outside(o, onOwn)) : gaps;
      const missing = (o: Span): WallUncovered[] => {
        const p = part(o);
        return !p || (p.netM2 !== null && p.netM2 <= NOTHING_M2) ? [] : [{ from: mm(p.bottomMm), to: mm(p.topMm), area: p.netM2 === null ? null : m2(p.netM2) }];
      };
      const uncovered = known.flatMap(missing);
      const surely = uncovered.some((u) => u.area !== null);
      if (face.material === null) uncovered.push(...onOwn.flatMap(missing));
      const low = part(span)?.cutByFace ?? true;
      const status: WallCoverStatus = surely ? "short" : uncovered.length > 0 ? "not_known" : low ? "face_too_low" : "covered";
      cover.push({ ...on, requirementId: spec.id, source: spec.source, status, uncovered });
    }
  }

  const totals = bands.map(({ spec }): WallFinishBandTotal => {
    const own = rows.filter((r) => r.bandId === spec.id);
    const net = own.reduce<number | null>((sum, r) => (sum === null || r.netArea === null ? null : sum + r.netArea.value), 0);
    return { bandId: spec.id, materialId: spec.materialId, faces: own.length, grossArea: m2(own.reduce((sum, r) => sum + r.grossArea.value, 0)), netArea: net === null ? null : m2(net) };
  });
  const notMeasured = read.rooms.flatMap((room) => room.notMeasured
    .filter((n) => places.some(({ place }) => inPlace(place, room.spaceId, n.elementId)))
    .map((n) => ({ spaceId: room.spaceId, ...n })));
  // Reading every room for one wall doesn't make the others' troubles this takeoff's.
  const notRead = read.notRead.filter((r) => asked.has(r.spaceId));
  const facesNotFound = places.flatMap(({ place, usedBy }) => (place.faces ?? []).filter((f) => !found.has(f)).map((f) => ({ ...f, usedBy })));
  const body = { rows, totals, remainders, cover, notMeasured, notRead, facesNotFound };
  return {
    ...body,
    complete: rows.length + cover.length > 0 && notMeasured.length + notRead.length + facesNotFound.length === 0 && totals.every((t) => t.netArea !== null && t.faces > 0),
    digest: contentDigestOfSync(utf8Bytes(canonicalJson({ ...body, bands: options.bands, required: options.required ?? [] })), "sha512"),
  };
}
