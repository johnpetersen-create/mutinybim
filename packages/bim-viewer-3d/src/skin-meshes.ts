import * as THREE from "three";
import { finishSteps, inBlocks, SKIN_INFLUENCES, type MaterialTextureMaps, type Steps } from "@permitzip/bim-kernel";
import type { PartTypeSkin } from "./native-geometry";
import { laidUVs } from "./paint-uvs";

const MM = 0.001;
/** Coarser levels take over this many times the part's own size away, so what one looks like doesn't hang on how big it is. */
const LEVEL_AWAY = [0, 1.5, 6] as const;
/** Past the switch by this share before it switches back, so standing on the line doesn't flicker. */
const LEVEL_HOLD = 0.1;
/** Nothing is so small that it shows its coarse levels at arm's length. */
const LEAST_SIZE_M = 0.5;
/** Further off, points nearer each other than this share of its size are one: about what a pixel or two covers there. */
const LEVEL_GRAIN = [0, 1 / 300, 1 / 80] as const;
/**
 * With no more points than this, and little saved by the next level, the
 * finest is drawn one level longer: thinned, slim ends such as fingertips
 * turn to spikes that someone a few steps away sees.
 */
const LIGHT_POINTS = 8000;
const LITTLE_SAVED = 1 / 4;
/** Points of one skin become one only when at least this much of what they follow is the same. Those of two never do. */
const FOLLOWS_ALIKE = 0.9;
/** Metres to one unit of `uv`, as every surface has it. */
const UV_UNIT_M = 1.5;
/** Points further apart than this on a painting laid once are on two sides of a seam. */
const SEAM = 0.25;
/** More cubes than a part is ever wide: its size over the least grain is far below. */
const CELLS = 4096;

/** A body's place in its part: column by column, in millimetres. */
interface BodyPlace {
  readonly id: string;
  readonly transform: ArrayLike<number>;
}

/**
 * The bodies of one part standing somewhere, as the matrices its skins'
 * vertices are blended by on the graphics card. All of a part's skins share
 * one. Posing it costs a copy of each body's matrix, whatever the skins hold.
 */
export class BodySkeleton extends THREE.Skeleton {
  private readonly at: ReadonlyMap<string, number>;
  private moved = true;

  // Three replaces the initial array with the texture's padded buffer on first draw.
  private get matrices(): Float32Array {
    return this.boneMatrices ??= new Float32Array(this.bones.length * 16);
  }

  constructor(bodies: readonly string[]) {
    const still = bodies.map(() => new THREE.Matrix4());
    super(bodies.map(() => new THREE.Bone()), still);
    this.at = new Map(bodies.map((id, i) => [id, i]));
    for (const [i, m] of still.entries()) m.toArray(this.matrices, i * 16);
  }

  /** Put the bodies here. One it isn't given stays where it was. */
  place(bodies: Iterable<BodyPlace>): void {
    const matrices = this.matrices;
    for (const { id, transform } of bodies) {
      const i = this.at.get(id);
      if (i === undefined) continue;
      matrices.set(transform, i * 16);
      for (let k = 12; k < 15; k++) matrices[i * 16 + k] = (matrices[i * 16 + k] ?? 0) * MM;
    }
    this.moved = true;
  }

  /** The renderer asks before it draws; the matrices are already as it wants them. */
  override update(): void {
    if (!this.moved || !this.boneTexture) return;
    this.moved = false;
    this.boneTexture.needsUpdate = true;
  }

  /** The smallest cheap ball round every skin here: each body's own ball where the body is. */
  ball(balls: readonly BodyBall[], out: THREE.Sphere): THREE.Sphere {
    out.makeEmpty();
    for (const ball of balls) out.union(this.ballNow(ball));
    return out;
  }

  /** The box round those balls: closer than their one ball where what they are on is long. */
  box(balls: readonly BodyBall[]): THREE.Box3 {
    return balls.reduce((out, ball) => out.union(this.ballNow(ball).getBoundingBox(new THREE.Box3())), new THREE.Box3());
  }

