// SPDX-License-Identifier: Apache-2.0
import { ceilingsAlong } from "../ceilings/ceiling-index";
import { ceilingPlanPieces, ceilingSlope, isOpenToStructure } from "../ceilings/read";
import { areaConvexPieces, convexIntersectionArea } from "../placement/area-pieces";
import { spacesAtPoint } from "./space-index";
import { levelOf } from "../fields/providers/level-room";
import { partToWorld } from "../parts";
import { questionsWithStatus } from "../questions/question-index";
import { elementsOfKind } from "../store";
import type { BimElement, ElementId, PartInstance, Vec2 } from "../types";
import { boundaryFactsIn, type BoundaryFact } from "./boundary-facts";
import { ancestorsOf, childrenOf } from "./nesting";
import { partCloseness, SPACE_ASSEMBLY_PART_LABELS, SPACE_ASSEMBLY_PARTS, spaceAssemblies, type SpaceAssemblies, type SpaceAssembly, type SpaceAssemblyPart } from "./space-assemblies";
import { outlineAreaMm2, outlineFault, spaceAreaM2, spaceOutlines, MM2_PER_M2 } from "./space-geometry";
import type { Space } from "./types";

/**
 * "Rooms like this one" inside one model (#2265, first slice). Given one
 * space, every other space is compared with it property by property: use,
 * floor area, aspect, ceiling height, exterior wall length, doors and the
 * assemblies around it (`space-assemblies.ts`: the layer sets of its walls,
 * of the slab under it and of the slab or roof over it). The
 * caller states the weights; none ship as the right ones. Each match lists
 * how close each property is, and a property either space can't give is
 * named as missing with the reason, and counts as no match. The order is the
 * weighted mean of the closeness figures, printed with every match: nothing
 * is hidden.
 *
 * A read: it saves nothing and reads only what the model holds.
 */

export const SIMILAR_SPACE_PROPERTIES = ["use", "area", "aspect", "ceilingHeight", "exteriorWallLength", "doors", "assemblies"] as const;
export type SimilarSpaceProperty = (typeof SIMILAR_SPACE_PROPERTIES)[number];
export type SimilarSpaceWeights = Readonly<Partial<Record<SimilarSpaceProperty, number>>>;

/** The unit each property is read in: SI, as the model stores it (use is a name, aspect and doors plain numbers). */
export const SIMILAR_SPACE_UNITS: Readonly<Record<SimilarSpaceProperty, string>> = {
  use: "",
  area: "m2",
  aspect: "ratio",
  ceilingHeight: "mm",
  exteriorWallLength: "m",
  doors: "ea",
  assemblies: "",
};

/** What a person calls each property (sheets and refusals). */
export const SIMILAR_SPACE_LABELS: Readonly<Record<SimilarSpaceProperty, string>> = {
  use: "Use",
  area: "Area",
  aspect: "Aspect",
  ceilingHeight: "Ceiling height",
  exteriorWallLength: "Exterior wall length",
  doors: "Doors",
  assemblies: "Assemblies",
};

export const SIMILAR_SPACES_DEFAULT_LIMIT = 5;
export const SIMILAR_SPACES_MAX_LIMIT = 50;

/** One property of one space: its value, or why it has none. */
export type SpaceTrait =
  | { readonly value: number | string; readonly missing?: undefined }
  | { readonly value: null; readonly missing: string };

export interface SpaceTraits {
  readonly spaceId: ElementId;
  readonly number: string;
  readonly name: string;
  readonly levelId: ElementId | null;
  readonly traits: Readonly<Record<SimilarSpaceProperty, SpaceTrait>>;
  /** The types of the walls around it, by name, sorted (bounded spaces only; empty otherwise). */
  readonly wallTypes: readonly string[];
  /** The types of the parts placed in it, as "Family: Type", sorted. */
  readonly partTypes: readonly string[];
  readonly openQuestions: readonly SimilarSpaceQuestion[];
  /** The layer sets of its walls, of the slab under it and of the slab or roof over it, or why each can't be read. */
  readonly assemblies: SpaceAssemblies;
}

