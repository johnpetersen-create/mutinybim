import type { ConvexPieceOptions, ConvexPieces, Vec3Tuple, Mat4Tuple, SolidProgram, SolidStep, TriangleMesh } from "@permitzip/bim-geometry";
import { canonicalJson } from "../canonical";
import { modelShapeParams, paramValue, resolveDim, type PartTypeDefinition } from "../parts";
import type { ParamValue } from "../types";
import { effectiveImportedBody, partGeometryChanged } from "./bodies";
import { convexCells, type CutBlock } from "./convex-cells";
import { meshFileBodyOf } from "./mesh-file";
import { bodiesMeshKey, modelMeshKey, partMeshProvider as provider, registerPartMeshProvider, type PartMeshProvider } from "./mesh-provider";
import { areaRingsProblem } from "../placement/area-holes";
import { areaConvexPieces, isConvexRing, signedPolygonArea } from "../placement/area-pieces";
import { DEFAULT_CIRCULAR_SEGMENTS, featureMaterials, inFrame, resolvePartModel, type ResolvedBody, type ResolvedPartModel } from "./resolve";
import { apply, boxCorners } from "./resolve-2";
import { boundsOf } from "./resolve-common";
import { posePreparedPartModel3, preparePartModel3 } from "./resolve-3";
import type { DetailLevel } from "./schema";
import { GROUND_BODY, isPartModel3, isSolidProgramModel, type AnyPartModel, type PartModel3 } from "./schema-3";
import { posedSkinPositions, type ResolvedSkin, type SkinMesh, type SkinSurface } from "./skin";
import type { Steps } from "../steps";

/**
 * Meshes for modeled parts. The kernel never loads the geometry engine; the
 * host (browser, worker, MCP server) registers a provider once:
 *
 *   setPartMeshProvider(new MeshCache(await loadManifoldEngine()))
 *
 * Drawing a modeled part without one throws PartGeometryUnavailableError, so
 * a missing engine shows up as an error, never as a part silently drawn as a
 * box.
 *
 * A part that moves (part model schema 3) is built body by body: each body's
 * solid is made once as drawn, under a key its joint values don't enter, and
 * then only moved to where its joints put it. Changing a joint's value costs
 * a matrix per body, not a new solid.
 */

export type { PartMeshProvider } from "./mesh-provider";

export class PartGeometryUnavailableError extends Error {
  constructor() {
    super("Modeled parts need the geometry engine, and it isn't loaded yet; call initPartGeometry() first");
    this.name = "PartGeometryUnavailableError";
  }
}

export class PartModelError extends Error {
  constructor(
    message: string,
    readonly field: string,
  ) {
    super(message);
    this.name = "PartModelError";
  }
}

export function setPartMeshProvider(next: PartMeshProvider | null): void {
  registerPartMeshProvider(next);
  posedMeshes.clear();
  posedPieces.clear();
  posedSurfaces.clear();
  clashPieces.clear();
  // After the caches are cleared, so a listener reads the new shapes.
  partGeometryChanged();
}

export function partGeometryReady(): boolean {
  return provider !== null;
}

/**
 * Whether a modeled part can be drawn here now: the geometry engine is loaded, or its whole shape is one mesh file
 * (`mesh-file.ts`), whose triangles are drawn as they are, without the engine. A mesh file not loaded still says so
 * when drawn (`PartModelError`); it is never drawn as its box.
 */
export function partModelReady(def: PartTypeDefinition): boolean {
  return def.model !== undefined && (provider !== null || meshFileBodyOf(def) !== null);
}

/**
 * A part whose whole shape is one mesh file: its triangles, exactly as the file has them (no solid engine, so none
 * is re-meshed and an export writes the same triangles back). Undefined: it isn't such a part.
 */
function meshFileMesh(def: PartTypeDefinition, detail: DetailLevel): TriangleMesh | undefined {
  const ref = meshFileBodyOf(def);
  if (!ref) return undefined;
  const mesh = effectiveImportedBody(ref, detail);
  if (!mesh) throw new PartModelError(`${def.typeName}: its mesh file (${ref.contentHash.slice(0, 19)}…) isn't loaded here, so it can't be drawn yet`, "mesh");
  return mesh;
}

/** Everything a modeled part's mesh depends on, as one string. Parts of the same size share it. */
export function partMeshKey(def: PartTypeDefinition, values: Readonly<Record<string, ParamValue>>, detail: DetailLevel): string {
  const model = def.model;
  if (!model) throw new PartModelError(`${def.typeName} has no model`, "model");
  const resolved: Record<string, ParamValue | null> = {};
  for (const p of [...def.typeParams, ...def.instanceParams]) {
    if (p.kind === "text" || p.kind === "choice" || p.kind === "material") continue;
    resolved[p.name] = paramValue(def, values, p.name) ?? null;
  }
  return `${detail}|${modelMeshKey(model, detail)}|${canonicalJson(resolved)}`;
}

/** The modeled part's triangles in its local frame (millimetres). */
export function partMesh(def: PartTypeDefinition, values: Readonly<Record<string, ParamValue>> = {}, detail: DetailLevel = "fine"): TriangleMesh {
  const model = def.model;
  if (!model) throw new PartModelError(`${def.typeName} has no model`, "model");
  const file = meshFileMesh(def, detail);
  if (file) return file;
  if (!provider) throw new PartGeometryUnavailableError();
  const key = partMeshKey(def, values, detail);
  if (!inPieces(model)) return provider.get(key, () => programOf(def, model, values, detail));
  const hit = recent(posedMeshes, key);
  if (hit) return hit;
  return remember(posedMeshes, key, joinedMesh(partBodyMeshes(def, values, detail).map((b) => b.mesh)));
}

/** The finishes a modeled part's features name (undefined: the part's own). Two or more, and `partMaterialMeshes` splits it. */
export function modelFinishes(def: PartTypeDefinition): ReadonlyArray<string | undefined> {
  if (!def.model) return [];
  const finishes = [...featureMaterials(def.model).finishes];
  return meshFileBodyOf(def) ? finishes.slice(0, 1) : finishes;
}

/** Where a modeled part is, in its local frame (millimetres), as far as its features say without a solid built. */
export interface PartRoughSize {
  /** Nothing the part draws stands outside this: its solid features' own boxes, with the voids not cut. */
  readonly outer: TriangleMesh["bounds"];
  /** Its top is at least `topOver` and its bottom at most `bottomUnder`: some of every feature that nothing cuts is there. Null when every body is cut. */
  readonly sure: { readonly topOver: number; readonly bottomUnder: number } | null;
}

const roughSizes = new Map<string, PartRoughSize | null>();