  /** A body's ball where the body is, until the next is asked for. */
  private ballNow({ body, center: { x, y, z }, radius }: BodyBall): THREE.Sphere {
    const m = this.matrices;
    const i = body * 16;
    own.center.set((m[i] ?? 0) * x + (m[i + 4] ?? 0) * y + (m[i + 8] ?? 0) * z + (m[i + 12] ?? 0), (m[i + 1] ?? 0) * x + (m[i + 5] ?? 0) * y + (m[i + 9] ?? 0) * z + (m[i + 13] ?? 0), (m[i + 2] ?? 0) * x + (m[i + 6] ?? 0) * y + (m[i + 10] ?? 0) * z + (m[i + 14] ?? 0));
    own.radius = radius;
    return own;
  }
}
const own = new THREE.Sphere();

/** The points that follow one body, as a ball around them. */
interface BodyBall {
  readonly body: number;
  readonly center: THREE.Vector3;
  readonly radius: number;
}

/** All of a part's skins at one distance: one mesh, with a group for each material. */
interface SkinLevel {
  readonly geometry: THREE.BufferGeometry;
  readonly materials: THREE.Material[];
}

const WIDTH = { position: 3, normal: 3, uv: 2, uv1: 2, skinIndex: SKIN_INFLUENCES, skinWeight: SKIN_INFLUENCES, color: 3 } as const;
const EACH = ["position", "normal", "uv", "uv1", "skinIndex", "skinWeight", "color"] as const satisfies readonly (keyof typeof WIDTH)[];

/** What a level is put together from: every array holds something for each vertex, with room for `most`. */
class Vertices implements Record<keyof typeof WIDTH, Float32Array | Uint16Array> {
  count = 0;
  /** The first vertex of each skin. A skin's vertices are together. */
  readonly skins = new Set<number>();
  readonly position: Float32Array;
  readonly normal: Float32Array;
  readonly uv: Float32Array;
  readonly uv1: Float32Array;
  readonly skinIndex: Uint16Array;
  readonly skinWeight: Float32Array;
  readonly color: Float32Array;
  /** Whether anything is read from its uvs, so points apart there stay apart: 1 or 0. */
  readonly pictured: Uint8Array;

  constructor(most: number) {
    this.position = new Float32Array(most * WIDTH.position);
    this.normal = new Float32Array(most * WIDTH.normal);
    this.uv = new Float32Array(most * WIDTH.uv);
    this.uv1 = new Float32Array(most * WIDTH.uv1);
    this.skinIndex = new Uint16Array(most * WIDTH.skinIndex);
    this.skinWeight = new Float32Array(most * WIDTH.skinWeight);
    this.color = new Float32Array(most * WIDTH.color);
    this.pictured = new Uint8Array(most);
  }
}

/** One surface of a skin, for its host to find the material it names. */
export type SkinFinish = Pick<PartTypeSkin, "group"> & Pick<PartTypeSkin["levels"][number]["parts"][number], "materialId" | "finish">;

/** A part type's skins, made once and drawn by everything that stands or wears it. */
export class SkinShapes {
  readonly topM: number;
  private readonly bodies: readonly string[];
  private readonly balls: readonly BodyBall[];
  private readonly sizeM: number;
  /** Finest first. Empty until they are asked for. */
  private readonly levels: SkinLevel[] = [];
  /** What they are still to be made from. */
  private skins: readonly PartTypeSkin[];
  /** Made here, for surfaces that differ only in colour. */
  private readonly blends = new Map<string, THREE.MeshStandardMaterial>();

