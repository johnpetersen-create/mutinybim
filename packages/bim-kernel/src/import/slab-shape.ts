import type { ObjectClass } from "../registry/types";
import { checkMesh, MESH_SEVERAL_PIECES } from "../part-model/mesh-file";
import { meshCrossesItself, type MeshCrossingBudget } from "../part-model/mesh-crossing";
import type { ImportChoice } from "./reverse-map";
import type { ImportProduct } from "./types";

/**
 * A slab no slab or roof record can hold (a roof plate with its hip edge cut on a slant, a wedge of insulation), kept
 * exactly: once the slab rule refuses it, it is asked again through the class that takes the unclassed, whose part
 * rule keeps one exact solid (a box, a prism, or its mesh as a file). It stays a generic model that is written back as
 * the `IfcSlab` it came from. Anything short of one exact closed solid stays linked, with the reason.
 */

/** The option an import choice carries when its product is a slab asked for again this way. */
export const EXACT_SLAB_OPTION = "exact_slab";

/** What a slab's shape is, when it can't be kept as one exact solid. Each follows "stays linked:". */
export const SLAB_ONE_FACE = "it is one open face, not a solid";
export const SLAB_CROSSES_ITSELF = "its shape is a mesh whose faces pass through each other, so it isn't one solid";
export const SLAB_TURNED_IN = "its shape is a mesh with faces turned inwards, so which side is solid can't be told for sure";
export const SLAB_TOO_FINE = "its shape is a mesh with too many faces to check that none pass through each other";
export const SLAB_NO_TIME_LEFT = "its shape is a mesh, and this import had used its time for checking meshes on other products before reaching it";

/** Steps one import may spend checking that meshes keep clear of themselves (`meshCrossesItself`), all its slabs together. */
export const SLAB_MESH_CHECK_STEPS = 40_000_000;
export const SLAB_NO_MESH_STORE = "it isn't a flat slab, and this import has nowhere to keep its exact shape as a mesh file";

export const SLAB_HAS_OPENINGS = "its shape is a mesh, and separate openings are cut into it";
export const SLAB_NOT_ONE_MESH = "its shape is a mesh of several solids, or one with a cut in it";
export const SLAB_OF_LINKED_ROOF = "its shape is a mesh, and it is one of the slabs of a roof, which stays linked with them";
export const SLAB_NOT_WRITTEN_BACK = "its shape is a mesh, and its kind of slab (its entity, type or PredefinedType as the file gives them) couldn't be written back as it is";
export const SLAB_NO_GENERIC_CLASS = "its shape is a mesh, and this model has no class for generic models to keep its exact shape";
export const SLAB_FAR_FROM_ORIGIN = "its shape is a mesh whose points are too far from its own origin to be drawn within 1 mm of where the file puts them";

/** How far a slab's points may move when drawn, mm: past this, it stays linked (`SLAB_FAR_FROM_ORIGIN`). */
export const SLAB_DRAWN_OFF_MM = 1;

/**
 * How far the furthest of `positions` (x, y, z in turn, mm, in the part's own frame) moves when drawn: a mesh file keeps
 * them exactly, but it is drawn and read by the checks in single precision, which rounds a point by more than 1 mm from
 * about 34 km out (2^25 mm).
 */
export function slabDrawnOffMm(positions: readonly number[]): number {
  let worst = 0;
  for (const v of positions) worst = Math.max(worst, Math.abs(Math.fround(v) - v));
  return worst;
}

/** What the slab rule says of any mesh that isn't a flat slab. */
const JUST_A_MESH = "its shape is a mesh";

/** Why a slab drawn as a mesh wasn't asked for again: a single mesh comes in now, so "a mesh" alone no longer says it. */
function meshNotRead(p: ImportProduct): string {
  const { mesh } = p.geometry;
  if (p.openings) return SLAB_HAS_OPENINGS;
  if (!mesh) return SLAB_NOT_ONE_MESH;
  return "unread" in mesh ? `its shape is a mesh, and ${mesh.unread}` : JUST_A_MESH;
}

/** How far from one plane the corners of a single flat face may be, mm. */
const ONE_PLANE_MM = 0.01;

/** The slabs of one plan asked for a second time, with what the slab rule said of each. */
export class ExactSlabs {
  private readonly refused = new Map<string, { readonly product: ImportProduct; readonly cls: ObjectClass; readonly reason: string }>();
  /**
   * What this plan has left for checking meshes (`slabMeshProblem`): one object for the whole plan, which every slab of
   * it is checked against, so a shape checked once in the plan is free for the rest of it and for no other plan.
   */
  readonly meshChecks: MeshCrossingBudget;