/**
 * How big a modeled part is, roughly, for a question that may not need its solid: building one costs far more. Null
 * when only the solid can say: no geometry engine, a mesh file, or a model `partMesh` would refuse.
 */
export function partRoughSize(def: PartTypeDefinition, values: Readonly<Record<string, ParamValue>> = {}, detail: DetailLevel = "fine"): PartRoughSize | null {
  const { model } = def;
  if (!model || !provider || meshFileBodyOf(def)) return null;
  const key = partMeshKey(def, values, detail);
  const hit = recent(roughSizes, key);
  return hit !== undefined ? hit : remember(roughSizes, key, roughSizeOf(resolvePartModel(model, (d) => resolveDim(def, values, d), { detail })), ROUGH_SIZES_KEPT);
}

function roughSizeOf({ program, bodies, featureBounds, issues, unloaded }: ResolvedPartModel): PartRoughSize | null {
  if (issues.length > 0 || unloaded?.length || featureBounds.length === 0) return null;
  let topOver = -Infinity;
  let bottomUnder = Infinity;
  for (const body of bodies ?? [{ program, transform: IDENTITY_MOVE, drawnBounds: featureBounds }]) {
    const { steps } = body.program;
    if (steps.some((s) => s.operation !== "join")) continue;
    // A feature this detail level leaves out has a box and no step.
    const drawn = new Set(steps.map((s) => s.id));
    for (const b of body.drawnBounds) {
      if (!drawn.has(b.id)) continue;
      const { min, max } = boundsOf(boxCorners(b).map((q) => apply(body.transform, q)));
      topOver = Math.max(topOver, min[2]);
      bottomUnder = Math.min(bottomUnder, max[2]);
    }
  }
  return { outer: boundsOf(featureBounds.flatMap((b) => [b.min, b.max])), sure: topOver === -Infinity ? null : { topOver, bottomUnder } };
}

/** One material bucket of a modeled part's triangles in its local frame (millimetres). */
export interface PartMaterialMesh {
  readonly material?: string;
  readonly mesh: TriangleMesh;
  /**
   * The bodies `mesh` joins, in order, each as drawn (every joint at 0) with
   * its triangles in the same order. What is laid on a body, such as a
   * picture, is laid here, so it stays put on the body however its joints move.
   */
  readonly drawn: readonly DrawnSurface[];
}

/** Triangles where they were drawn, for something to be laid on them. */
export interface DrawnSurface extends Pick<TriangleMesh, "positions" | "indices"> {
  /** How it unrolls, for one that knows: a u and a v for each point, at real size (1500 mm to one) and over the whole piece (0 to 1). */
  readonly unrolled?: Readonly<Record<"real" | "whole", Float32Array>>;
}

/**
 * The modeled part's triangles split by feature material so multi-material
 * modeled parts (e.g. wood frame + stone top + metal hardware) keep distinct
 * PBR materials per feature in 3D viewers and glTF exports.
 *
 * A single finish uses the cached whole mesh. For moving bodies the engine
 * draws each body separately before the current pose is applied.
 */
export function partMaterialMeshes(def: PartTypeDefinition, values: Readonly<Record<string, ParamValue>> = {}, detail: DetailLevel = "fine"): PartMaterialMesh[] {
  const model = def.model;
  if (!model) throw new PartModelError(`${def.typeName} has no model`, "model");
  const { finishes } = featureMaterials(model);
  const file = meshFileMesh(def, detail);
  if (file) {
    const own = finishes.values().next().value;
    return [{ ...(own ? { material: own } : {}), mesh: file, drawn: [file] }];
  }
  if (!provider) throw new PartGeometryUnavailableError();

  // An unpainted solid uses the type finish. It must not inherit a named
  // finish from a different feature (especially an emissive lens).
  if (finishes.size <= 1) {
    const singleMat = finishes.values().next().value;
    const mesh = partMesh(def, values, detail);
    const drawn = !inPieces(model) ? [mesh] : [
      ...finishMeshes(def, model, provider, values, detail).map((body) => body.mesh),
      ...posedSkins(def, model, values, detail).flatMap((skin) => skin.parts.map((_, i) => skin.drawn(i))),
    ];
    return [{ ...(singleMat ? { material: singleMat } : {}), mesh, drawn }];
  }

  const byFinish = new Map<string | undefined, { posed: TriangleMesh[]; drawn: DrawnSurface[] }>();
  const pieces = [
    ...finishMeshes(def, model, provider, values, detail).map(({ material, mesh, transform }) => ({ material, posed: movedMesh(mesh, transform), mesh })),
    ...posedSkins(def, model, values, detail).flatMap(({ positions, parts, drawn }) => parts.map(({ material, indices }, i) => ({ material, posed: usedMesh(positions, indices), mesh: drawn(i) }))),
  ];
  for (const { material, posed, mesh } of pieces) {
    const group = byFinish.get(material);
    if (group) {
      group.posed.push(posed);
      group.drawn.push(mesh);
    } else byFinish.set(material, { posed: [posed], drawn: [mesh] });
  }
  return Array.from(byFinish, ([material, { posed, drawn }]) => ({ ...(material ? { material } : {}), mesh: joinedMesh(posed), drawn }));
}

/** One body of a part in one finish, as triangles where it was drawn (every joint at 0), in the part's local frame (millimetres). */
export interface PartDrawnMesh extends PartMaterialMesh {
  readonly bodyId: string;
}

/**
 * A part that moves, one mesh per body and finish, each where it was drawn.
 * A host that animates it makes these once, then sets each body's place from
 * `partBodyPoses`: a frame costs one rigid move per body and no triangles.
 * A part with no bodies, joints or skins, or drawn by a mesh file, has none:
 * one with a skin that doesn't move has its solids here, in its fixed piece.
 */
export function partDrawnMeshes(def: PartTypeDefinition, values: Readonly<Record<string, ParamValue>> = {}, detail: DetailLevel = "fine"): PartDrawnMesh[] {
  const model = def.model;
  if (!model) throw new PartModelError(`${def.typeName} has no model`, "model");
  if (!inPieces(model) || meshFileMesh(def, detail)) return [];
  if (!provider) throw new PartGeometryUnavailableError();
  return finishMeshes(def, model, provider, values, detail).map(({ bodyId, material, mesh }) => ({ bodyId, ...(material ? { material } : {}), mesh, drawn: [mesh] }));
}