export interface SimilarSpaceQuestion {
  readonly id: ElementId;
  readonly number: string;
  readonly text: string;
}

/** One property of one match beside the query. */
export interface SimilarSpaceComparison {
  readonly name: SimilarSpaceProperty;
  readonly unit: string;
  readonly weight: number;
  readonly query: number | string | null;
  readonly match: number | string | null;
  /** 0 to 1, three decimals: 1 the same, 0 nothing alike. Null when either side is missing. */
  readonly close: number | null;
  /** Which side can't give the property, and why. */
  readonly missing?: { readonly side: "query" | "match" | "both"; readonly reason: string };
  /** On `assemblies` only: each part (walls, floor, slab or roof above) beside the query's. */
  readonly parts?: readonly SimilarAssemblyPart[];
}

/** One part of the assemblies around a match beside the query's. A part either room can't give counts 0. */
export interface SimilarAssemblyPart {
  readonly part: SpaceAssemblyPart;
  readonly query: readonly SpaceAssembly[] | null;
  readonly match: readonly SpaceAssembly[] | null;
  /** 0 to 1, three decimals: share matched with share, the most alike pair of layer sets first. Null when either side is missing. */
  readonly close: number | null;
  readonly missing?: { readonly side: "query" | "match" | "both"; readonly reason: string };
}

export interface SimilarSpaceMatch {
  readonly spaceId: ElementId;
  readonly number: string;
  readonly name: string;
  readonly levelId: ElementId | null;
  /** Sum of weight × closeness over the stated weights, a missing property counting 0, three decimals. The order, printed. */
  readonly weighted: number;
  readonly properties: readonly SimilarSpaceComparison[];
  /** The weighted properties missing on either side. */
  readonly missing: readonly SimilarSpaceProperty[];
  /** What this space has that the query doesn't: wall and part types the query lacks, and every open question on it. */
  readonly extra: {
    readonly wallTypes: readonly string[];
    readonly partTypes: readonly string[];
    readonly openQuestions: readonly SimilarSpaceQuestion[];
  };
}

export interface SimilarSpaces {
  readonly query: SpaceTraits;
  /** The weights compared, each above 0, in property order. */
  readonly weights: Readonly<Partial<Record<SimilarSpaceProperty, number>>>;
  readonly results: readonly SimilarSpaceMatch[];
  /** How many spaces were compared (before the limit). */
  readonly compared: number;
  /** Spaces left out, and why: the ones the query sits inside or that sit inside it. */
  readonly excluded: readonly { readonly spaceId: ElementId; readonly number: string; readonly name: string; readonly reason: string }[];
}

export interface SimilarSpacesOptions {
  readonly weights: SimilarSpaceWeights;
  readonly limit?: number;
}

type Elements = Readonly<Record<string, BimElement>>;

const round3 = (v: number): number => Math.round(v * 1000) / 1000;
const COLLATOR = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

/** The weights in property order, or why they can't be used. Zero leaves a property out. */
export function similarSpaceWeightsProblem(weights: unknown): string | null {
  if (weights === undefined || weights === null) return `Give the weights: by: { use: 1, area: 1 } with any of ${SIMILAR_SPACE_PROPERTIES.join(", ")}. None ship as the right ones.`;
  if (typeof weights !== "object" || Array.isArray(weights)) return "The weights are an object of property names and numbers: by: { use: 1, area: 0.5 }.";
  const entries = Object.entries(weights as Record<string, unknown>);
  for (const [name, w] of entries) {
    if (!(SIMILAR_SPACE_PROPERTIES as readonly string[]).includes(name)) return `There is no property "${name}" to compare. Use ${SIMILAR_SPACE_PROPERTIES.join(", ")}.`;
    if (typeof w !== "number" || !Number.isFinite(w) || w < 0) return `The weight for ${name} must be a number 0 or above (0 leaves it out); it is ${JSON.stringify(w) ?? String(w)}.`;
  }
  if (!entries.some(([, w]) => (w as number) > 0)) return `Give at least one weight above 0: by: { use: 1, area: 1 }. An empty or all-zero list compares nothing.`;
  return null;
}