  /** `textures` says what its material's painting is, so one that names sides is laid on them. */
  constructor(skins: readonly PartTypeSkin[], private readonly material: (of: SkinFinish) => THREE.Material, private readonly textures?: (of: SkinFinish) => MaterialTextureMaps | undefined) {
    this.skins = skins;
    this.bodies = [...new Set(skins.flatMap((s) => s.bodies))];
    const place = new Map(this.bodies.map((id, i) => [id, i]));
    const boxes = this.bodies.map(() => new THREE.Box3());
    const point = new THREE.Vector3();
    for (const { boxes: drawn } of skins) for (const { body, min, max } of drawn) {
      const box = boxes[place.get(body) ?? -1];
      if (!box) continue;
      box.expandByPoint(point.fromArray(min).multiplyScalar(MM));
      box.expandByPoint(point.fromArray(max).multiplyScalar(MM));
    }
    this.balls = boxes.flatMap((box, body) => (box.isEmpty() ? [] : [{ body, center: box.getCenter(new THREE.Vector3()), radius: box.getSize(point).length() / 2 }]));
    const all = boxes.reduce((sum, box) => sum.union(box), new THREE.Box3());
    this.topM = all.isEmpty() ? 0 : all.max.z;
    this.sizeM = Math.max(LEAST_SIZE_M, all.isEmpty() ? 0 : all.getSize(point).length());
  }

  /** Make what is drawn, in small steps. `worn` makes what is left at once. */
  *steps(): Steps<void> {
    const triangles = (level: number) => this.skins.reduce((n, { levels }) => n + (levels[Math.min(level, levels.length - 1)]?.parts.reduce((m, { indices }) => m + indices.length / 3, 0) ?? 0), 0);
    const littleSaved = triangles(1) > triangles(0) * (1 - LITTLE_SAVED);
    while (this.levels.length < LEVEL_AWAY.length) {
      const [finest] = this.levels;
      const whole = this.levels.length === 1 && littleSaved && finest && finest.geometry.getAttribute("position").count <= LIGHT_POINTS;
      this.levels.push(whole ? finest : yield* this.level(this.levels.length));
    }
    this.skins = [];
  }