/** Every body's triangles by finish, as drawn, and where the body now is. */
function finishMeshes(def: PartTypeDefinition, model: AnyPartModel, from: PartMeshProvider, values: Readonly<Record<string, ParamValue>>, detail: DetailLevel) {
  const { forId } = featureMaterials(model);
  const moving = isPartModel3(model);
  const baseKey = moving ? bodiesKey(def, model, values, detail) : partMeshKey(def, values, detail);
  const bodies = moving ? posedBodies(def, model, values, detail)
    : [{ id: GROUND_BODY, program: programOf(def, model, values, detail), transform: IDENTITY_MOVE }];
  const out: Array<{ readonly bodyId: string; readonly material: string | undefined; readonly mesh: TriangleMesh; readonly transform: Mat4Tuple }> = [];
  for (const { id, program, transform } of bodies) {
    // Booleans affect earlier solids in this body alone. A cut on one leaf
    // must never cut a neighbouring leaf that happens to use the same finish.
    const buckets = new Map<string | undefined, SolidStep[]>();
    for (const step of program.steps) {
      if (step.operation === "join") {
        const material = forId(step.id);
        const bucket = buckets.get(material);
        if (bucket) bucket.push(step);
        else buckets.set(material, [step]);
      } else {
        for (const bucket of buckets.values()) bucket.push(step);
      }
    }
    const bodyKey = moving ? `${baseKey}|body:${id}` : baseKey;
    for (const [material, steps] of buckets) {
      // Share the provider's whole-body entry whenever this body has one finish.
      const mesh = buckets.size === 1 ? from.get(bodyKey, () => program)
        : from.get(`${bodyKey}|mat:${material ?? ""}`, () => ({ steps, circularSegments: program.circularSegments }));
      if (mesh.triangleCount) out.push({ bodyId: id, material, mesh, transform });
    }
  }
  return out;
}

/** A part drawn as more than one solid: one that moves, or one with a skin. */
function inPieces(model: AnyPartModel): boolean {
  return isPartModel3(model) || (isSolidProgramModel(model) && model.features.some((f) => f.kind === "skin"));
}

interface PosedSkin {
  readonly id: string;
  readonly name: string;
  readonly positions: Float32Array;
  readonly parts: SkinMesh["parts"];
  /** One of its parts where it was drawn, triangle for triangle. */
  drawn(part: number): DrawnSurface;
}

/** One part of a skin where it was drawn. Its points are worked out when something is laid on it: most skins have nothing laid on them. */
class UnrolledSkin implements DrawnSurface {
  constructor(private readonly mesh: SkinMesh, private readonly part: number) {}
  get positions(): Float32Array {
    return this.mesh.drawn().positions;
  }
  get indices(): Uint32Array {
    return this.mesh.drawn().parts[this.part]?.indices ?? new Uint32Array();
  }
  get unrolled(): NonNullable<DrawnSurface["unrolled"]> {
    const { uvs, pictureUvs } = this.mesh.drawn();
    return { real: uvs, whole: pictureUvs };
  }
}

/** The part's skins where its joints now put them, for readers that keep still: one pass over their vertices, kept like every posed result. */
function posedSkins(def: PartTypeDefinition, model: AnyPartModel, values: Readonly<Record<string, ParamValue>>, detail: DetailLevel): readonly PosedSkin[] {
  if (!isSolidProgramModel(model) || !model.features.some((f) => f.kind === "skin")) return [];
  const key = partMeshKey(def, values, detail);
  const hit = recent(posedSurfaces, key);
  if (hit) return hit;
  const { skins = [], bodies = [] } = resolvedOrThrow(def, model, values, detail);
  const places = new Map(bodies.map((b) => [b.id, b.transform]));
  return remember(posedSurfaces, key, skins.filter((s) => s.shows).map((skin) => {
    const mesh = skin.mesh(detail);
    return { id: skin.id, name: skin.name, parts: mesh.parts, positions: posedSkinPositions(mesh, skin.bodies.map((b) => places.get(b) ?? IDENTITY_MOVE)), drawn: (part) => new UnrolledSkin(mesh, part) };
  }), SKINS_KEPT);
}

/** One skin of a part type as a renderer that moves its vertices takes it: as drawn, with the bodies each follows. */
export interface PartDrawnSkin {
  readonly id: string;
  /** What `surface.bodyIndex` counts in. */
  readonly bodies: readonly string[];
  readonly boxes: ResolvedSkin["boxes"];
  readonly surface: SkinSurface;
}

/**
 * A part type's skins as drawn (every joint at 0), at one detail level. A
 * host that animates them makes these once and moves them by the places
 * `partPoser` gives their bodies, vertex by vertex where it draws.
 */
export function partDrawnSkins(def: PartTypeDefinition, values: Readonly<Record<string, ParamValue>> = {}, detail: DetailLevel = "fine"): PartDrawnSkin[] {
  const model = def.model;
  if (!model || !isSolidProgramModel(model) || !model.features.some((f) => f.kind === "skin") || meshFileMesh(def, detail)) return [];
  return (resolvedOrThrow(def, model, values, detail).skins ?? []).filter((s) => s.shows).map((s) => ({ id: s.id, bodies: s.bodies, boxes: s.boxes, surface: s.mesh(detail).drawn() }));
}

/**
 * Makes what `partDrawnSkins` gives in small steps, so a host can spread a new
 * type's surfaces over many frames. After the last step that call finds them
 * made. A type whose surfaces are made already takes a step or two.
 */
export function* partSkinSteps(def: PartTypeDefinition, values: Readonly<Record<string, ParamValue>> = {}, details: readonly DetailLevel[] = ["fine"]): Steps<void> {
  const model = def.model;
  if (!model || !isSolidProgramModel(model) || !model.features.some((f) => f.kind === "skin")) return;
  for (const detail of details) {
    if (meshFileMesh(def, detail)) continue;
    const later: Steps<void>[] = [];
    resolvePartModel(model, (d) => resolveDim(def, values, d), { detail, later });
    for (const steps of later) yield* steps;
    yield;
    const { skins = [] } = resolvedOrThrow(def, model, values, detail);
    for (const skin of skins) if (skin.shows) yield* skin.steps(detail);
    yield;
  }
}

function joinedIndices(parts: SkinMesh["parts"]): Uint32Array {
  const [only] = parts;
  if (parts.length === 1 && only) return only.indices;
  const out = new Uint32Array(parts.reduce((n, p) => n + p.indices.length, 0));
  let at = 0;
  for (const { indices } of parts) {
    out.set(indices, at);
    at += indices.length;
  }
  return out;
}

/** One drawn feature of a part by itself, where the part's joints now put it (the part's local frame, millimetres). */
export interface PartFeatureMesh extends PartDrawnMesh {
  readonly feature: string;
}