/** Where a part stands in plan: its insertion point, or 50 mm into the room for a wall-face part (as `roomOf` reads it). Null while only planned. */
function partAnchor(part: PartInstance): Vec2 | null {
  if (part.planned) return null;
  return part.host?.kind === "wall_face" || part.host?.kind === "linked_wall_face" ? partToWorld(part, { x: 0, y: 50 }) : part.position;
}

function closed(space: Space): boolean {
  return space.bounds.kind !== "bounded" || !space.bounds.open;
}

/** A single room height requires one flat elevation over its whole plan.
 * Use the same indexed ceiling inventory as point checks, including ceilings
 * drawn over a space without an explicit space link. */
function ceilingTrait(elements: Elements, space: Space): SpaceTrait {
  const fallback = space.ceilingHeightMm;
  const stated = typeof fallback === "number" && Number.isFinite(fallback) && fallback > 0 ? has(fallback) : missing("no ceiling height set");
  if (!closed(space)) return missing("room boundary is open");
  if (!space.levelId) return stated;
  let height: number | undefined;
  let uncovered = false;
  for (const outline of spaceOutlines(elements, space)) {
    if (outline.length < 3 || outlineFault(outline, 0)) return missing("room outline cannot be read");
    const xs = outline.map((p) => p.x), ys = outline.map((p) => p.y);
    const left = Math.min(...xs), right = Math.max(...xs);
    const low = Math.min(...ys), high = Math.max(...ys);
    const y = (low + high) / 2;
    const nearby = ceilingsAlong(elements, space.levelId, { x: left, y }, { x: right, y }, (high - low) / 2);
    if (!nearby.length) { uncovered = true; continue; }
    const floor = areaConvexPieces(outline);
    const covers: (readonly Vec2[])[] = [];
    for (const ceiling of nearby) {
      for (const { ring } of ceilingPlanPieces(ceiling)) {
        if (!floor.some((piece) => convexIntersectionArea(piece, ring) > 1e-6)) continue;
        if (isOpenToStructure(ceiling) || ceilingSlope(ceiling) || !(ceiling.heightMm > 0) || !Number.isFinite(ceiling.heightMm) ||
          (height !== undefined && height !== ceiling.heightMm)) return missing("no single ceiling height");
        height = ceiling.heightMm;
        covers.push(ring);
      }
    }
    if (!covers.length || areaConvexPieces(outline, covers).length) uncovered = true;
  }
  if (height === undefined) return stated;
  return uncovered ? missing("ceiling covers only part of the room") : has(height);
}

/** The smallest rectangle around a set of points (any rotation): its long side over its short side. Null when it has no width. */
function aspectOf(points: readonly Vec2[]): number | null {
  const pts = [...points].filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y)).sort((a, b) => a.x - b.x || a.y - b.y);
  if (pts.length < 3) return null;
  const cross = (o: Vec2, a: Vec2, b: Vec2) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  /** One half of the hull (Andrew's monotone chain). */
  const chain = (ordered: readonly Vec2[]): Vec2[] => {
    const out: Vec2[] = [];
    for (const p of ordered) {
      for (let a = out.at(-2), b = out.at(-1); a && b && cross(a, b, p) <= 0; a = out.at(-2), b = out.at(-1)) out.pop();
      out.push(p);
    }
    return out;
  };
  const lower = chain(pts);
  const upper = chain([...pts].reverse());
  const hull = lower.slice(0, -1).concat(upper.slice(0, -1));
  if (hull.length < 3) return null;
  let best: { area: number; long: number; short: number } | null = null;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i];
    const b = hull[(i + 1) % hull.length];
    if (!a || !b) continue;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len < 1e-9) continue;
    const ux = (b.x - a.x) / len;
    const uy = (b.y - a.y) / len;
    let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    for (const p of hull) {
      const u = p.x * ux + p.y * uy;
      const v = -p.x * uy + p.y * ux;
      minU = Math.min(minU, u); maxU = Math.max(maxU, u);
      minV = Math.min(minV, v); maxV = Math.max(maxV, v);
    }
    const w = maxU - minU;
    const h = maxV - minV;
    if (!best || w * h < best.area - 1e-6) best = { area: w * h, long: Math.max(w, h), short: Math.min(w, h) };
  }
  return best && best.short > 1 ? best.long / best.short : null;
}

