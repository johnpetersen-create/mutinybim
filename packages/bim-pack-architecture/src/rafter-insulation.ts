import {
  MATERIAL_ID_KEY, activeClassRegistry, asElementId, classSolidsFace, clipPolygonToPieces, decomposePolygonConvex,
  distance, dot, elementsOfKind, hostVoidsOf, isParallel, levelOf, materialOf, measureElement, perp, rectangularBeamPrism,
  scale, signedPolygonArea, statedBeamDimensions, sub, tiltedZ, unit, type Beam, type BimElement, type ElementKindItem, type Level, type ParamValue, type StoredAddOnElement, type Vec2,
} from "@permitzip/bim-kernel";
import { aabbOfPoints, aabbOverlap, elementShape, loftConvex, penetration } from "@permitzip/bim-lint";
import { asRoof, roofBlocks, roofFacets, type RoofFacet, type RoofRecord } from "./kinds";

export const RAFTER_INSULATION_KIND = "architecture.rafter_insulation";
export const INSULATION_THICKNESS = "architecture.insulation_thickness_mm";
export const RAFTER_EPS = 0.005; // Plan coordinates are rounded to 0.001 mm by create_element.
const EPS = RAFTER_EPS;
type Elements = Readonly<Record<string, BimElement>>;
interface RafterInsulationFields {
  readonly levelId: string;
  readonly outline: readonly Vec2[];
  readonly baseOffsetMm: number;
  readonly rise: Vec2;
  readonly values: Readonly<Record<string, ParamValue>>;
}

export interface ResolvedRafter {
  readonly beam: Beam;
  readonly axis: Vec2;
  readonly halfWidth: number;
  readonly block: NonNullable<ReturnType<typeof rectangularBeamPrism>>;
}

export interface ResolvedRoofFace {
  readonly host: BimElement;
  readonly roof: RoofRecord;
  readonly level: Level;
  readonly facets: readonly RoofFacet[];
  readonly facetIndex: number | null;
  readonly acrossZones: boolean;
  readonly face: RoofFacet;
}

export interface RoofOpeningOverlap {
  readonly crossesHole: boolean;
  readonly voidIds: readonly string[];
  readonly unmeasuredVoidIds: readonly string[];
}

declare module "@permitzip/bim-kernel/types" {
  interface AddOnElementTypes {
    "architecture.rafter_insulation": StoredAddOnElement<RafterInsulationFields & { readonly kind: typeof RAFTER_INSULATION_KIND }>;
  }
}

function read(el: BimElement): RafterInsulationFields | null {
  if (el.kind !== RAFTER_INSULATION_KIND) return null;
  const { levelId, outline, baseOffsetMm, rise, values } = el;
  return Array.isArray(outline as unknown) && outline.length === 4 && rise && values && Number.isFinite(baseOffsetMm) ? { levelId, outline, baseOffsetMm, rise, values } : null;
}