/**
 * A modeled part feature by feature, with the cuts made in it. Solids that
 * touch are one solid everywhere else; here each can be told from the next
 * and moved by itself. It builds a solid for every feature, so ask for one
 * part when it is needed and never for a whole model. A part drawn by a mesh
 * file has none.
 */
export function partFeatureMeshes(def: PartTypeDefinition, values: Readonly<Record<string, ParamValue>> = {}, detail: DetailLevel = "fine"): PartFeatureMesh[] {
  const model = def.model;
  if (!model) throw new PartModelError(`${def.typeName} has no model`, "model");
  if (meshFileMesh(def, detail)) return [];
  if (!provider) throw new PartGeometryUnavailableError();
  const { forId } = featureMaterials(model);
  const key = isPartModel3(model) ? bodiesKey(def, model, values, detail) : partMeshKey(def, values, detail);
  const bodies = isPartModel3(model) ? posedBodies(def, model, values, detail) : [{ id: GROUND_BODY, program: programOf(def, model, values, detail), transform: IDENTITY_MOVE }];
  const out: PartFeatureMesh[] = [];
  for (const { id, program, transform } of bodies) {
    program.steps.forEach((step, i) => {
      if (step.operation !== "join") return;
      const mesh = provider?.get(`${key}|body:${id}|step:${i}`, () => ({ steps: [step, ...program.steps.slice(i + 1).filter((s) => s.operation !== "join")], circularSegments: program.circularSegments }));
      if (!mesh?.triangleCount) return;
      const material = forId(step.id);
      out.push({ bodyId: id, feature: step.id, ...(material ? { material } : {}), mesh: movedMesh(mesh, transform), drawn: [mesh] });
    });
  }
  return out;
}

function triangleMesh(positions: Float32Array, indices: Uint32Array): TriangleMesh {
  return { positions, indices, triangleCount: indices.length / 3, bounds: boundsOfPositions(positions) };
}

/** A mesh of only the vertices these triangles use. */
function usedMesh(positions: Float32Array, indices: Uint32Array): TriangleMesh {
  const at = new Map<number, number>();
  const kept: number[] = [];
  const own = indices.map((v) => {
    let k = at.get(v);
    if (k === undefined) {
      at.set(v, (k = at.size));
      kept.push(positions[v * 3] ?? 0, positions[v * 3 + 1] ?? 0, positions[v * 3 + 2] ?? 0);
    }
    return k;
  });
  return triangleMesh(Float32Array.from(kept), own);
}

function skinProgram(id: string, positions: Float32Array, indices: Uint32Array): SolidProgram {
  return { steps: [{ id, operation: "join", op: { kind: "mesh", positions, indices } }], circularSegments: DEFAULT_CIRCULAR_SEGMENTS };
}

/** Corners of each piece of a skin that clash reads. */
const SKIN_CORNERS = 128;

function solidPieces(program: SolidProgram, key: string, options?: ConvexPieceOptions): ConvexPieces["pieces"] {
  return provider && program.steps.length > 0 ? provider.pieces(key, () => program, options).pieces : [];
}

/** One rigid piece of a part, as triangles where the part's joints now put it (the part's local frame, millimetres). */
export interface PartBodyMesh {
  /** The body's id; `ground` for the part's fixed piece, and for the whole of a part that doesn't move. */
  readonly id: string;
  readonly name: string;
  readonly mesh: TriangleMesh;
}

/**
 * The modeled part's triangles body by body: what `partMesh` joins into
 * one. A part that moves answers with each body that has a solid, the fixed
 * piece first; a part that doesn't answers with one, its whole solid. A
 * writer that keeps the pieces apart (one IFC item per body) reads this.
 */
export function partBodyMeshes(def: PartTypeDefinition, values: Readonly<Record<string, ParamValue>> = {}, detail: DetailLevel = "fine"): PartBodyMesh[] {
  const model = def.model;
  if (!model) throw new PartModelError(`${def.typeName} has no model`, "model");
  const file = meshFileMesh(def, detail);
  if (file) return [{ id: GROUND_BODY, name: def.typeName, mesh: file }];
  if (!provider) throw new PartGeometryUnavailableError();
  if (!inPieces(model)) return [{ id: GROUND_BODY, name: def.typeName, mesh: partMesh(def, values, detail) }];
  const out: PartBodyMesh[] = [];
  const drawnKey = isPartModel3(model) ? bodiesKey(def, model, values, detail) : partMeshKey(def, values, detail);
  for (const body of posedBodies(def, model, values, detail)) {
    if (body.program.steps.length === 0) continue;
    out.push({ id: body.id, name: body.name, mesh: movedMesh(provider.get(`${drawnKey}|body:${body.id}`, () => body.program), body.transform) });
  }
  for (const { id, name, positions, parts } of posedSkins(def, model, values, detail)) out.push({ id, name, mesh: triangleMesh(positions, joinedIndices(parts)) });
  return out;
}

/** One rigid piece of a part as convex pieces where it was drawn (every joint at 0), in the part's local frame (millimetres). */
export interface PartBodyPieces {
  readonly id: string;
  readonly name: string;
  /** The body's solid as drawn. Moved by the body's place at any state (`partBodyPoses`, `partSweep`), it is the body there: a rigid move keeps a convex piece convex. */
  readonly pieces: ConvexPieces;
}

/**
 * A part that moves, body by body, as the convex pieces clash reads, each
 * where it was drawn. Built once per type, size and detail level: stepping
 * the part through its travel then costs one rigid move per body per state
 * and no new solid, and every clash can say which body it was. A part with
 * no bodies and joints has none.
 */
export function partBodyPieces(def: PartTypeDefinition, values: Readonly<Record<string, ParamValue>> = {}, detail: DetailLevel = "fine"): PartBodyPieces[] {
  const model = def.model;
  if (!model) throw new PartModelError(`${def.typeName} has no model`, "model");
  if (!provider) throw new PartGeometryUnavailableError();
  if (!isPartModel3(model)) return [];
  const out: PartBodyPieces[] = [];
  const drawnKey = bodiesKey(def, model, values, detail);
  for (const body of posedBodies(def, model, values, detail)) {
    if (body.program.steps.length === 0) continue;
    out.push({ id: body.id, name: body.name, pieces: provider.pieces(`${drawnKey}|body:${body.id}`, () => body.program) });
  }
  return out;
}

/** The model at these values. Throws when it has an issue (a joint past its limit, an open closure) or a body not loaded here. */
function resolvedOrThrow(def: PartTypeDefinition, model: AnyPartModel, values: Readonly<Record<string, ParamValue>>, detail: DetailLevel): ResolvedPartModel {
  const resolved = resolvePartModel(model, (d) => resolveDim(def, values, d), { detail });
  const first = resolved.issues[0] ?? resolved.unloaded?.[0];
  if (first) throw new PartModelError(`${def.typeName}: ${first.message}`, first.field);
  return resolved;
}