  private *level(level: number): Steps<SkinLevel> {
    const bodyAt = new Map(this.bodies.map((id, i) => [id, i]));
    const surfaces = [];
    for (const { group, bodies, levels } of this.skins) {
      const surface = levels[Math.min(level, levels.length - 1)];
      if (!surface) continue;
      const parts = [];
      for (const { indices, materialId, finish } of surface.parts) {
        const of = { group, ...(materialId ? { materialId } : {}), ...(finish ? { finish } : {}) };
        const textures = this.textures?.(of);
        // Laid on the sides it names; without them it goes as the surface unrolls.
        const laid = textures?.paint && textures.fit === "once" && textures.faces ? laidUVs([{ positions: surface.positions, indices }], textures) : null;
        parts.push({ indices, own: this.material(of), laid });
        // The first to ask for a material has its pattern or painting drawn.
        yield;
      }
      surfaces.push({ surface, parts, bodies: bodies.map((id) => bodyAt.get(id) ?? 0) });
    }
    const most = surfaces.flatMap(({ surface, parts }) => parts.map(({ indices, laid }) => (laid ? indices.length : Math.min(indices.length, surface.positions.length / 3))));
    const all = new Vertices(most.reduce((n, m) => n + m, 0));
    /** Triangles by the material they are drawn with. */
    const drawn = new Map<THREE.Material, Uint32Array[]>();
    for (const { surface, parts, bodies } of surfaces) {
      all.skins.add(all.count);
      /** The vertex each of the surface's last became, counted from 1. One from before the part being read isn't its own. */
      const at = new Uint32Array(surface.positions.length / 3);
      for (const { indices, own, laid } of parts) {
        const blend = this.blendOf(own);
        const color = blend && own instanceof THREE.MeshStandardMaterial ? own.color : WHITE;
        const into = new Uint32Array(indices.length);
        const list = drawn.get(blend ?? own);
        if (list) list.push(into);
        else drawn.set(blend ?? own, [into]);
        // A vertex on the line between two materials is one in each, and one for each side it is laid on.
        const start = all.count;
        const bySide = laid ? new Map<string, number>() : null;
        yield* inBlocks(indices.length, (corner) => {
          const v = indices[corner] ?? 0;
          const side = laid ? `${v}|${laid[corner * 2]}|${laid[corner * 2 + 1]}` : "";
          let k = bySide ? (bySide.get(side) ?? -1) : (at[v] ?? 0) - 1;
          if (k < start) {
            k = all.count++;
            if (bySide) bySide.set(side, k);
            else at[v] = k + 1;
            for (let c = 0; c < 3; c++) {
              all.position[k * 3 + c] = (surface.positions[v * 3 + c] ?? 0) * MM;
              all.normal[k * 3 + c] = surface.normals[v * 3 + c] ?? 0;
            }
            for (let c = 0; c < 2; c++) {
              all.uv[k * 2 + c] = surface.uvs[v * 2 + c] ?? 0;
              all.uv1[k * 2 + c] = (laid ? laid[corner * 2 + c] : surface.pictureUvs[v * 2 + c]) ?? 0;
            }
            for (let c = 0; c < SKIN_INFLUENCES; c++) {
              all.skinIndex[k * SKIN_INFLUENCES + c] = bodies[surface.bodyIndex[v * SKIN_INFLUENCES + c] ?? 0] ?? 0;
              all.skinWeight[k * SKIN_INFLUENCES + c] = surface.bodyWeight[v * SKIN_INFLUENCES + c] ?? 0;
            }
            all.color[k * 3] = color.r;
            all.color[k * 3 + 1] = color.g;
            all.color[k * 3 + 2] = color.b;
            all.pictured[k] = blend ? 0 : 1;
          }
          into[corner] = k;
        });
      }
    }
    return yield* assembled(all, drawn, this.sizeM * (LEVEL_GRAIN[level] ?? 0));
  }

  /**
   * One material for every plain surface that differs from this one only in
   * its colour, which the vertices then carry: a figure in twenty colours is
   * one draw instead of twenty. Null for one with a picture or a pattern.
   */
  private blendOf(own: THREE.Material): THREE.MeshStandardMaterial | null {
    if (!(own instanceof THREE.MeshStandardMaterial) || own.transparent || own.vertexColors) return null;
    if (Object.values(own).some((v) => v instanceof THREE.Texture)) return null;
    const key = JSON.stringify({ ...own.toJSON(), color: 0, uuid: "", name: "" });
    let blend = this.blends.get(key);
    if (!blend) {
      blend = own.clone();
      blend.color.set(1, 1, 1);
      blend.vertexColors = true;
      this.blends.set(key, blend);
    }
    return blend;
  }

  /** These skins on one set of bodies. */
  worn(): WornSkins {
    finishSteps(this.steps());
    return new WornSkins(new BodySkeleton(this.bodies), this.balls, this.levels, this.sizeM);
  }

  dispose(): void {
    for (const { geometry } of this.levels) geometry.dispose();
    for (const blend of this.blends.values()) blend.dispose();
  }
}

const WHITE = new THREE.Color(1, 1, 1);