export function resolveRafter(elements: Elements, id: unknown): ResolvedRafter | null {
  const beam = typeof id === "string" && elements[id];
  if (!beam || beam.kind !== "beam" || beam.placement?.kind !== "line") return null;
  const p = beam.placement, level = elements[p.levelId];
  if (level?.kind !== "level" || p.rollDeg || p.lateral !== "center") return null;
  if (beam.typeId !== undefined) {
    const type = elements[beam.typeId];
    if (type?.kind !== "element_type" || (type.forKinds && (!Array.isArray(type.forKinds as unknown) || !type.forKinds.includes("beam")))) return null;
  }
  const ctx = { elements, floorMm: level.elevationMm };
  // Read the provider directly so an explicitly withheld body ([]) cannot
  // turn into a drawing rectangle. Older providers can draw placeholder
  // profiles even when their section measure cannot establish a volume.
  const parts = classSolidsFace(beam, elements, activeClassRegistry())?.(beam, ctx);
  if (parts) {
    if (parts.length !== 1 || parts[0]?.shape.form !== "prisms") return null;
    const measured = measureElement(elements, beam);
    if (measured?.rule.measures.some(m => m.key === "qto.volume") && !((measured.values["qto.volume"] ?? 0) > 0)) return null;
  } else if (!statedBeamDimensions(elements, beam)) return null;
  const plain = rectangularBeamPrism(beam, ctx);
  if (!plain) return null;
  // A class may supply a built-up section. Only accept straight, centred
  // strips with the same slope, spanning the whole beam like the plain body.
  const shape = parts?.[0]?.shape;
  const strips = shape?.form === "prisms" ? shape.blocks : [plain];
  const axis = unit(sub(beam.end, beam.start));
  let halfWidth = 0, z0 = Infinity, z1 = -Infinity;
  for (const strip of strips) {
    const [a, b, c, d] = strip.outline;
    if (!a || !b || !c || !d || strip.outline.length !== 4) return null;
    const offset = sub(a, beam.start);
    if (Math.abs(dot(axis, offset)) > EPS || distance(sub(b, beam.end), offset) > EPS ||
        distance(sub(beam.end, c), offset) > EPS || distance(sub(beam.start, d), offset) > EPS) return null;
    for (const tilt of [strip.tilt0, strip.tilt1]) {
      if (distance(tilt?.rise ?? { x: 0, y: 0 }, plain.tilt0?.rise ?? { x: 0, y: 0 }) > 1e-9) return null;
    }
    halfWidth = Math.max(halfWidth, distance(a, beam.start));
    z0 = Math.min(z0, tiltedZ(strip.z0, strip.tilt0, beam.start));
    z1 = Math.max(z1, tiltedZ(strip.z1, strip.tilt1, beam.start));
  }
  return halfWidth > EPS && z1 > z0 ? { beam, axis, halfWidth, block: { ...plain, z0, z1 } } : null;
}

export function resolveRoofFace(elements: Elements, roofId: unknown, facetIndex: unknown, expectedLevelId?: string): ResolvedRoofFace | string {
  const host = typeof roofId === "string" ? elements[roofId] : undefined;
  const roof = host ? asRoof(host) : null;
  const level = roof ? elements[roof.levelId] : undefined;
  if (!host || !roof || level?.kind !== "level" || (expectedLevelId !== undefined && roof.levelId !== expectedLevelId)) {
    return "Choose a roof and its level.";
  }
  const facets = roofFacets(roof);
  const index = facetIndex ?? (facets.length === 1 ? 0 : undefined);
  // A level bay can cross drainage zones below their common minimum elevation.
  // Each zone rises from the roof datum. This lower bound proves clearance only.
  // The checks below still require level rafter undersides and the entire body below that bound.
  const acrossZones = index === undefined && Boolean(roof.zones) && facets.length > 1;
  const face = acrossZones
    ? { outline: roof.outline, low: { x: 0, y: 0 }, rise: { x: 0, y: 0 } }
    : typeof index === "number" && Number.isInteger(index) ? facets[index] : undefined;
  if (!face) return "Specify one valid roof facetIndex, starting at zero.";
  return { host, roof, level, facets, facetIndex: acrossZones ? null : (index as number), acrossZones, face };
}

export function roofUndersideAt(levelElevationMm: number, roof: RoofRecord, face: RoofFacet, acrossZones: boolean, pt: Vec2): number {
  return tiltedZ(levelElevationMm + roof.baseOffsetMm + (acrossZones ? 0 : face.aboveMm ?? 0), { at: face.low, rise: face.rise }, pt);
}

export function coveredByPolygon(outline: readonly Vec2[], face: readonly Vec2[]): boolean {
  const pieces = clipPolygonToPieces(outline, decomposePolygonConvex(face));
  const area = pieces.reduce((sum, piece) => sum + Math.abs(signedPolygonArea(piece)), 0);
  return Math.abs(area - Math.abs(signedPolygonArea(outline))) < 0.01;
}