function programOf(def: PartTypeDefinition, model: AnyPartModel, values: Readonly<Record<string, ParamValue>>, detail: DetailLevel): SolidProgram {
  return resolvedOrThrow(def, model, values, detail).program;
}

/**
 * The modeled part's solid as convex pieces in its local frame (millimetres):
 * what clash reads, so something passing through a hollow body is clear. One
 * set per type + size + detail level, built only when clash asks.
 */
export function partConvexPieces(def: PartTypeDefinition, values: Readonly<Record<string, ParamValue>> = {}, detail: DetailLevel = "fine"): ConvexPieces {
  const model = def.model;
  if (!model) throw new PartModelError(`${def.typeName} has no model`, "model");
  if (!provider) throw new PartGeometryUnavailableError();
  const key = partMeshKey(def, values, detail);
  if (!inPieces(model)) return provider.pieces(key, () => programOf(def, model, values, detail));
  const hit = recent(posedPieces, key);
  if (hit) return hit;
  const pieces: Array<{ positions: Float32Array; indices: Uint32Array }> = [];
  let cellMm = 0;
  const places = new Map(posedBodies(def, model, values, detail).map((b) => [b.id, b.transform]));
  for (const body of partBodyPieces(def, values, detail)) {
    // A rigid move keeps a convex piece convex, so the body's pieces as drawn are its pieces anywhere.
    cellMm = Math.max(cellMm, body.pieces.cellMm);
    const place = places.get(body.id) ?? IDENTITY_MOVE;
    for (const piece of body.pieces.pieces) pieces.push({ positions: movedPositions(piece.positions, place), indices: piece.indices });
  }
  if (!isPartModel3(model)) pieces.push(...solidPieces(programOf(def, model, values, detail), `${key}|solids`));
  // A skin bends, so its pieces are those of the shape it has here. It is smooth all over, so clash reads fewer corners of it.
  for (const { id, positions, parts } of posedSkins(def, model, values, detail)) pieces.push(...solidPieces(skinProgram(id, positions, joinedIndices(parts)), `${key}|skin:${id}`, { mostCorners: SKIN_CORNERS }));
  return remember(posedPieces, key, { pieces, cellMm });
}

// ------------------------------------------------------------------ parts that move (schema 3)

/** Posed results kept per size and joint values, so drawing a placed part again costs nothing. Small: a body's own solid lives in the provider. */
const POSED_CAPACITY = 256;
/** A few numbers each, so a floor of parts that are all different still fits. */
const ROUGH_SIZES_KEPT = 8192;
const posedMeshes = new Map<string, TriangleMesh>();
const posedPieces = new Map<string, ConvexPieces>();
/** A posed skin has its own copy of its vertices, up to a few megabytes, so fewer are kept. */
const SKINS_KEPT = 32;
const posedSurfaces = new Map<string, readonly PosedSkin[]>();

function recent<T>(map: Map<string, T>, key: string): T | undefined {
  const hit = map.get(key);
  if (hit === undefined) return undefined;
  map.delete(key);
  map.set(key, hit);
  return hit;
}

function remember<T>(map: Map<string, T>, key: string, value: T, most = POSED_CAPACITY): T {
  map.set(key, value);
  if (map.size > most) {
    const oldest = map.keys().next();
    if (!oldest.done) map.delete(oldest.value);
  }
  return value;
}

/**
 * Where each body of a part that moves is at these values: its id, its place
 * (one rigid move) and the boxes of its solid features as drawn. Resolving
 * only: no solid is built and the geometry engine isn't needed, so stepping a
 * part through a thousand positions costs a thousand small matrix products.
 * The fixed piece (`ground`) comes first. A part with no bodies and joints
 * has none. Throws `PartModelError` when the model has an issue at these
 * values (a joint past its limit, a closure that can't close).
 */
export function partBodyPoses(def: PartTypeDefinition, values: Readonly<Record<string, ParamValue>> = {}, detail: DetailLevel = "fine"): readonly ResolvedBody[] {
  const model = def.model;
  if (!model || !isPartModel3(model)) return [];
  return posedBodies(def, model, values, detail);
}

/** A rigid piece of a part: where it is now, and the boxes of its solid features as drawn. */
export type PartPiece = Pick<ResolvedBody, "id" | "transform" | "drawnBounds">;
const stillPieces = new Map<string, readonly PartPiece[]>();

/** Every rigid piece of a part: its bodies, or for one that doesn't move the whole of it as its fixed piece. No solid is built for it. */
export function partPieces(def: PartTypeDefinition, values: Readonly<Record<string, ParamValue>> = {}, detail: DetailLevel = "fine"): readonly PartPiece[] {
  const { model } = def;
  if (!model) return [];
  if (isPartModel3(model)) return posedBodies(def, model, values, detail);
  const key = partMeshKey(def, values, detail);
  return recent(stillPieces, key)
    ?? remember(stillPieces, key, [{ id: GROUND_BODY, transform: IDENTITY_MOVE, drawnBounds: resolvePartModel(model, (d) => resolveDim(def, values, d), { detail }).featureBounds }]);
}

/**
 * `partBodyPoses` for a part posed again and again: its solids and joints are
 * read once, so each pose costs its bodies and no sketch or solid. The values
 * may differ only in what moves joints (`modelShapeParams` names the rest):
 * `fixed` is a placed part's own values, for a type whose shape they change.
 * Null for a part with no bodies and joints; a pose is null where the part
 * can't stand. Given `only`, it places just those bodies, and costs what they
 * ride on: whether the rest can stand isn't asked.
 */
export function partPoser(def: PartTypeDefinition, detail: DetailLevel = "fine", fixed: Readonly<Record<string, ParamValue>> = {}): ((values: Readonly<Record<string, ParamValue>>, only?: ReadonlySet<string>) => readonly ResolvedBody[] | null) | null {
  const model = def.model;
  if (!model || !isPartModel3(model)) return null;
  const options = { detail };
  const prepared = preparePartModel3(model, (d) => resolveDim(def, fixed, d), options);
  return (values, only) => {
    const posed = posePreparedPartModel3(prepared, (d) => resolveDim(def, values, d), options, false, only);
    return posed.issues.length > 0 ? null : (posed.bodies ?? null);
  };
}