const missing = (reason: string): SpaceTrait => ({ value: null, missing: reason });
const has = (value: number | string): SpaceTrait => ({ value });

/** Area and aspect, or why the space's floor can't be read. */
function floorTraits(elements: Elements, space: Space): { area: SpaceTrait; aspect: SpaceTrait } {
  const both = (reason: string) => ({ area: missing(reason), aspect: missing(reason) });
  const b = space.bounds;
  if (!closed(space)) return both("room boundary is open");
  if (b.kind === "none") return both("not drawn yet");
  if (b.kind === "rooms") {
    const gone = b.roomIds.filter((id) => elements[id]?.kind !== "room").length;
    if (b.roomIds.length === 0) return both("follows no rooms");
    if (gone > 0) return both(`${gone} of the ${b.roomIds.length} rooms it follows ${gone === 1 ? "is" : "are"} gone`);
  }
  const outlines = spaceOutlines(elements, space);
  for (const o of outlines) {
    const fault = outlineFault(o, 0);
    if (fault) return both(`its outline can't be read (${fault.replace(/_/g, " ")})`);
  }
  const area = b.kind === "rooms" ? spaceAreaM2(elements, space) : outlineAreaMm2(outlines[0] ?? []) / MM2_PER_M2;
  const aspect = aspectOf(outlines.flat());
  return {
    area: area !== null && Number.isFinite(area) && area > 0 ? has(area) : missing("it has no floor area"),
    aspect: aspect !== null ? has(aspect) : missing("its outline has no width"),
  };
}

function wallTypeLabel(elements: Elements, elementId: ElementId, typeId: ElementId | undefined, kind: string): string {
  const t = typeId ? elements[typeId] : undefined;
  if (t && "name" in t && typeof t.name === "string" && t.name.trim()) return t.name.trim();
  const el = elements[elementId];
  if (el?.kind === "wall" && el.wallType.trim()) return el.wallType.trim();
  return kind;
}

/** Exterior wall length, doors and wall types from the walls around a bounded space, or why they can't be read. */
function boundaryTraits(elements: Elements, space: Space, facts: readonly BoundaryFact[]): { exteriorWallLength: SpaceTrait; doors: SpaceTrait; wallTypes: string[] } {
  const b = space.bounds;
  if (b.kind !== "bounded" || b.open) {
    const reason = b.kind === "bounded" ? "room boundary is open" : "not bounded by walls (make it with Room from walls)";
    return { exteriorWallLength: missing(reason), doors: missing(reason), wallTypes: [] };
  }
  const gone = b.boundary.filter((ref) => !elements[ref.elementId]).length;
  if (gone > 0) {
    const reason = `${gone} of its ${b.boundary.length} edges name an element that is gone`;
    return { exteriorWallLength: missing(reason), doors: missing(reason), wallTypes: [] };
  }
  const unknown = facts.filter((f) => !f.virtual && f.otherSide.kind === "unknown").length;
  let exterior = 0;
  const doors = new Set<ElementId>();
  const types = new Set<string>();
  for (const f of facts) {
    if (f.virtual) continue;
    if (f.otherSide.kind === "outside") exterior += f.lengthMm / 1000;
    for (const o of f.openings) if (o.label === "Door") doors.add(o.elementId);
    types.add(wallTypeLabel(elements, f.elementId, f.typeId, f.elementKind));
  }
  return {
    exteriorWallLength: unknown > 0 ? missing(`what is beyond ${unknown} of its edges can't be read`) : has(exterior),
    doors: has(doors.size),
    wallTypes: [...types].sort(COLLATOR.compare),
  };
}