export function roofOpeningOverlap(elements: Elements, roof: RoofRecord, outline: readonly Vec2[]): RoofOpeningOverlap {
  const outlineArea = Math.abs(signedPolygonArea(outline));
  const holes = roof.holes;
  const crossesHole = Boolean(holes?.length) &&
    outlineArea - roofBlocks(outline, holes ?? []).reduce((sum, b) => sum + Math.abs(signedPolygonArea(b)), 0) > 0.01;
  const voidIds: string[] = [];
  const unmeasuredVoidIds: string[] = [];
  for (const v of hostVoidsOf(elements, roof.id)) {
    if (!Array.isArray(v.profile as unknown) || v.profile.length < 3 || Math.abs(signedPolygonArea(v.profile)) <= 0.01) {
      unmeasuredVoidIds.push(v.elementId);
      continue;
    }
    const remaining = roofBlocks(outline, [v.profile]).reduce((sum, b) => sum + Math.abs(signedPolygonArea(b)), 0);
    if (outlineArea - remaining > 0.01) voidIds.push(v.elementId);
  }
  return { crossesHole, voidIds, unmeasuredVoidIds };
}

// The two end cuts are plumb, like the beams. Parallel planes separated by d
// along their unit normal are d / normal.z apart at a fixed plan point.
function blockOf(f: Omit<RafterInsulationFields, "values">, floorMm: number, thickness: number) {
  const [at] = f.outline;
  if (!at) throw new Error("This rafter insulation's outline is missing its first corner.");
  const tilt = { at, rise: f.rise };
  const z0 = floorMm + f.baseOffsetMm;
  const z1 = z0 + thickness * Math.hypot(1, f.rise.x, f.rise.y);
  return { outline: f.outline, z0, z1, tilt0: tilt, tilt1: tilt };
}

function fit(elements: Elements, levelId: string, outline: readonly Vec2[], values: Readonly<Record<string, unknown>>): Omit<RafterInsulationFields, "values"> | string {
  const resolved = resolveRoofFace(elements, values["architecture.roof_id"], values["architecture.facet_index"], levelId);
  if (typeof resolved === "string") return resolved;
  const { roof, level, acrossZones, face } = resolved;
  const material = values[MATERIAL_ID_KEY], thickness = values[INSULATION_THICKNESS];
  if (typeof material !== "string" || !materialOf(material)) return "Choose a registered material for the insulation.";
  if (typeof thickness !== "number" || !Number.isFinite(thickness) || thickness <= 0) return "Insulation thickness must be positive.";

  const a = resolveRafter(elements, values["architecture.rafter_a"]), b = resolveRafter(elements, values["architecture.rafter_b"]);
  if (!a || !b || a.beam.id === b.beam.id || !isParallel(a.axis, b.axis)) return "Choose two distinct parallel rafters with known dimensions and straight, centred beam sections.";
  const delta = sub(b.beam.start, a.beam.start);
  const across = scale(perp(a.axis), Math.sign(dot(delta, perp(a.axis))));
  const width = dot(delta, across) - a.halfWidth - b.halfWidth;
  if (width <= EPS) return "The rafters overlap or leave no clear bay.";

  // Accept either winding, but require both endpoints of each edge on the inside faces.
  const [p, q, r, s] = outline;
  if (!p || !q || !r || !s || outline.length !== 4 || Math.abs(dot(sub(p, s), a.axis)) <= EPS)
    return "Give distinct start and end edges across the rafters.";
  for (const [u, v] of [[p, q], [s, r]] as const) {
    if (Math.abs(dot(sub(u, v), a.axis)) > EPS) return "Each edge must be perpendicular to the rafters in plan.";
    for (const raf of [a, b]) {
      const along = dot(sub(u, raf.beam.start), raf.axis);
      if (along < -EPS || along > distance(raf.beam.start, raf.beam.end) + EPS) return "Both edges must lie within the rafter lengths.";
      const towardBay = raf === a ? across : scale(across, -1);
      const clearance = (pt: Vec2) => dot(sub(pt, raf.beam.start), towardBay) - raf.halfWidth;
      if (Math.abs(Math.min(clearance(u), clearance(v))) > EPS) return "Extend each edge exactly between the inner rafter faces without overlapping either rafter.";
    }
  }
  if (dot(sub(q, p), sub(r, s)) <= 0) return "The start and end edges cross. Match their endpoint order.";
  const openings = roofOpeningOverlap(elements, roof, outline);
  if (!coveredByPolygon(outline, face.outline) || !coveredByPolygon(outline, roof.outline) ||
      openings.crossesHole || openings.voidIds.length > 0 || openings.unmeasuredVoidIds.length > 0)
    return "Keep both edges inside one roof facet without openings.";

  const baseOffsetMm = tiltedZ(a.block.z0, a.block.tilt0, p) - level.elevationMm;
  const field = { levelId, outline, rise: face.rise, baseOffsetMm };
  const block = blockOf(field, level.elevationMm, thickness);
  const bottom = outline.map(pt => ({ ...pt, z: tiltedZ(block.z0, block.tilt0, pt) }));
  const top = outline.map(pt => ({ ...pt, z: tiltedZ(block.z1, block.tilt1, pt) }));
  for (const { block: beam } of [a, b]) {
    if (bottom.some(pt => Math.abs(pt.z - tiltedZ(beam.z0, beam.tilt0, pt)) > EPS))
      return acrossZones ? "For sloping rafters choose one slope zone by its facetIndex." : "Both rafter undersides must share one plane parallel to the roof facet.";
    if (block.z1 - block.z0 > beam.z1 - beam.z0 + EPS) return "Reduce the insulation thickness to fit the rafter depth.";
  }
  if (top.some(pt => pt.z > roofUndersideAt(level.elevationMm, roof, face, acrossZones, pt) + EPS))
    return acrossZones ? "Keep a level bay below the lowest roof elevation or choose one slope zone by its facetIndex." : "The insulation reaches into the roof. Check the thickness and rafter elevations.";

  // Check other framing at commit time too, including a beam added since preview.
  const solid = loftConvex(bottom, top);
  // A beam on another storey may cross the bay. Cull only by world bounds.
  const bounds = aabbOfPoints(solid.points);
  for (const beam of elementsOfKind(elements, "beam")) {
    const shape = elementShape(elements, beam, () => levelOf(elements, beam)?.elevationMm ?? null);
    if (!shape || !aabbOverlap(bounds, shape.box)) continue;
    if (shape.pieces().some(piece => penetration(solid, piece) > EPS)) return `Insulation would overlap beam ${beam.id}. Check the rafters and edges.`;
  }
  return field;
}