function* assembled(all: Vertices, drawn: ReadonlyMap<THREE.Material, readonly Uint32Array[]>, grain: number): Steps<SkinLevel> {
  const thin = grain > 0 ? yield* thinned(all, grain) : null;
  const geometry = new THREE.BufferGeometry();
  const count = thin ? thin.kept : all.count;
  for (const name of EACH) {
    const width = WIDTH[name];
    const from = all[name];
    const array = from.slice(0, count * width);
    const source = name === "position" || name === "skinIndex" || name === "skinWeight" ? "at" : "vertex";
    if (thin) yield* inBlocks(count, (i) => { const v = thin[source][i] ?? 0; for (let c = 0; c < width; c++) array[i * width + c] = from[v * width + c] ?? 0; });
    yield;
    geometry.setAttribute(name, new THREE.BufferAttribute(array, width));
  }
  let end = 0;
  const index = new Uint32Array([...drawn.values()].flat().reduce((n, { length }) => n + length, 0));
  const materials: THREE.Material[] = [];
  const point = (v: number) => (thin ? (thin.sameAs[v] ?? 0) : v);
  const place = (v: number) => thin?.at[v] ?? v;
  for (const [material, lists] of drawn) {
    const start = end;
    for (const list of lists) {
      yield* inBlocks(list.length / 3, (i) => {
        const a = point(list[i * 3] ?? 0), b = point(list[i * 3 + 1] ?? 0), c = point(list[i * 3 + 2] ?? 0);
        const p = place(a), q = place(b), r = place(c);
        if (p === q || q === r || r === p) return;
        index[end++] = a;
        index[end++] = b;
        index[end++] = c;
      });
    }
    geometry.addGroup(start, end - start, materials.length);
    materials.push(material);
  }
  geometry.setIndex(new THREE.BufferAttribute(count > 65535 ? index.slice(0, end) : Uint16Array.from(index.subarray(0, end)), 1));
  return { geometry, materials };
}

/** How much of one point's following another shares, from 0 to 1: 1 when both follow the same bodies by the same shares. */
function followsLike({ skinIndex, skinWeight }: Vertices, a: number, b: number): number {
  let shared = 0;
  for (let i = a * SKIN_INFLUENCES; i < (a + 1) * SKIN_INFLUENCES; i++) {
    const share = skinWeight[i] ?? 0;
    if (share === 0) continue;
    for (let k = b * SKIN_INFLUENCES; k < (b + 1) * SKIN_INFLUENCES; k++) if (skinIndex[k] === skinIndex[i]) shared += Math.min(share, skinWeight[k] ?? 0);
  }
  return shared;
}

interface Thinned {
  /** How many points are kept. */
  readonly kept: number;
  /** The vertex each has its looks from, and the one it stands at and follows as. */
  readonly vertex: Uint32Array;
  readonly at: Uint32Array;
  /** The point each vertex became. */
  readonly sameAs: Uint32Array;
}

/**
 * The points left when all those of one skin in one small cube that follow
 * the same bodies become one of them. Two skins stay two however alike they
 * are, so what only touches here comes apart when the bodies do. Each colour
 * keeps a point of its own there, standing at the same place and following
 * the same bodies, so colours still meet without a gap. So does each side of
 * a seam in what is painted, or the whole painting would be squeezed into the
 * seam, and each side of a sheet, or its front would be lit as its back.
 */