function useTrait(space: Space): SpaceTrait {
  const u = space.use;
  if (!u) return missing("no use set");
  return has(u.builtinUseId ?? u.useId);
}

/** Parts and open questions by the spaces they are in, read once for the model. */
function contentsBySpace(elements: Elements): { parts: Map<ElementId, Set<string>>; questions: Map<ElementId, SimilarSpaceQuestion[]> } {
  const parts = new Map<ElementId, Set<string>>();
  const questions = new Map<ElementId, SimilarSpaceQuestion[]>();
  const spacesAt = (levelId: ElementId | undefined, p: Vec2) => levelId ? spacesAtPoint(elements, levelId, p, closed) : [];
  for (const part of elementsOfKind(elements, "part")) {
    const at = partAnchor(part);
    if (!at) continue;
    const type = elements[part.typeId];
    const label = type?.kind === "part_type" ? `${type.definition.familyName}: ${type.definition.typeName}` : `${part.typeId} (type not in the model)`;
    for (const s of spacesAt(levelOf(elements, part)?.id, at)) {
      let set = parts.get(s.id);
      if (!set) parts.set(s.id, (set = new Set()));
      set.add(label);
    }
  }
  for (const q of questionsWithStatus(elements, "open")) {
    const into = new Set<ElementId>();
    for (const id of q.anchor.elementIds) {
      const el = elements[id];
      if (el?.kind === "space") into.add(el.id);
      else if (el?.kind === "part") {
        const at = partAnchor(el);
        if (at) for (const s of spacesAt(levelOf(elements, el)?.id, at)) into.add(s.id);
      }
    }
    const pin = q.anchor.point;
    if (pin) for (const s of spacesAt(pin.levelId, pin.position)) into.add(s.id);
    for (const id of into) {
      const list = questions.get(id) ?? [];
      list.push({ id: q.id, number: q.number, text: q.text });
      questions.set(id, list);
    }
  }
  return { parts, questions };
}

/** The assemblies as one line ("walls: A 60%, B 40%; floor: C; slab or roof above: missing (…)"), or missing when no part can be read. */
function assembliesTrait(a: SpaceAssemblies): SpaceTrait {
  if (SPACE_ASSEMBLY_PARTS.every((p) => a[p].assemblies === null)) return missing(SPACE_ASSEMBLY_PARTS.map((p) => `${SPACE_ASSEMBLY_PART_LABELS[p]}: ${a[p].missing}`).join("; "));
  return has(SPACE_ASSEMBLY_PARTS.map((p) => {
    const read = a[p];
    if (read.assemblies === null) return `${SPACE_ASSEMBLY_PART_LABELS[p]}: missing (${read.missing})`;
    const one = read.assemblies.length === 1;
    return `${SPACE_ASSEMBLY_PART_LABELS[p]}: ${read.assemblies.map((x) => one ? x.name : `${x.name} ${Math.round(x.share * 100)}%`).join(", ")}`;
  }).join("; "));
}