export const RAFTER_INSULATION_ROW: ElementKindItem = {
  kind: RAFTER_INSULATION_KIND, label: "Rafter insulation", nature: "physical", play: { fields: ["levelId", "outline", "baseOffsetMm", "rise"] }, newForOlderPeers: true,
  shape: {
    fields: [{ name: "levelId", form: "id" }, { name: "outline", form: "points" }, { name: "baseOffsetMm", form: "number" }, { name: "rise", form: "point" }],
    points: el => read(el)?.outline ?? [],
  },
  create: {
    placements: ["area"],
    make(input, elements) {
      if (input.placement.kind !== "area" || input.placement.holes.length) return { refused: "Supply two edges without holes." };
      const field = fit(elements, input.levelId, input.placement.outline, input.values ?? {});
      if (typeof field === "string") return { refused: field };
      const level = elements[input.levelId];
      return { ...field, values: input.values ?? {}, id: asElementId(input.id), kind: RAFTER_INSULATION_KIND, version: 0, authoredRev: {},
        partition: { level: level?.kind === "level" ? level.name : input.levelId, zone: "*", discipline: "architecture" } };
    },
  },
  validateValues(el, incoming, elements) {
    const f = read(el);
    if (!f) return "Missing insulation geometry.";
    const next = fit(elements, f.levelId, f.outline, { ...f.values, ...incoming });
    if (typeof next === "string") return next;
    if (Math.abs(next.baseOffsetMm - f.baseOffsetMm) > EPS || distance(next.rise, f.rise) > 1e-9)
      return "The framing moved. Recreate the field against the current rafters.";
    return null;
  },
  solid(el, ctx) {
    const f = read(el);
    if (!f) return null;
    const level = ctx.elements[f.levelId], thickness = f.values[INSULATION_THICKNESS];
    if (level?.kind !== "level" || typeof thickness !== "number" || !(thickness > 0)) return null;
    return { form: "prisms", blocks: [blockOf(f, level.elevationMm, thickness)], category: "structure", role: "architecture" };
  },
};