function* thinned(all: Vertices, grain: number): Steps<Thinned> {
  const { position, normal, color, uv, uv1, pictured } = all;
  const facesLike = (a: number, b: number) => (normal[a * 3] ?? 0) * (normal[b * 3] ?? 0) + (normal[a * 3 + 1] ?? 0) * (normal[b * 3 + 1] ?? 0) + (normal[a * 3 + 2] ?? 0) * (normal[b * 3 + 2] ?? 0) > 0;
  const near = (from: Float32Array, a: number, b: number, reach: number) => Math.hypot((from[a * 2] ?? 0) - (from[b * 2] ?? 0), (from[a * 2 + 1] ?? 0) - (from[b * 2 + 1] ?? 0)) < reach;
  const looksLike = (a: number, b: number) => color[a * 3] === color[b * 3] && color[a * 3 + 1] === color[b * 3 + 1] && color[a * 3 + 2] === color[b * 3 + 2]
    && facesLike(a, b) && pictured[a] === pictured[b] && (!pictured[a] || (near(uv, a, b, 4 * grain / UV_UNIT_M) && near(uv1, a, b, SEAM)));
  const { count, skins } = all;
  const sameAs = new Uint32Array(count);
  /** The cube a vertex is in, counted from the lowest one, as one number. */
  const low = [0, 1, 2].map((c) => {
    let least = Infinity;
    for (let v = 0; v < count; v++) least = Math.min(least, position[v * 3 + c] ?? 0);
    return least;
  });
  const step = (v: number, c: number) => Math.floor(((position[v * 3 + c] ?? 0) - (low[c] ?? 0)) / grain);
  /** The first vertex to give each cube a place, and from each place the next one there. */
  const cells = new Map<number, number>();
  const nextPlace = new Int32Array(count).fill(-1);
  /** The first point kept at each place, and from each point the next one there. */
  const firstPoint = new Int32Array(count).fill(-1);
  const nextPoint = new Int32Array(count).fill(-1);
  const vertex = new Uint32Array(count);
  const at = new Uint32Array(count);
  let kept = 0;
  yield* inBlocks(count, (v) => {
    if (skins.has(v)) cells.clear();
    const cell = step(v, 0) + CELLS * (step(v, 1) + CELLS * step(v, 2));
    let place = cells.get(cell) ?? -1;
    let before = -1;
    while (place >= 0 && followsLike(all, place, v) < FOLLOWS_ALIKE) {
      before = place;
      place = nextPlace[place] ?? -1;
    }
    if (place < 0) {
      place = v;
      if (before < 0) cells.set(cell, v);
      else nextPlace[before] = v;
    }
    let point = firstPoint[place] ?? -1;
    before = -1;
    while (point >= 0 && !looksLike(vertex[point] ?? 0, v)) {
      before = point;
      point = nextPoint[point] ?? -1;
    }
    if (point < 0) {
      point = kept++;
      if (before < 0) firstPoint[place] = point;
      else nextPoint[before] = point;
      vertex[point] = v;
      at[point] = place;
    }
    sameAs[v] = point;
  });
  return { kept, vertex, at, sameAs };
}

/** A part's skins on the bodies of one that stands or is worn. `root` is in the part's frame, in metres. */
export class WornSkins {
  readonly root = new THREE.LOD();
  private readonly around = new THREE.Sphere();

  constructor(private readonly skeleton: BodySkeleton, private readonly balls: readonly BodyBall[], levels: readonly SkinLevel[], sizeM: number) {
    levels.forEach(({ geometry, materials }, i) => {
      const mesh = new THREE.SkinnedMesh(geometry, materials.length === 1 && materials[0] ? materials[0] : materials);
      // The bodies' places are in the part's frame, so the mesh stands where the part does.
      mesh.bindMode = THREE.DetachedBindMode;
      mesh.bind(skeleton, new THREE.Matrix4());
      // That is all three would work out again every frame, for each level, seen or not.
      mesh.updateMatrixWorld = THREE.Object3D.prototype.updateMatrixWorld;
      // Given, so nothing works it out vertex by vertex.
      mesh.boundingSphere = this.around;
      mesh.matrixAutoUpdate = false;
      mesh.raycast = () => {};
      this.root.addLevel(mesh, (LEVEL_AWAY[i] ?? Infinity) * sizeM, LEVEL_HOLD);
    });
    this.root.matrixAutoUpdate = false;
    skeleton.ball(balls, this.around);
  }

  place(bodies: Iterable<BodyPlace>): void {
    this.skeleton.place(bodies);
    this.skeleton.ball(this.balls, this.around);
  }

  /** A box they are inside, in the scene, without reading a vertex. */
  bounds(): THREE.Box3 {
    this.root.updateWorldMatrix(true, false);
    return this.skeleton.box(this.balls).applyMatrix4(this.root.matrixWorld);
  }

  castShadows(on: boolean): void {
    for (const { object } of this.root.levels) object.castShadow = on;
  }

  /** The shapes stay: others use them. */
  dispose(): void {
    this.root.removeFromParent();
    this.skeleton.dispose();
  }
}