/** The model's bodies where its joints now put them. One that doesn't move has one, its solids where they are. */
function posedBodies(def: PartTypeDefinition, model: AnyPartModel, values: Readonly<Record<string, ParamValue>>, detail: DetailLevel): readonly ResolvedBody[] {
  const { bodies, program } = resolvedOrThrow(def, model, values, detail);
  return bodies ?? [{ id: GROUND_BODY, name: def.typeName, program, transform: IDENTITY_MOVE, drawnBounds: [] }];
}

/** Everything the bodies' drawn solids depend on, as one string (each body adds its id): never a joint's value. */
function bodiesKey(def: PartTypeDefinition, model: PartModel3, values: Readonly<Record<string, ParamValue>>, detail: DetailLevel): string {
  const resolved: Record<string, ParamValue | null> = {};
  for (const name of modelShapeParams(def)) resolved[name] = paramValue(def, values, name) ?? null;
  return bodiesMeshKey(model, detail, resolved);
}

const IDENTITY_MOVE: Mat4Tuple = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function isIdentity(m: Mat4Tuple): boolean {
  return m.every((v, i) => v === IDENTITY_MOVE[i]);
}

/** Positions moved by a rigid transform: worked in doubles, stored as the mesh stores them. */
function movedPositions(positions: Float32Array, m: Mat4Tuple): Float32Array {
  if (isIdentity(m)) return positions;
  const out = new Float32Array(positions.length);
  for (let i = 0; i + 2 < positions.length; i += 3) out.set(apply(m, [positions[i] ?? 0, positions[i + 1] ?? 0, positions[i + 2] ?? 0]), i);
  return out;
}

function boundsOfPositions(positions: Float32Array): TriangleMesh["bounds"] {
  if (positions.length < 3) return { min: [0, 0, 0], max: [0, 0, 0] };
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i + 2 < positions.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const v = positions[i + k] ?? 0;
      if (v < (min[k] ?? 0)) min[k] = v;
      if (v > (max[k] ?? 0)) max[k] = v;
    }
  }
  return { min: [min[0] ?? 0, min[1] ?? 0, min[2] ?? 0], max: [max[0] ?? 0, max[1] ?? 0, max[2] ?? 0] };
}

function movedMesh(mesh: TriangleMesh, m: Mat4Tuple): TriangleMesh {
  if (isIdentity(m)) return mesh;
  const positions = movedPositions(mesh.positions, m);
  return { positions, indices: mesh.indices, triangleCount: mesh.triangleCount, bounds: boundsOfPositions(positions) };
}

/** Several bodies' triangles as one mesh, in body order (the bodies stay separate solids). */
function joinedMesh(meshes: readonly TriangleMesh[]): TriangleMesh {
  const live = meshes.filter((m) => m.triangleCount > 0);
  if (live.length === 1 && live[0]) return live[0];
  const positions = new Float32Array(live.reduce((n, m) => n + m.positions.length, 0));
  const indices = new Uint32Array(live.reduce((n, m) => n + m.indices.length, 0));
  let pOff = 0;
  let iOff = 0;
  for (const m of live) {
    positions.set(m.positions, pOff);
    for (let i = 0; i < m.indices.length; i++) indices[iOff + i] = (m.indices[i] ?? 0) + pOff / 3;
    pOff += m.positions.length;
    iOff += m.indices.length;
  }
  return { positions, indices, triangleCount: indices.length / 3, bounds: boundsOfPositions(positions) };
}

/** Matched local end rings of a convex piece of extruded material, in mm. */
export type HollowPrism = readonly [Vec3Tuple[], Vec3Tuple[]];

const throughRings = new WeakMap<readonly HollowPrism[], readonly HollowPrism[]>();

/** Actual tunnel rims, in the same local coordinates as the material prisms. */
export function partThroughRings(pieces: readonly HollowPrism[]): readonly HollowPrism[] {
  return throughRings.get(pieces) ?? [];
}

type ClashGeometry = { kind: "prisms" | "loft envelopes"; pieces: readonly HollowPrism[] };
const clashPieces = new Map<string, ClashGeometry | null>();

/**
 * Exact material of a hollow extrusion, independent of the mesh provider's
 * spatial grid. A valid inner profile may be smaller than one grid cell.
 * Unsupported operations fall back as a whole, never by omitting a solid.
 */
export function partHollowPrisms(
  def: PartTypeDefinition,
  values: Readonly<Record<string, ParamValue>> = {},
  detail: DetailLevel = "fine",
): readonly HollowPrism[] | null {
  const pieces = partClashPrisms(def, values, detail);
  return pieces && partThroughRings(pieces).length ? pieces : null;
}

/**
 * A union of joined extrusions intersects another solid exactly when at
 * least one extrusion does. Preserve those boundaries: a hull spanning
 * adjacent features can fill the empty space beside a projecting trim.
 * Never grant a through passage to an assembly just because one step has
 * a hole. Another step or moving body may fill it.
 */
export function partClashPrisms(
  def: PartTypeDefinition,
  values: Readonly<Record<string, ParamValue>> = {},
  detail: DetailLevel = "fine",
): readonly HollowPrism[] | null {
  const geometry = partClashGeometry(def, values, detail);
  return geometry?.kind === "prisms" ? geometry.pieces : null;
}

/** One joined extrusion of a part as convex prisms, and what is cut out of it later, each where the part's joints now put it. */
export interface JoinedPrisms {
  readonly material: readonly HollowPrism[];
  readonly cuts: readonly HollowPrism[];
}
const joinedPrisms = new Map<string, readonly JoinedPrisms[] | null>();

/**
 * A part's material extrusion by extrusion, so a folded section keeps its
 * hollow, which feature boxes and mesh hulls fill. A cut that isn't a straight
 * extrusion is left out: the solid is always inside `material`, cut or not.
 * Null when what is joined isn't all straight extrusions.
 */
export function partJoinedPrisms(
  def: PartTypeDefinition,
  values: Readonly<Record<string, ParamValue>> = {},
  detail: DetailLevel = "fine",
): readonly JoinedPrisms[] | null {
  const model = def.model;
  if (!model || !model.features.every((f) => f.kind === "extrude" || f.kind === "mirror" || f.kind === "pattern")) return null;
  const key = partMeshKey(def, values, detail);
  const hit = recent(joinedPrisms, key);
  if (hit !== undefined) return hit;
  const bodies = isPartModel3(model) ? posedBodies(def, model, values, detail) : [{ program: programOf(def, model, values, detail), transform: IDENTITY_MOVE }];
  const out: JoinedPrisms[] = [];
  for (const { program: { steps }, transform } of bodies) {
    const cuts = steps.map((step) => (step.operation === "cut" ? featurePrisms({ ...step, operation: "join" }, [], transform) ?? [] : []));
    for (const [i, step] of steps.entries()) {
      if (step.operation !== "join") continue;
      const material = featurePrisms(step, [], transform);
      if (!material) return remember(joinedPrisms, key, null);
      out.push({ material, cuts: cuts.slice(i + 1).flat() });
    }
  }
  return remember(joinedPrisms, key, out.length > 0 ? out : null);
}