/** Both rooms' assemblies part by part. A part either can't give counts 0; with no part on both sides the property is missing. */
function compareAssemblies(q: SpaceAssemblies, m: SpaceAssemblies): { close: number | null; parts: SimilarAssemblyPart[]; missing?: { side: "query" | "match" | "both"; reason: string } } {
  let sum = 0;
  let compared = 0;
  const parts = SPACE_ASSEMBLY_PARTS.map((part): SimilarAssemblyPart => {
    const a = q[part], b = m[part];
    if (a.assemblies === null || b.assemblies === null) {
      const side = a.assemblies === null && b.assemblies === null ? "both" : a.assemblies === null ? "query" : "match";
      const reason = side === "both" ? `query: ${a.missing}; match: ${b.missing}` : (side === "query" ? a.missing : b.missing) ?? "";
      return { part, query: a.assemblies, match: b.assemblies, close: null, missing: { side, reason } };
    }
    const close = partCloseness(a.assemblies, b.assemblies);
    sum += close;
    compared++;
    return { part, query: a.assemblies, match: b.assemblies, close: round3(close) };
  });
  if (compared > 0) return { close: round3(sum / SPACE_ASSEMBLY_PARTS.length), parts };
  // The side that can give no part at all; both when each lacks a different part.
  const qNone = SPACE_ASSEMBLY_PARTS.every((p) => q[p].assemblies === null);
  const mNone = SPACE_ASSEMBLY_PARTS.every((p) => m[p].assemblies === null);
  const side = qNone === mNone ? "both" : qNone ? "query" : "match";
  const reason = parts.map((p) => `${SPACE_ASSEMBLY_PART_LABELS[p.part]}: ${p.missing?.side === "both" ? p.missing.reason : `${p.missing?.side}: ${p.missing?.reason}`}`).join("; ");
  return { close: null, parts, missing: { side, reason } };
}

/** One space's properties and contents, as the comparison reads them. */
function traitsOf(elements: Elements, space: Space, contents: ReturnType<typeof contentsBySpace>): SpaceTraits {
  const floor = floorTraits(elements, space);
  const b = space.bounds;
  const facts = b.kind === "bounded" && !b.open && b.boundary.every((ref) => elements[ref.elementId]) ? boundaryFactsIn(elements, space) : [];
  const edges = boundaryTraits(elements, space, facts);
  const assemblies = spaceAssemblies(elements, space, facts);
  return {
    spaceId: space.id,
    number: space.number,
    name: space.name,
    levelId: space.levelId ?? null,
    traits: {
      use: useTrait(space),
      area: floor.area,
      aspect: floor.aspect,
      ceilingHeight: ceilingTrait(elements, space),
      exteriorWallLength: edges.exteriorWallLength,
      doors: edges.doors,
      assemblies: assembliesTrait(assemblies),
    },
    assemblies,
    wallTypes: edges.wallTypes,
    partTypes: [...(contents.parts.get(space.id) ?? [])].sort(COLLATOR.compare),
    openQuestions: [...(contents.questions.get(space.id) ?? [])].sort((a, b) => COLLATOR.compare(a.number, b.number) || a.id.localeCompare(b.id)),
  };
}

/** How close two readings of one property are: 1 the same, 0 nothing alike. Numbers: the smaller over the larger (both 0: the same). */
function closeness(a: number | string, b: number | string): number {
  const x = Number(a);
  const y = Number(b);
  if (x === y) return 1;
  const hi = Math.max(Math.abs(x), Math.abs(y));
  return hi > 0 ? round3(Math.min(Math.abs(x), Math.abs(y)) / hi) : 1;
}

const rounded = (name: SimilarSpaceProperty, v: number | string | null): number | string | null =>
  typeof v !== "number" ? v : name === "doors" ? v : name === "ceilingHeight" ? Math.round(v) : round3(v);

/**
 * The spaces most like `queryId`, compared on the weighted properties. A
 * refusal in words for a missing space, bad weights or a bad limit.
 */