  /**
   * `generic`: the class and rule that take the unclassed, or null when there are none. `ofWholes`: the products a
   * whole is made of (a roof's slabs); such a slab stays with its whole, coming in or staying linked as the whole does.
   */
  constructor(private readonly generic: () => ImportChoice | null, private readonly ofWholes: ReadonlySet<string>, meshCheckSteps = SLAB_MESH_CHECK_STEPS) {
    this.meshChecks = { left: meshCheckSteps };
  }

  /**
   * The product and choice to ask a refused slab again with, once; null when it has no exact shape a part could keep
   * and write back. A slab whose layers are all one material is asked with that material given plainly, since a
   * generic model holds no layers: it keeps it as a slab of one plain material would.
   */
  again(product: ImportProduct, choice: ImportChoice, reason: string): { readonly product: ImportProduct; readonly choice: ImportChoice } | null {
    if (choice.rule.id !== "kernel.slab" || !product.partExportClass || product.physical !== true || this.ofWholes.has(product.sourceId)) return null;
    const generic = this.generic();
    if (generic?.rule.id !== "kernel.part") return null;
    this.refused.set(product.sourceId, { product, cls: choice.cls, reason });
    return { product: inOneMaterial(product), choice: { ...generic, options: { ...generic.options, [EXACT_SLAB_OPTION]: true } } };
  }

  /** What to report of a product that stays linked: a slab asked for twice is still its own class, with the reason that says most. */
  staying(product: ImportProduct, choice: ImportChoice, reason: string): { readonly cls: ObjectClass; readonly reason: string } {
    const first = this.refused.get(product.sourceId);
    if (!first) return { cls: choice.cls, reason: choice.rule.id === "kernel.slab" && reason === JUST_A_MESH ? this.notAskedAgain(product) : reason };
    // Only a mesh that was read says more than the slab rule did: what is wrong with it, else why its part didn't come in.
    const mesh = product.geometry.mesh;
    if (mesh && "triangles" in mesh) return { cls: first.cls, reason: slabMeshProblem(product, true, this.meshChecks) ?? reason };
    return { cls: first.cls, reason: first.reason === JUST_A_MESH ? meshNotRead(product) : first.reason };
  }

  /** Why a slab the slab rule calls "a mesh" wasn't asked for again (`again`), in the words that say most. */
  private notAskedAgain(product: ImportProduct): string {
    const said = meshNotRead(product);
    if (said !== JUST_A_MESH) return said;
    if (this.ofWholes.has(product.sourceId)) return SLAB_OF_LINKED_ROOF;
    if (product.physical === true && !product.partExportClass) return SLAB_NOT_WRITTEN_BACK;
    if (product.physical === true && this.generic()?.rule.id !== "kernel.part") return SLAB_NO_GENERIC_CLASS;
    return JUST_A_MESH;
  }

  /**
   * The report's note on slabs that came in as generic models: the fall-hazard review and the guard check don't walk
   * their own edges, so the person knows to look at them. Null: none did.
   */
  edgesNote(converted: { has(sourceId: string): boolean }): string | null {
    const n = [...this.refused.values()].filter(({ product }) => converted.has(product.sourceId)).length;
    if (n === 0) return null;
    return `${n} slab${n === 1 ? "" : "s"} came in as ${n === 1 ? "a generic model" : "generic models"} of ${n === 1 ? "its" : "their"} exact shape: the fall-hazard review and the guard check don't walk ${n === 1 ? "its" : "their"} own edges, so look at ${n === 1 ? "it" : "them"} yourself`;
  }

  /**
   * The report's note on slabs that came in as generic models while the file gives each several materials in layers:
   * a generic model holds no layers, so each came in without them and names no one material. Null: none did.
   */
  layersNote(converted: { has(sourceId: string): boolean }): string | null {
    const n = [...this.refused.values()].filter(({ product }) => converted.has(product.sourceId) && slabLayersLeftOff(product)).length;
    if (n === 0) return null;
    return `Material layers left off ${n} slab${n === 1 ? "" : "s"}: ${n === 1 ? "it came in as a generic model of its exact shape, which holds" : "they came in as generic models of their exact shape, which hold"} no layers; each came in without them, and with no one material in place of the file's several`;
  }
}