/** Cache the exact result or, only without a solid engine, a conservative enclosure. */
export function partClashGeometry(
  def: PartTypeDefinition,
  values: Readonly<Record<string, ParamValue>> = {},
  detail: DetailLevel = "fine",
): ClashGeometry | null {
  const model = def.model;
  if (!model) return null;
  const key = partMeshKey(def, values, detail);
  const hit = recent(clashPieces, key);
  if (hit !== undefined) return hit;
  let result: ClashGeometry | null = null;
  if (model.features.every((f) => f.kind === "extrude" || f.kind === "loft" || f.kind === "mirror" || f.kind === "pattern")) {
    const bodies = isPartModel3(model)
      ? posedBodies(def, model, values, detail).filter((body) => body.program.steps.length > 0)
      : [{ program: programOf(def, model, values, detail), transform: IDENTITY_MOVE }];
    const exact = assemblyPrisms(bodies);
    if (exact) result = { kind: "prisms", pieces: exact };
    else if (!provider && "schema" in model && model.schema === 2 && bodies[0] &&
      model.features.every(f => f.kind === "loft" && !f.visibility) &&
      model.sketches.every(s => s.entities.every(e => e.kind === "line"))) {
      const pieces = loftEnvelopes(bodies[0].program.steps);
      if (pieces) result = { kind: "loft envelopes", pieces };
    }
  }
  return remember(clashPieces, key, result);
}

const cellPieces = new Map<string, readonly CutBlock[] | null>();

/**
 * The part's solid as exact convex cells, with every hole and notch open, or
 * null when it can't be split that way (`convex-cells.ts`). Needs no solid
 * engine, so every host measures the same shape. Medium detail is the body
 * sheets draw: fine-only grooves and louvres only take material away.
 */
export function partClashCells(
  def: PartTypeDefinition,
  values: Readonly<Record<string, ParamValue>> = {},
  detail: DetailLevel = "medium",
): readonly CutBlock[] | null {
  const model = def.model;
  // An imported body has no profile to split. It may not be loaded here either, which must not stop the check.
  if (!model || model.features.some((f) => f.kind === "imported") || meshFileBodyOf(def)) return null;
  const key = partMeshKey(def, values, detail);
  const hit = recent(cellPieces, key);
  if (hit !== undefined) return hit;
  let blocks: readonly CutBlock[] | null = null;
  try {
    blocks = convexCells(isPartModel3(model)
      ? posedBodies(def, model, values, detail).filter((body) => body.program.steps.length > 0)
      : [{ program: programOf(def, model, values, detail) }]);
  } catch (err) {
    // The reader falls back to the general solid, which reports a part that doesn't resolve.
    if (!(err instanceof PartModelError)) throw err;
  }
  return remember(cellPieces, key, blocks);
}

/**
 * Each end rectangle contains the entire polygon, including samples taken
 * along its edges. Every triangle joining the ends therefore lies inside
 * their convex hull, regardless of corner pairing. Never expose these
 * envelopes as exact material, a tunnel or pre-mesh drawing geometry.
 */
function loftEnvelopes(steps: readonly SolidStep[]): HollowPrism[] | null {
  const pieces: HollowPrism[] = [];
  for (const step of steps) {
    if (step.operation !== "join" || step.transform || step.op.kind !== "loft" || step.op.sections.length !== 2) return null;
    const [a, b] = step.op.sections;
    if (!a || !b || a.frame.normal.some((v, i) => v !== b.frame.normal[i])) return null;
    // Sketch frames share fixed UV axes. Enclose both the design coordinates
    // and the Float32 stations used by the mesher. Moving an end out by d
    // can shift a sloped face by at most d times the largest side slope.
    const axis = ([0, 1, 2] as const).find(i => a.frame.normal[i] !== 0);
    if (axis === undefined) return null;
    const first = a.frame.origin[axis], last = b.frame.origin[axis];
    const span = Math.abs(last - first);
    if (!(span > 0)) return null;
    const drift = Math.max(Math.abs(Math.fround(first) - first), Math.abs(Math.fround(last) - last));
    const bounds = (section: typeof a) => {
      let left = Infinity, right = -Infinity, bottom = Infinity, top = -Infinity;
      for (const [u, v] of section.loop) {
        left = Math.min(left, u, Math.fround(u));
        right = Math.max(right, u, Math.fround(u));
        bottom = Math.min(bottom, v, Math.fround(v));
        top = Math.max(top, v, Math.fround(v));
      }
      return [left, right, bottom, top] as const;
    };
    const start = bounds(a), end = bounds(b);
    if ([start, end].some(([l, r, lo, hi]) => !(l < r && lo < hi))) return null;
    const slopes = ([0, 1, 2, 3] as const).map(i => Math.abs(start[i] - end[i]) / span);
    const pad = 2 * drift * Math.max(...slopes);
    const cap = (section: typeof a, [l, r, lo, hi]: typeof start, offset: number) => [
      inFrame(section.frame, l - pad, lo - pad, offset), inFrame(section.frame, r + pad, lo - pad, offset),
      inFrame(section.frame, r + pad, hi + pad, offset), inFrame(section.frame, l - pad, hi + pad, offset),
    ];
    const move = drift * Math.sign(last - first) * a.frame.normal[axis];
    pieces.push([cap(a, start, -move), cap(b, end, move)]);
  }
  return pieces.length ? pieces : null;
}

/**
 * Before a mesh provider loads, a translated loft or straight-edged extrusion can be drawn from
 * exactly the rings validated for collision. Other bodies need their Boolean
 * operations resolved. Keep the bounds fallback for incomplete sketches.
 */
export function singleDrawingPrism(def: PartTypeDefinition, values: Readonly<Record<string, ParamValue>>): HollowPrism | null {
  const features = def.model?.features;
  if (features?.length !== 1) return null;
  const feature = features[0];
  if (feature?.kind !== "loft" && !(feature?.kind === "extrude" && !feature.visibility &&
      def.model?.sketches.every((s) => s.entities.every((edge) => edge.kind === "line")))) return null;
  try {
    const rings = partClashPrisms(def, values);
    return rings?.length === 1 ? rings[0] ?? null : null;
  } catch (error) {
    if (error instanceof PartModelError) return null;
    throw error;
  }
}