export function similarSpaces(elements: Elements, queryId: ElementId, options: SimilarSpacesOptions): SimilarSpaces | { readonly refused: string } {
  const query = elements[queryId];
  if (!query) return { refused: `There is no space ${queryId}.` };
  if (query.kind !== "space") return { refused: `${queryId} is a ${query.kind.replace(/_/g, " ")}, not a space.` };
  const problem = similarSpaceWeightsProblem(options.weights);
  if (problem) return { refused: problem };
  const limit = options.limit ?? SIMILAR_SPACES_DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > SIMILAR_SPACES_MAX_LIMIT) return { refused: `The limit is a whole number from 1 to ${SIMILAR_SPACES_MAX_LIMIT}; it is ${String(limit)}.` };

  const weights: Partial<Record<SimilarSpaceProperty, number>> = {};
  for (const name of SIMILAR_SPACE_PROPERTIES) {
    const w = options.weights[name];
    if (typeof w === "number" && w > 0) weights[name] = w;
  }
  const compared = SIMILAR_SPACE_PROPERTIES.filter((n) => weights[n] !== undefined);
  // Normalize only the arithmetic. Keep the caller's weights on every receipt.
  const scale = Math.max(...compared.map((name) => weights[name] ?? 0));
  const total = compared.reduce((s, n) => s + (weights[n] ?? 0) / scale, 0);

  const spaces = elementsOfKind(elements, "space");
  const contents = contentsBySpace(elements);
  const q = traitsOf(elements, query, contents);
  const above = new Set(ancestorsOf(elements, query).map((r) => r.id));
  const below = new Set<ElementId>();
  const walk = (id: ElementId) => {
    for (const c of childrenOf(elements, id)) {
      if (below.has(c.id) || c.id === query.id) continue;
      below.add(c.id);
      walk(c.id);
    }
  };
  walk(query.id);

  const excluded: SimilarSpaces["excluded"][number][] = [];
  const matches: SimilarSpaceMatch[] = [];
  for (const s of spaces) {
    if (s.id === query.id) continue;
    if (above.has(s.id) || below.has(s.id)) {
      excluded.push({ spaceId: s.id, number: s.number, name: s.name, reason: above.has(s.id) ? "the query sits inside it" : "it sits inside the query" });
      continue;
    }
    const m = traitsOf(elements, s, contents);
    let sum = 0;
    const missingNames: SimilarSpaceProperty[] = [];
    const properties = compared.map((name): SimilarSpaceComparison => {
      const a = q.traits[name];
      const b = m.traits[name];
      const weight = weights[name] ?? 0;
      const base = { name, unit: SIMILAR_SPACE_UNITS[name], weight, query: rounded(name, a.value), match: rounded(name, b.value) };
      if (name === "assemblies") {
        const c = compareAssemblies(q.assemblies, m.assemblies);
        if (c.close === null) missingNames.push(name);
        else sum += (weight / scale) * c.close;
        return { ...base, close: c.close, ...(c.missing ? { missing: c.missing } : {}), parts: c.parts };
      }
      if (a.value === null || b.value === null) {
        missingNames.push(name);
        const side = a.value === null && b.value === null ? "both" : a.value === null ? "query" : "match";
        const reason = side === "both" ? `query: ${a.missing}; match: ${b.missing}` : side === "query" ? (a.missing ?? "") : (b.missing ?? "");
        return { ...base, close: null, missing: { side, reason } };
      }
      // Compare exact source fields separately from the human-readable labels.
      const sameUse = query.use?.builtinUseId !== undefined || s.use?.builtinUseId !== undefined
        ? query.use?.builtinUseId === s.use?.builtinUseId
        : query.use?.libraryId === s.use?.libraryId && query.use?.useId === s.use?.useId;
      const close = name === "use" ? Number(sameUse) : closeness(a.value, b.value);
      sum += (weight / scale) * close;
      return { ...base, close };
    });
    const qWalls = new Set(q.wallTypes);
    const qParts = new Set(q.partTypes);
    matches.push({
      spaceId: s.id,
      number: s.number,
      name: s.name,
      levelId: m.levelId,
      weighted: round3(total > 0 ? sum / total : 0),
      properties,
      missing: missingNames,
      extra: {
        wallTypes: m.wallTypes.filter((t) => !qWalls.has(t)),
        partTypes: m.partTypes.filter((t) => !qParts.has(t)),
        openQuestions: m.openQuestions,
      },
    });
  }
  matches.sort((a, b) => b.weighted - a.weighted || COLLATOR.compare(a.number, b.number) || a.spaceId.localeCompare(b.spaceId));
  excluded.sort((a, b) => COLLATOR.compare(a.number, b.number) || a.spaceId.localeCompare(b.spaceId));
  return { query: q, weights, results: matches.slice(0, limit), compared: matches.length, excluded };
}