/** `p` with its layers of one named material given as that one material instead; any other `p` as it is. */
function inOneMaterial(p: ImportProduct): ImportProduct {
  const layers = p.materialLayers?.layers ?? [];
  const [first] = layers;
  if (!first || first.material === null || p.oneMaterial || layers.some((l) => l.materialKey !== first.materialKey)) return p;
  const { thicknessMm: _thickness, ventilated: _ventilated, category: _category, ...one } = first;
  const { materialLayers: _layers, ...rest } = p;
  return { ...rest, oneMaterial: one };
}

/**
 * Whether a slab asked for again takes the material its file's name for it matches, as any generic part does. Not
 * when the file gives it several materials in layers (it claims none of them), nor when the file states its one
 * material's colour: that colour is shown, as on a native slab, not a stock material's of the same name.
 */
export function slabNamesMaterial(p: ImportProduct): boolean {
  return !slabLayersLeftOff(p) && p.oneMaterial?.color === undefined;
}

/** Whether the file gives a slab more than one material in layers: as a generic model it then claims none of them. */
export function slabLayersLeftOff(p: ImportProduct): boolean {
  const layers = p.materialLayers?.layers ?? [];
  return new Set(layers.map((l) => l.materialKey)).size > 1;
}

/** Why a slab's mesh isn't one exact solid to keep, or null when it is one. A slab with no mesh read has nothing to say here. */
export function slabMeshProblem(p: ImportProduct, canKeep: boolean, budget?: MeshCrossingBudget): string | null {
  const read = p.geometry.mesh;
  if (!read || !("triangles" in read)) return null;
  const { triangles } = read;
  const mesh = checkMesh(triangles, Array.from({ length: triangles.length / 3 }, (_, i) => i));
  if (typeof mesh === "string") {
    if (oneFace(triangles)) return SLAB_ONE_FACE;
    return mesh === MESH_SEVERAL_PIECES ? `its shape is ${mesh}` : `its shape is a mesh that isn't one closed solid: ${mesh}`;
  }
  if (mesh.turned > 0) return SLAB_TURNED_IN;
  const crosses = crossing(triangles, mesh, budget);
  if (crosses) return crosses === true ? SLAB_CROSSES_ITSELF : crosses === "unchecked" ? SLAB_TOO_FINE : SLAB_NO_TIME_LEFT;
  return canKeep ? null : SLAB_NO_MESH_STORE;
}

/**
 * What `meshCrossesItself` found of a mesh, by the plan's budget and then the reader's triangles: one shape placed by many
 * products of a plan is checked once and counted once. Another plan, even of the same read file, has its own budget, so it
 * counts the shape again and decides the same way whatever was planned before it.
 */
const crossings = new WeakMap<MeshCrossingBudget, WeakMap<readonly number[], boolean | "unchecked">>();

function crossing(triangles: readonly number[], mesh: Parameters<typeof meshCrossesItself>[0], budget: MeshCrossingBudget | undefined): boolean | "unchecked" | "no budget" {
  // With no budget there is nothing to count, and nothing kept: each call checks the shape.
  if (!budget) return meshCrossesItself(mesh);
  let found = crossings.get(budget);
  if (!found) crossings.set(budget, (found = new WeakMap()));
  const had = found.get(triangles);
  if (had !== undefined) return had;
  const now = meshCrossesItself(mesh, budget);
  // Running out of the plan's time says nothing of the shape: a later product of this plan placing it is refused too.
  if (now !== "no budget") found.set(triangles, now);
  return now;
}

/** Whether every corner lies in one plane: the plane of the widest triangle. */
function oneFace(t: readonly number[]): boolean {
  type P3 = readonly [number, number, number];
  const at = (i: number): P3 => [t[i] ?? 0, t[i + 1] ?? 0, t[i + 2] ?? 0];
  let widest = 0;
  let normal: P3 = [0, 0, 0];
  let from: P3 = [0, 0, 0];
  for (let i = 0; i + 8 < t.length; i += 9) {
    const [a, b, c] = [at(i), at(i + 3), at(i + 6)];
    const [ux, uy, uz, vx, vy, vz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2], c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n: P3 = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    const l = Math.hypot(...n);
    if (l > widest) [widest, normal, from] = [l, [n[0] / l, n[1] / l, n[2] / l], a];
  }
  if (!(widest > 0)) return false;
  for (let i = 0; i + 2 < t.length; i += 3) {
    const p = at(i);
    if (Math.abs(normal[0] * (p[0] - from[0]) + normal[1] * (p[1] - from[1]) + normal[2] * (p[2] - from[2])) > ONE_PLANE_MM) return false;
  }
  return true;
}