function assemblyPrisms(bodies: readonly { program: SolidProgram; transform: Mat4Tuple }[]): HollowPrism[] | null {
  const material: HollowPrism[] = [];
  for (const { program: { steps }, transform } of bodies) {
    const first = steps[0];
    if (!first) continue;
    // Keep the existing proof for a single tunnel or through-cut. A
    // Boolean operation on a union requires the general provider.
    if (bodies.length === 1 && (steps.length === 1 || steps[1]?.operation === "cut")) {
      return featurePrisms(first, steps.slice(1), transform);
    }
    for (const step of steps) {
      const pieces = featurePrisms(step, [], transform);
      if (!pieces) return null;
      for (const piece of pieces) material.push(piece);
    }
  }
  return material.length ? material : null;
}

/**
 * A convex profile translated between two parallel planes stays a prism
 * even if its axis is oblique. Corresponding corners on the two sections
 * move by the same vector, and the solid engine joins sections with the
 * same number of corners corner to corner by the nearest pairing, so its
 * mesh is this prism (`part-loft-prism-agreement.test.ts`).
 * Do not fill the box beside it in hosts without the mesh provider.
 */
function translatedPrism(step: SolidStep, pose: Mat4Tuple): HollowPrism[] | null {
  if (step.op.kind !== "loft" || step.op.sections.length !== 2) return null;
  const [a, b] = step.op.sections;
  if (!a || !b || a.loop.length !== b.loop.length || !a.loop[0] || !b.loop[0]) return null;
  // Sketch planes use a fixed UV frame per axis. Distinct planes give the solid depth.
  if (a.frame.normal.some((v, i) => v !== b.frame.normal[i]) ||
      a.frame.origin.every((v, i) => v === b.frame.origin[i])) return null;
  // PartBuilder rounds each sketch coordinate independently to 0.001 mm.
  // A single translation then gives one or two adjacent displacements per
  // axis. Bound their whole spread: comparing only to the first corner can
  // admit a taper of two steps. Retain both actual loops for projection.
  const epsMm = 1e-7;
  let rounded = false;
  for (const axis of [0, 1] as const) {
    let min = Infinity, max = -Infinity;
    for (let i = 0; i < a.loop.length; i++) {
      const from = a.loop[i], to = b.loop[i];
      if (!from || !to) return null;
      const delta = to[axis] - from[axis];
      min = Math.min(min, delta);
      max = Math.max(max, delta);
    }
    if (max - min > 0.001 + epsMm) return null;
    if (max - min > epsMm) rounded = true;
  }
  for (const section of rounded ? [a, b] : [a]) {
    if (rounded && !section.loop.every(point => point.every(v => Math.abs(v - Math.round(v * 1000) / 1000) <= epsMm))) return null;
    const ring = section.loop.map(([x, y]) => ({ x, y }));
    if (areaRingsProblem(ring, []) || !isConvexRing(ring) || Math.abs(signedPolygonArea(ring.slice(0, 3))) <= 1e-9) return null;
  }
  const cap = (section: NonNullable<typeof a>) => section.loop.map(([u, v]) => {
    const point = inFrame(section.frame, u, v, 0);
    const placed = step.transform ? apply(step.transform, point) : point;
    return pose === IDENTITY_MOVE ? placed : apply(pose, placed);
  });
  return [[cap(a), cap(b)]];
}

function featurePrisms(first: SolidStep, cuts: readonly SolidStep[], pose: Mat4Tuple): HollowPrism[] | null {
  if (first.operation !== "join") return null;
  if (first.op.kind === "loft" && !cuts.length) return translatedPrism(first, pose);
  if (first.op.kind !== "extrude") return null;
  const { frame, start, end, loops } = first.op;
  if (!(end > start) || !loops.length) return null;
  const rings = loops.map((loop) => loop.map(([x, y]) => ({ x, y })));
  // Sketch order doesn't imply containment. The leftmost vertex must
  // belong to the outer ring of a valid single connected profile.
  let [outline] = rings;
  let left = Infinity;
  for (const ring of rings) {
    for (const p of ring) if (p.x < left) { left = p.x; outline = ring; }
  }
  if (!outline) return null;
  const holes = rings.filter((ring) => ring !== outline);
  const place = (u: number, v: number, h: number): Vec3Tuple => {
    const point = inFrame(frame, u, v, h);
    return first.transform ? apply(first.transform, point) : point;
  };
  if (cuts.length) {
    // Mirrors and pattern copies are rigid. Project both ends of every
    // cut into the stock frame. Reject pockets, islands and oblique cuts.
    const origin = place(0, 0, 0);
    const component = (axis: Vec3Tuple) => (p: Vec3Tuple) =>
      (p[0] - origin[0]) * (axis[0] - origin[0]) +
      (p[1] - origin[1]) * (axis[1] - origin[1]) +
      (p[2] - origin[2]) * (axis[2] - origin[2]);
    const u = component(place(1, 0, 0));
    const v = component(place(0, 1, 0));
    const h = component(place(0, 0, 1));
    const eps = 1e-7;
    for (const step of cuts) {
      const op = step.op;
      if (step.operation !== "cut" || op.kind !== "extrude" || op.loops.length !== 1) return null;
      const [loop] = op.loops;
      if (!loop) return null;
      const ring = [];
      for (const [x, y] of loop) {
        const at = (z: number) => {
          const point = inFrame(op.frame, x, y, z);
          return step.transform ? apply(step.transform, point) : point;
        };
        const a = at(op.start);
        const b = at(op.end);
        if (Math.abs(u(a) - u(b)) > eps || Math.abs(v(a) - v(b)) > eps ||
          Math.min(h(a), h(b)) > start + eps || Math.max(h(a), h(b)) < end - eps) return null;
        ring.push({ x: u(a), y: v(a) });
      }
      holes.push(ring);
    }
  }
  if (areaRingsProblem(outline, holes)) return null;
  // loftConvex takes the cap normal from the first three corners.
  const onePiece = !holes.length && isConvexRing(outline) && Math.abs(signedPolygonArea(outline.slice(0, 3))) > 1e-9;
  const pieces = onePiece ? [outline] : areaConvexPieces(outline, holes);
  if (!pieces.length) return null;
  const prism = (piece: readonly { x: number; y: number }[]): HollowPrism => {
    const cap = (z: number) => piece.map(({ x, y }) => {
      const point = place(x, y, z);
      return pose === IDENTITY_MOVE ? point : apply(pose, point);
    });
    return [cap(start), cap(end)];
  };
  const material = pieces.map(prism);
  if (holes.length) throughRings.set(material, holes.map(prism));
  return material;
}
