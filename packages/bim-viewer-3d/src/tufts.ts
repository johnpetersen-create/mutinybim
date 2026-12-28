// SPDX-License-Identifier: Apache-2.0
/**
 * Bodies covered with cut-out pictures: the crown of a tree, a hedge, a clump
 * of grass. A material says so (`MaterialTextureMaps.tufts`), and any body that
 * wears it is covered, whoever made it. The body itself is what other views,
 * selection and picking go on using.
 *
 * Bodies that look alike are one kind. A kind is made once, at three levels of
 * detail with a bounded number of triangles, and drawn as instances.
 */
import * as THREE from "three";
import { laidAtRealSize } from "./procedural-textures";
import { geometryRevision, isInstancedMesh, isMesh, type GeometryRevision } from "./scene-objects";
import { SolidBatch } from "./solid-batch";

/** Most cards one kind has near, a little further away, and from afar. A card is two triangles. */
export const MOST_CARDS = [6000, 2400, 300] as const;
/** Most near cards of all kinds together: a model where every plant differs has fewer on each. */
const ALL_CARDS = 90_000;
/** How much larger a card is at each level, so fewer still cover the body. */
const LARGER = [1, 1.35, 2.7] as const;
/** Up to this many times its own size away, a body is drawn at each level. */
const REACH = [5, 14] as const;
/** At most this many bodies of a kind are drawn at the first two levels, the nearest ones. */
const MOST_NEAR = [8, 40] as const;
/** The levels are chosen again when the camera has moved this far, metres. */
const STEP_M = 1.5;
/** How many layers of cards lie over a body. */
const LAYERS = 5;

/** Tufts that stand on the ground close by: at most this many, this far apart, up to this far away, metres. */
export const MOST_STANDING = 4500;
const APART_M = 0.15;
const STANDING_M = 6;

/** What covers a material's bodies. */
export interface Tuft {
  readonly material: TuftMaterial;
  /** What one picture covers, metres. */
  readonly width: number;
  readonly height: number;
  /** What long thin bodies wear instead. */
  readonly stem?: string;
}

const tufts = new WeakMap<THREE.Material, Tuft>();

/** From now on bodies that wear `material` are covered with `tuft`, which goes when the material does. */
export function coverWith(material: THREE.Material, tuft: Tuft): void {
  tufts.set(material, tuft);
}

export function tuftOf(material: THREE.Material | THREE.Material[]): Tuft | undefined {
  return Array.isArray(material) ? undefined : tufts.get(material);
}

const topped = new WeakMap<THREE.Material, string>();

/** From now on the tufts of the material `id` stand on bodies that wear `material`, close to the viewer. */
export function topWith(material: THREE.Material, id: string): void {
  topped.set(material, id);
}

/** Whether tufts cover bodies that wear `material`, or stand on them. */
export function growsTufts(material: THREE.Material | THREE.Material[]): boolean {
  return !Array.isArray(material) && (tufts.has(material) || topped.has(material));
}

const LIT = "float dotNL = saturate( dot( geometryNormal, directLight.direction ) );";

/** A picture cut out along its edge, smooth where a pixel has samples, lit from both sides: light that falls on the back of a leaf comes through it. */
export class TuftMaterial extends THREE.MeshStandardMaterial {
  constructor(settings: { readonly map: THREE.Texture; readonly color: THREE.Color; readonly roughness: number }) {
    super({
      ...settings, metalness: 0, side: THREE.DoubleSide, vertexColors: true, alphaTest: 0.42, alphaToCoverage: true,
      // Alpha only says which samples are covered. What is drawn stays opaque for the passes after this one.
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.ZeroFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
    });
  }

  override onBeforeCompile(shader: THREE.WebGLProgramParametersWithUniforms): void {
    const direct = THREE.ShaderChunk.lights_physical_pars_fragment;
    if (!direct.includes(LIT)) throw new Error("three.js lights a surface in another way now");
    shader.fragmentShader = shader.fragmentShader
      // Smaller copies of a picture lose their thin parts, so from afar everything would grow bald.
      .replace("#include <alphatest_fragment>", `
        vec2 tuftDots = fwidth( vMapUv ) * vec2( textureSize( map, 0 ) );
        diffuseColor.a *= 1.0 + 0.28 * log2( clamp( max( tuftDots.x, tuftDots.y ), 1.0, 64.0 ) );
        #include <alphatest_fragment>`)
      // Seen from below or behind, those normals point away, and the leaf would mirror the sky.
      .replace("#include <lights_physical_fragment>", "#include <lights_physical_fragment>\nmaterial.specularF90 = 0.1;")
      // A card's normals are those of the body it covers, whichever side of it is seen.
      .replace("#include <normal_fragment_begin>", "vec3 normal = normalize( vNormal );\nvec3 nonPerturbedNormal = normal;")
      .replace("#include <lights_physical_pars_fragment>", direct.replace(LIT, `${LIT}
        float tuftSun = dot( geometryNormal, directLight.direction );
        float tuftThrough = 0.2 * saturate( 1.0 - abs( tuftSun ) ) + 0.3 * saturate( 0.35 - tuftSun ) + 0.35 * pow( saturate( - dot( geometryViewDir, directLight.direction ) ), 3.0 );
        reflectedLight.directDiffuse += tuftThrough * directLight.color * BRDF_Lambert( material.diffuseColor * vec3( 1.15, 1.3, 0.55 ) );`));
  }

  override customProgramCacheKey(): string {
    return "mutiny-tufts";
  }
}

/** The same numbers for the same words, always. */
function dice(words: string): () => number {
  let a = 2166136261;
  for (let i = 0; i < words.length; i++) a = Math.imul(a ^ words.charCodeAt(i), 16777619);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A body: a shape, and where it is from the middle of its kind. */
export interface TuftBody {
  readonly shape: THREE.BufferGeometry;
  readonly matrix: THREE.Matrix4;
}

/** A connected piece of a body: its triangles in turn, and how it is spread. */
interface Lump {
  readonly corners: Float32Array;
  readonly area: number;
  readonly box: THREE.Box3;
  readonly middle: THREE.Vector3;
  /** Its long direction, and its length along that over its breadth. */
  readonly along: THREE.Vector3;
  readonly length: number;
  readonly slender: number;
}

const [A, B, C] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];

/** The connected pieces of `bodies`: an asset file holds many shapes in one. */
function lumpsOf(bodies: readonly TuftBody[]): Lump[] {
  return bodies.flatMap(({ shape, matrix }) => {
    const { position, index, start, count } = geometryRevision(shape);
    const at = new Map<string, number>(), parent: number[] = [];
    const root = (i: number): number => {
      let r = i;
      while ((parent[r] ?? r) !== r) r = parent[r] ?? r;
      parent[i] = r;
      return r;
    };
    const points: THREE.Vector3[] = [], corner: number[] = [];
    for (let i = 0; i < count; i++) {
      const p = new THREE.Vector3().fromBufferAttribute(position, index?.getX(start + i) ?? start + i).applyMatrix4(matrix);
      const key = `${Math.round(p.x * 2000)},${Math.round(p.y * 2000)},${Math.round(p.z * 2000)}`;
      let id = at.get(key);
      if (id === undefined) at.set(key, (id = parent.push(parent.length) - 1));
      points.push(p);
      corner.push(id);
    }
    for (let i = 0; i + 2 < count; i += 3) for (const k of [1, 2]) parent[root(corner[i + k] ?? 0)] = root(corner[i] ?? 0);
    const pieces = new Map<number, THREE.Vector3[]>();
    for (let i = 0; i + 2 < count; i += 3) {
      const id = root(corner[i] ?? 0), list = pieces.get(id);
      const three = points.slice(i, i + 3);
      if (list) list.push(...three);
      else pieces.set(id, three);
    }
    return [...pieces.values()].map(lumpOf);
  });
}

function lumpOf(points: readonly THREE.Vector3[]): Lump {
  const box = new THREE.Box3().setFromPoints([...points]);
  const middle = new THREE.Vector3();
  let area = 0;
  const corners = new Float32Array(points.length * 3);
  points.forEach((p, i) => { p.toArray(corners, i * 3); });
  for (let i = 0; i + 2 < points.length; i += 3) {
    const [a, b, c] = points.slice(i, i + 3) as [THREE.Vector3, THREE.Vector3, THREE.Vector3];
    const part = A.subVectors(b, a).cross(B.subVectors(c, a)).length() / 2;
    area += part;
    middle.addScaledVector(C.addVectors(a, b).add(c), part / 3);
  }
  middle.multiplyScalar(area > 0 ? 1 / area : 0);
  // The two points furthest apart, near enough: from any point to the furthest, and from there again.
  const furthest = (from: THREE.Vector3) => points.reduce((best, p) => (p.distanceToSquared(from) > best.distanceToSquared(from) ? p : best), from);
  const end = furthest(middle), along = new THREE.Vector3().subVectors(end, furthest(end)).normalize();
  // Those lie on opposite edges. The way from the middle of one end to the middle of the other is the axis.
  let length = 0;
  for (let round = 0; round < 3; round++) {
    let low = Infinity, high = -Infinity;
    for (const p of points) [low, high] = [Math.min(low, p.dot(along)), Math.max(high, p.dot(along))];
    length = high - low;
    if (round === 2) break;
    const [top, foot] = [new THREE.Vector3(), new THREE.Vector3()];
    let tops = 0, feet = 0;
    for (const p of points) {
      const t = p.dot(along);
      if (t > high - length * 0.15 && ++tops) top.add(p);
      if (t < low + length * 0.15 && ++feet) foot.add(p);
    }
    const axis = top.divideScalar(tops || 1).sub(foot.divideScalar(feet || 1));
    if (axis.lengthSq() > 0) along.copy(axis.normalize());
  }
  let breadth = 0;
  for (const p of points) {
    const away = A.subVectors(p, middle);
    breadth = Math.max(breadth, away.addScaledVector(along, -away.dot(along)).length() * 2);
  }
  return { corners, area, box, middle, along, length, slender: length / Math.max(breadth, 1e-4) };
}

/** Longer than this many times its breadth, and upright, a piece is a stem. */
const SLENDER = 2.8;
const isStem = ({ slender, along }: Lump): boolean => slender > SLENDER && Math.abs(along.y) > 0.6;
/** Where nothing is a stem, a piece this long is part of a blade or a frond, and what covers it lies along it. */
const BLADE = 1.5;

/** One card before it is a pair of triangles. Lengths are in metres. */
interface Card {
  readonly foot: THREE.Vector3;
  readonly up: THREE.Vector3;
  readonly out: THREE.Vector3;
  readonly size: number;
  readonly shade: number;
}

const direction = (roll: () => number): THREE.Vector3 => {
  const y = roll() * 2 - 1, turn = roll() * Math.PI * 2, r = Math.sqrt(1 - y * y);
  return new THREE.Vector3(r * Math.cos(turn), y, r * Math.sin(turn));
};

/** No piece asks for more cards than this, however small a picture is. */
const MOST_ASKED = 1e6;

/** `most` cards or fewer over the surface of `lumps`. */
function cardsOver(lumps: readonly Lump[], whole: THREE.Box3, tuft: Tuft, most: number, larger: number, roll: () => number): Card[] {
  const cards: Card[] = [];
  const middle = whole.getCenter(new THREE.Vector3()), span = whole.getSize(new THREE.Vector3());
  const root = new THREE.Vector3(middle.x, whole.min.y, middle.z);
  const reach = Math.max(span.x, span.y, span.z) / 2 || 1;
  const size = tuft.height * larger, shape = tuft.width / tuft.height;
  // A card is never larger than about half of what it lies on, or a pointed top turns into a mop.
  const sizeOn = ({ box }: Lump) => { const { x, y, z } = box.getSize(A); return Math.min(size, 0.45 * Math.max(x, y, z)); };
  const isBlade = (lump: Lump) => tuft.stem === undefined && lump.slender > BLADE;
  const slender = lumps.filter(isBlade), full = lumps.filter((lump) => !isBlade(lump));
  const asks = (cards: number) => Math.min(MOST_ASKED, Math.max(1, cards));
  const strips = slender.map((lump) => asks(Math.round((lump.length / size) * 1.6)));
  const wanted = full.map((lump) => asks(Math.ceil((lump.area * LAYERS) / (sizeOn(lump) ** 2 * shape))));
  const over = Math.max(1, (strips.reduce((a, b) => a + b, 0) + wanted.reduce((a, b) => a + b, 0)) / most);
  // Each piece gets its part of the limit in turn. What rounding leaves over goes to the next.
  let asked = 0, given = 0;
  const partOf = (cards: number) => {
    asked += cards;
    const n = Math.min(most, Math.floor(asked / over)) - given;
    given += n;
    return n;
  };
  // Where the limit bites, cards grow as far as it doesn't show.
  const grow = Math.min(1.7, Math.sqrt(over));
  slender.forEach((lump, nth) => {
    const up = lump.along.clone();
    if (A.copy(lump.middle).addScaledVector(up, lump.length / 2).distanceTo(root) < B.copy(lump.middle).addScaledVector(up, -lump.length / 2).distanceTo(root)) up.negate();
    const all = strips[nth] ?? 1, n = partOf(all);
    for (let i = 0; i < n; i++) {
      const long = Math.max(size, (lump.length / all) * 1.5);
      const foot = lump.middle.clone().addScaledVector(up, lump.length * ((i + 0.5) / n - 0.5) - long / 2);
      const out = A.set(0, 1, 0).addScaledVector(direction(roll), 0.5).normalize().clone();
      cards.push({ foot, up: up.clone().addScaledVector(direction(roll), 0.12).normalize(), out, size: long, shade: 0.72 + 0.28 * Math.min(1, foot.distanceTo(root) / reach) });
    }
  });
  full.forEach((lump, nth) => {
    const { corners, box } = lump;
    const half = box.getSize(new THREE.Vector3()).multiplyScalar(0.5);
    const center = box.getCenter(new THREE.Vector3());
    // Twelve triangles are a box, like a clipped hedge. It keeps its edges.
    const plates = corners.length <= 12 * 9, low = half.y < 0.3 * Math.min(half.x, half.z);
    // One drum of a stack, which stands for something round, and not a cone.
    const wide = (sign: number) => {
      let most = 0;
      for (let i = 0; i < corners.length; i += 3) if (((corners[i + 1] ?? 0) - center.y) * sign > 0.7 * half.y) most = Math.max(most, Math.hypot((corners[i] ?? 0) - center.x, (corners[i + 2] ?? 0) - center.z));
      return most;
    };
    const [top, foot] = [wide(1), wide(-1)], drum = Math.min(top, foot) > 0.6 * Math.max(top, foot);
    const own = sizeOn(lump), n = partOf(wanted[nth] ?? 1);
    if (n === 0) return;
    const sums: number[] = [];
    let total = 0;
    for (let i = 0; i + 8 < corners.length; i += 9) {
      A.fromArray(corners, i);
      const n = B.fromArray(corners, i + 3).sub(A).cross(C.fromArray(corners, i + 6).sub(A));
      // Nobody sees the underside of what lies on the ground.
      if (!low || n.y > -0.7 * n.length()) total += n.length();
      sums.push(total);
    }
    if (total === 0) return;
    for (let k = 0; k < n; k++) {
      const pick = roll() * total;
      let lo = 0, hi = sums.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if ((sums[mid] ?? 0) < pick) lo = mid + 1;
        else hi = mid;
      }
      const [a, b, c] = [0, 3, 6].map((o) => new THREE.Vector3().fromArray(corners, lo * 9 + o)) as [THREE.Vector3, THREE.Vector3, THREE.Vector3];
      const face = new THREE.Vector3().subVectors(b, a).cross(A.subVectors(c, a)).normalize();
      let u = roll(), v = roll();
      if (u + v > 1) [u, v] = [1 - u, 1 - v];
      const at = a.addScaledVector(b.sub(a), u).addScaledVector(c.sub(new THREE.Vector3().fromArray(corners, lo * 9)), v);
      const way = at.clone().sub(center);
      if (!plates && !low) {
        // The rims of a drum go in.
        const r = Math.hypot(way.x / half.x, way.y / half.y, way.z / half.z);
        if (drum && r > 1) way.multiplyScalar(1 / r ** 0.8);
        at.copy(center).add(way);
      }
      // Nothing that grows is quite round.
      if (!plates && !low) at.addScaledVector(way, 0.16 * Math.sin(at.x * 3.1 + at.y * 2.3 + nth) * Math.sin(at.z * 2.9 - at.y * 1.7 + nth * 2));
      // Some deeper inside, so that there is something behind the gaps.
      const depth = roll() ** 2 * 0.55;
      if (!low) at.addScaledVector(way, -depth);
      const away = A.set(way.x / (half.x || 1), way.y / (half.y || 1), way.z / (half.z || 1)).normalize().lerp(face, plates || low ? 0.75 : 0.35).normalize().clone();
      const outer = Math.min(1, B.subVectors(at, middle).divide(C.copy(span).multiplyScalar(0.5).max(new THREE.Vector3(1e-3, 1e-3, 1e-3))).length());
      const up = away.clone().multiplyScalar(0.9).add(A.set(0, low ? 0.15 : 0.4, 0)).addScaledVector(direction(roll), 0.75).normalize();
      const long = own * grow * (0.75 + 0.5 * roll());
      const high = (at.y - whole.min.y) / (span.y || 1);
      const shade = low ? 0.8 + 0.2 * roll() : (0.34 + 0.66 * (1 - depth / 0.55) ** 1.4) * (0.55 + 0.45 * outer ** 1.5) * (0.72 + 0.28 * high);
      const foot = at.addScaledVector(up, -long * 0.62);
      // What stands on the ground doesn't reach into it.
      foot.y = Math.max(foot.y, whole.min.y - long * 0.1);
      cards.push({ foot, up, out: away, size: long, shade });
    }
  });
  return cards;
}

function cardShape(cards: readonly Card[], { width, height }: Tuft, roll: () => number): THREE.BufferGeometry {
  const n = cards.length;
  const position = new Float32Array(n * 12), normal = new Float32Array(n * 12), uv = new Float32Array(n * 8), color = new Uint8Array(n * 16);
  const index = new Uint32Array(n * 6);
  // Shading takes light away, which the material's own color doesn't know of.
  const mean = cards.reduce((sum, { shade }) => sum + shade, 0) / Math.max(1, n);
  const p = new THREE.Vector3(), q = new THREE.Vector3();
  cards.forEach(({ foot, up, out, size, shade }, i) => {
    // The card lies across `out`, turned a little, so it is seen from where the body is seen.
    const side = new THREE.Vector3().crossVectors(up, q.copy(out).addScaledVector(direction(roll), 0.8)).normalize();
    const wide = (size * width) / height / 2, flip = roll() < 0.5 ? 1 : 0;
    const light = Math.min(1, (shade / mean) * 0.62 * (0.88 + 0.24 * roll())), warm = 0.94 + 0.12 * roll();
    for (let k = 0; k < 4; k++) {
      const x = k === 1 || k === 2 ? 1 : 0, y = k > 1 ? 1 : 0;
      p.copy(foot).addScaledVector(side, (x * 2 - 1) * wide).addScaledVector(up, y * size).toArray(position, i * 12 + k * 3);
      q.copy(out).addScaledVector(side, (x - 0.5) * 0.7).addScaledVector(up, y * 0.35).normalize().toArray(normal, i * 12 + k * 3);
      uv.set([flip ? 1 - x : x, y], i * 8 + k * 2);
      const lit = light * (y ? 1 : 0.78);
      color.set([Math.min(255, lit * warm * 255), Math.min(255, lit * 255), Math.min(255, (lit / warm) * 255), 255], i * 16 + k * 4);
    }
    index.set([0, 1, 2, 0, 2, 3].map((k) => i * 4 + k), i * 6);
  });
  const shape = new THREE.BufferGeometry();
  shape.setAttribute("position", new THREE.BufferAttribute(position, 3));
  shape.setAttribute("normal", new THREE.BufferAttribute(normal, 3));
  shape.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  shape.setAttribute("color", new THREE.BufferAttribute(color, 4, true));
  shape.setIndex(new THREE.BufferAttribute(index, 1));
  shape.computeBoundingSphere();
  return shape;
}

/** What `cardShape` leaves for the material to put back: its colors stay below white. */
export const TUFT_LIGHT = 1 / (0.62 * 0.89);

/** A tapering, slightly crooked tube through `line`. */
function tube(line: readonly THREE.Vector3[], from: number, to: number, sides: number, roll: () => number): THREE.BufferGeometry {
  const position: number[] = [], index: number[] = [];
  const way = new THREE.Vector3().subVectors(line[line.length - 1] ?? A, line[0] ?? A).normalize();
  const x = new THREE.Vector3(1, 0, 0.01).cross(way).normalize(), z = new THREE.Vector3().crossVectors(way, x);
  const ridges = Array.from({ length: sides }, () => 0.9 + 0.2 * roll());
  line.forEach((p, i) => {
    const t = i / (line.length - 1), r = from + (to - from) * t;
    for (let k = 0; k < sides; k++) {
      const turn = (k / sides) * Math.PI * 2, wide = r * (ridges[k] ?? 1);
      A.copy(p).addScaledVector(x, Math.cos(turn) * wide).addScaledVector(z, Math.sin(turn) * wide);
      position.push(A.x, A.y, A.z);
      if (i === 0) continue;
      const [a, b] = [(i - 1) * sides + k, (i - 1) * sides + ((k + 1) % sides)];
      index.push(a, a + sides, b, b, a + sides, b + sides);
    }
  });
  const shape = new THREE.BufferGeometry();
  shape.setAttribute("position", new THREE.Float32BufferAttribute(position, 3));
  shape.setIndex(index);
  shape.computeVertexNormals();
  return shape;
}

/** Stems in the place of `slender` lumps, that go on into what they carry. Null when nothing is a stem. */
function stemShape(slender: readonly Lump[], full: readonly Lump[], roll: () => number): THREE.BufferGeometry | null {
  const tubes = slender.flatMap((lump) => {
    const up = lump.along.y < 0 ? lump.along.clone().negate() : lump.along.clone();
    const foot = lump.middle.clone().addScaledVector(up, -lump.length / 2), top = lump.middle.clone().addScaledVector(up, lump.length / 2);
    const radius = lump.length / lump.slender / 2;
    const crooked = (a: THREE.Vector3, b: THREE.Vector3, bend: number, n: number) => {
      const off = direction(roll).multiplyScalar(bend * a.distanceTo(b)), wave = roll() * 3;
      return Array.from({ length: n + 1 }, (_, i) => new THREE.Vector3().lerpVectors(a, b, i / n).addScaledVector(off, Math.sin((i / n) * Math.PI) * (0.6 + 0.4 * Math.sin(wave + i))));
    };
    const trunk = crooked(foot, top, 0.035, 9);
    // It widens where it meets the ground.
    const flare = tube([foot, new THREE.Vector3().lerpVectors(foot, trunk[1] ?? top, 0.9)], radius * 1.5, radius * 1.02, 10, roll);
    const made = [flare, tube(trunk, radius * 1.1, radius * 0.72, 10, roll)];
    const above = full.filter(({ box }) => box.max.y > top.y);
    if (above.length > 0 && up.y > 0.8) {
      const crown = above.reduce((box, one) => box.union(one.box), new THREE.Box3());
      const size = crown.getSize(new THREE.Vector3()), middle = crown.getCenter(new THREE.Vector3());
      // How far the crown reaches at a height: a limb doesn't leave it.
      const reachAt = (y: number) => above.reduce((most, { corners }) => {
        for (let i = 0; i < corners.length; i += 3) if (Math.abs((corners[i + 1] ?? 0) - y) < size.y * 0.12) most = Math.max(most, Math.hypot((corners[i] ?? 0) - middle.x, (corners[i + 2] ?? 0) - middle.z));
        return most;
      }, 0);
      const leader = new THREE.Vector3(middle.x, top.y + (crown.max.y - top.y) * 0.8, middle.z);
      made.push(tube(crooked(top, leader, 0.05, 6), radius * 0.72, radius * 0.15, 7, roll));
      const turn = roll() * Math.PI * 2;
      for (let k = 0; k < 7; k++) {
        const from = new THREE.Vector3().lerpVectors(top, leader, k * 0.09), way = turn + k * 2.4;
        const high = from.y + (crown.max.y - from.y) * (0.35 + 0.3 * roll()), reach = reachAt(high) * 0.7;
        if (reach < radius * 2) continue;
        const to = new THREE.Vector3(middle.x + Math.cos(way) * reach, high, middle.z + Math.sin(way) * reach);
        made.push(tube(crooked(from, to, 0.08, 5), radius * 0.42, radius * 0.1, 6, roll));
      }
    }
    return made;
  });
  if (tubes.length === 0) return null;
  const all = tubes.map((one) => {
    const laid = laidAtRealSize(one);
    one.dispose();
    return laid;
  });
  const joined = new THREE.BufferGeometry();
  for (const [name, wide] of [["position", 3], ["normal", 3], ["uv", 2]] as const) {
    const parts = all.map((one) => one.getAttribute(name).array);
    const values = new Float32Array(parts.reduce((n, part) => n + part.length, 0));
    let at = 0;
    for (const part of parts) {
      values.set(part, at);
      at += part.length;
    }
    joined.setAttribute(name, new THREE.BufferAttribute(values, wide));
  }
  for (const one of all) one.dispose();
  return joined;
}

/** What a kind is drawn with: the cards at each level, and its stems. */
export interface TuftShapes {
  readonly levels: readonly THREE.BufferGeometry[];
  readonly stem: THREE.BufferGeometry | null;
}

/** `bodies` covered with `tuft`. The same bodies always come out the same. `share`: of the cards a kind may have. */
export function tuftShapes(key: string, bodies: readonly TuftBody[], tuft: Tuft, share = 1): TuftShapes {
  const lumps = lumpsOf(bodies).filter(({ area }) => area > 0);
  const whole = lumps.reduce((box, lump) => box.union(lump.box), new THREE.Box3());
  const stems = tuft.stem === undefined ? [] : lumps.filter(isStem);
  const covered = lumps.filter((lump) => !stems.includes(lump));
  const crown = covered.reduce((box, lump) => box.union(lump.box), new THREE.Box3());
  const levels = MOST_CARDS.map((most, level) => {
    const roll = dice(`${key}:${level}`);
    return cardShape(cardsOver(covered, crown.isEmpty() ? whole : crown, tuft, Math.max(24, Math.floor(most * share)), LARGER[level] ?? 1, roll), tuft, roll);
  });
  return { levels, stem: stemShape(stems, covered, dice(`${key}:stem`)) };
}

/** Words for a shape: its corners, and the triangles between them. Two that look the same have the same. */
const words = new WeakMap<GeometryRevision, string>();
function wordsFor(shape: THREE.BufferGeometry): string {
  const revision = geometryRevision(shape);
  let known = words.get(revision);
  if (known === undefined) {
    const { position, index, start, count } = revision;
    let a = 2166136261;
    for (let i = 0; i < position.count; i++) {
      a = Math.imul(a ^ Math.round(position.getX(i) * 1000), 16777619);
      a = Math.imul(a ^ Math.round(position.getY(i) * 1000), 16777619);
      a = Math.imul(a ^ Math.round(position.getZ(i) * 1000), 16777619);
    }
    if (index) for (let i = start; i < start + count; i++) a = Math.imul(a ^ index.getX(i), 16777619);
    known = `${position.count * 3}.${index ? count : 0}.${a >>> 0}`;
    if (!index && (start || count !== position.count)) known += `.${start}.${count}`;
    words.set(revision, known);
  }
  return known;
}

/** One body of a scene that is to be covered. */
interface Found extends TuftBody {
  readonly owner: string;
}

interface Kind {
  readonly shapes: TuftShapes;
  readonly wood: THREE.Material | undefined;
  readonly levels: readonly THREE.InstancedMesh[];
  /** Drawn in shadow maps only, and there in every place at once. */
  readonly shadow: THREE.InstancedMesh;
  readonly stem: THREE.InstancedMesh | null;
  readonly places: readonly THREE.Matrix4[];
  readonly owners: readonly string[];
  readonly tints: readonly THREE.Color[];
  readonly reach: number;
}

/** What `sorted` finds of a kind. */
interface Sort {
  readonly seed: string;
  readonly tuft: Tuft;
  readonly bodies: readonly TuftBody[];
  readonly places: THREE.Matrix4[];
  readonly owners: string[];
}

/** A square of the plan is at least this wide, metres. */
const SQUARE_M = 2;
/** A triangle over more squares than this is looked at from everywhere instead of being listed in each. */
const MOST_SQUARES = 64;

/** The top of one body, which tufts stand on. Its triangles are listed by the square of the plan they are in, so one step reads those in reach and no others. */
class Top {
  /** The corners of the triangles that face up, nine numbers each. */
  private readonly corners: Float32Array;
  private readonly west: number;
  private readonly north: number;
  private readonly side: number;
  private readonly across: number;
  private readonly down: number;
  /** Where the list of each square starts in `listed`, and after the last one where it ends. */
  private readonly starts: Uint32Array;
  private readonly listed: Uint32Array;
  private readonly wide: readonly number[];

  constructor(readonly revision: GeometryRevision, matrix: THREE.Matrix4) {
    const { position, index, start, count } = revision, m = matrix.elements;
    const corners = new Float32Array(Math.floor(count / 3) * 9);
    let n = 0, west = Infinity, east = -Infinity, north = Infinity, south = -Infinity;
    for (let i = 0; i + 2 < count; i += 3) {
      for (let k = 0; k < 3; k++) {
        const v = index ? index.getX(start + i + k) : start + i + k, x = position.getX(v), y = position.getY(v), z = position.getZ(v);
        corners[n + k * 3] = m[0] * x + m[4] * y + m[8] * z + m[12];
        corners[n + k * 3 + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
        corners[n + k * 3 + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
      }
      const ax = corners[n] ?? 0, ay = corners[n + 1] ?? 0, az = corners[n + 2] ?? 0;
      const bx = (corners[n + 3] ?? 0) - ax, by = (corners[n + 4] ?? 0) - ay, bz = (corners[n + 5] ?? 0) - az;
      const cx = (corners[n + 6] ?? 0) - ax, cy = (corners[n + 7] ?? 0) - ay, cz = (corners[n + 8] ?? 0) - az;
      const up = bz * cx - bx * cz;
      if (up <= 1e-6 || Math.hypot(by * cz - bz * cy, bx * cy - by * cx) >= up) continue;
      west = Math.min(west, ax, ax + bx, ax + cx);
      east = Math.max(east, ax, ax + bx, ax + cx);
      north = Math.min(north, az, az + bz, az + cz);
      south = Math.max(south, az, az + bz, az + cz);
      n += 9;
    }
    this.corners = corners.slice(0, n);
    const triangles = n / 9, width = n ? east - west : 0, depth = n ? south - north : 0;
    [this.west, this.north] = [west, north];
    // A few triangles to a square, and never many more squares than triangles.
    this.side = Math.max(SQUARE_M, 2 * Math.sqrt((width * depth) / Math.max(1, triangles)), Math.max(width, depth) / 1024);
    [this.across, this.down] = [Math.floor(width / this.side) + 1, Math.floor(depth / this.side) + 1];
    const starts = this.starts = new Uint32Array(this.across * this.down + 1), wide: number[] = [];
    this.wide = wide;
    this.squares((square) => { starts[square + 1] = (starts[square + 1] ?? 0) + 1; }, (t) => { wide.push(t); });
    for (let i = 1; i < starts.length; i++) starts[i] = (starts[i] ?? 0) + (starts[i - 1] ?? 0);
    this.listed = new Uint32Array(starts[starts.length - 1] ?? 0);
    const next = starts.slice();
    this.squares((square, t) => { const at = next[square] ?? 0; this.listed[at] = t; next[square] = at + 1; }, () => undefined);
  }

  get empty(): boolean {
    return this.corners.length === 0;
  }

  /** The squares each triangle is in, or that it is in too many. */
  private squares(into: (square: number, t: number) => void, wide: (t: number) => void): void {
    const { corners, across } = this;
    for (let t = 0; t < corners.length; t += 9) {
      const ax = corners[t] ?? 0, az = corners[t + 2] ?? 0, bx = corners[t + 3] ?? 0, bz = corners[t + 5] ?? 0, cx = corners[t + 6] ?? 0, cz = corners[t + 8] ?? 0;
      const c0 = this.column(Math.min(ax, bx, cx)), c1 = this.column(Math.max(ax, bx, cx)), r0 = this.row(Math.min(az, bz, cz)), r1 = this.row(Math.max(az, bz, cz));
      if ((c1 - c0 + 1) * (r1 - r0 + 1) > MOST_SQUARES) wide(t);
      else for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) into(r * across + c, t);
    }
  }

  private column(x: number): number {
    return Math.min(this.across - 1, Math.max(0, Math.floor((x - this.west) / this.side)));
  }

  private row(z: number): number {
    return Math.min(this.down - 1, Math.max(0, Math.floor((z - this.north) / this.side)));
  }

  /** Calls `at` with each spot of a fixed grid on this top within reach of `eye`, until it says no. False when it did. */
  spotsNear(eye: THREE.Vector3, at: SpotReader): boolean {
    const { side, west, north, across, down } = this;
    const x0 = eye.x - STANDING_M, x1 = eye.x + STANDING_M, z0 = eye.z - STANDING_M, z1 = eye.z + STANDING_M;
    if (this.empty || x1 < west || z1 < north || x0 > west + across * side || z0 > north + down * side) return true;
    for (const t of this.wide) if (!this.spotsOn(t, x0, x1, z0, z1, -1, at)) return false;
    for (let r = this.row(z0); r <= this.row(z1); r++) {
      for (let c = this.column(x0); c <= this.column(x1); c++) {
        const square = r * across + c, end = this.starts[square + 1] ?? 0;
        for (let i = this.starts[square] ?? 0; i < end; i++) {
          if (!this.spotsOn(this.listed[i] ?? 0, Math.max(x0, west + c * side - APART_M), Math.min(x1, west + (c + 1) * side + APART_M), Math.max(z0, north + r * side - APART_M), Math.min(z1, north + (r + 1) * side + APART_M), square, at)) return false;
        }
      }
    }
    return true;
  }

  /** The spots on one triangle, and in one square if that isn't -1: a triangle is listed in several, and has each spot once. */
  private spotsOn(t: number, west: number, east: number, north: number, south: number, square: number, at: SpotReader): boolean {
    const { corners } = this;
    const ax = corners[t] ?? 0, ay = corners[t + 1] ?? 0, az = corners[t + 2] ?? 0, bx = corners[t + 3] ?? 0, by = corners[t + 4] ?? 0, bz = corners[t + 5] ?? 0, cx = corners[t + 6] ?? 0, cy = corners[t + 7] ?? 0, cz = corners[t + 8] ?? 0;
    const x0 = Math.max(Math.min(ax, bx, cx), west), x1 = Math.min(Math.max(ax, bx, cx), east);
    const z0 = Math.max(Math.min(az, bz, cz), north), z1 = Math.min(Math.max(az, bz, cz), south);
    if (x0 >= x1 || z0 >= z1) return true;
    const whole = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
    for (let i = Math.floor(x0 / APART_M); i <= x1 / APART_M; i++) {
      for (let k = Math.floor(z0 / APART_M); k <= z1 / APART_M; k++) {
        const x = (i + spot(i, k, 0)) * APART_M, z = (k + spot(i, k, 1)) * APART_M;
        const u = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) / whole, v = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) / whole;
        if (u < 0 || v < 0 || u + v > 1 || (square >= 0 && this.row(z) * this.across + this.column(x) !== square)) continue;
        if (!at(x, u * ay + v * by + (1 - u - v) * cy, z, i, k)) return false;
      }
    }
    return true;
  }
}

type SpotReader = (x: number, y: number, z: number, i: number, k: number) => boolean;

/** An aerial photo is laid this close over the ground it shows, metres. */
const PHOTO_OVER_M = 0.1;
const PHOTO = "photo of the site";

/** What tufts of one material stand on, and those near the viewer. */
interface Ground {
  readonly tuft: Tuft;
  readonly tops: readonly Top[];
  readonly mesh: THREE.InstancedMesh;
}

/** The same number between 0 and 1 for the same spot. */
const spot = (x: number, z: number, nth: number): number => {
  const v = Math.sin(x * 127.1 + z * 311.7 + nth * 74.7) * 43758.5453;
  return v - Math.floor(v);
};

/** One tuft that stands by itself: two cards, crossed. */
function standingShape({ width, height }: Tuft): THREE.BufferGeometry {
  const position: number[] = [], normal: number[] = [], uv: number[] = [], color: number[] = [], index: number[] = [];
  for (const [i, turn] of [0.3, 1.9].entries()) {
    for (const [x, y] of [[0, 0], [1, 0], [1, 1], [0, 1]] as const) {
      const wide = (x - 0.5) * width;
      position.push(Math.cos(turn) * wide, y * height, Math.sin(turn) * wide);
      normal.push(0, 1, 0);
      uv.push(x, y);
      // Dark at the foot, as between blades.
      const light = Math.round(255 * 0.62 * (y ? 1.08 : 0.72));
      color.push(light, light, light, 255);
    }
    index.push(...[0, 1, 2, 0, 2, 3].map((k) => i * 4 + k));
  }
  const shape = new THREE.BufferGeometry();
  shape.setAttribute("position", new THREE.Float32BufferAttribute(position, 3));
  shape.setAttribute("normal", new THREE.Float32BufferAttribute(normal, 3));
  shape.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  shape.setAttribute("color", new THREE.Uint8BufferAttribute(color, 4, true));
  shape.setIndex(index);
  return shape;
}

const nothing = (): void => undefined;
const TINT = new THREE.Color();
const [M, N] = [new THREE.Matrix4(), new THREE.Matrix4()];

const sameList = <T>(a: readonly T[], b: readonly T[]): boolean => a.length === b.length && a.every((one, i) => one === b[i]);

/** Where a body stands and which way it is turned, without how it is stretched or tilted. */
function standing(matrix: THREE.Matrix4, scaled: boolean): THREE.Matrix4 {
  const e = matrix.elements;
  const flat = Math.hypot(e[0], e[2]);
  const base = new THREE.Matrix4().makeRotationY(flat > 1e-6 ? Math.atan2(-e[2], e[0]) : 0);
  if (scaled) base.scale(A.setScalar(matrix.getMaxScaleOnAxis()));
  return base.setPosition(e[12], e[13], e[14]);
}

/** Every covered body in a scene. */
export class TuftField {
  readonly group = new THREE.Group();
  private kinds = new Map<string, Kind>();
  private shapes = new Map<string, TuftShapes>();
  /** What bodies wore before they were covered. Now they wear `hidden`. */
  private covered = new Map<THREE.Mesh, THREE.Material>();
  private readonly hidden = new THREE.MeshBasicMaterial({ visible: false });
  private grounds = new Map<string, Ground>();
  /** Aerial photos on the ground. No blades come through one. */
  private photos: readonly Top[] = [];
  /** The top of each shape in each place it lies. */
  private tops = new Map<string, Top>();
  private readonly seenFrom = new THREE.Vector3(Infinity, 0, 0);

  /** `finish`: the material a stem names, or nothing when there is none. */
  constructor(private readonly finish: (id: string) => THREE.Material | undefined) {
    this.group.name = "tufts";
    this.group.userData.nonPickable = true;
  }

  /**
   * Cover what is in sight under `roots`, and nothing else. Looks at each
   * object there once. A kind that is as it was stays, as does the top of
   * every body that lies where it did, so what is made grows with the change.
   * True when something else is drawn now.
   */
  sync(roots: readonly THREE.Object3D[]): boolean {
    if (roots.length === 0 && this.covered.size === 0 && this.grounds.size === 0) return false;
    const { covered, kinds, lawns, tops } = this.sorted(roots);
    for (const [mesh, material] of this.covered) if (!covered.has(mesh) && mesh.material === this.hidden) mesh.material = material;
    for (const mesh of covered.keys()) mesh.material = this.hidden;
    this.covered = covered;
    this.tops = tops;
    // In steps, or each new kind would change every other one.
    const room = Math.min(1, ALL_CARDS / Math.max(1, kinds.size * MOST_CARDS[0]));
    const share = 2 ** (Math.floor(Math.log2(room) * 2) / 2);
    const shapes = new Map<string, TuftShapes>(), now = new Map<string, Kind>();
    let changed = false;
    for (const [kind, sort] of kinds) {
      const key = `${kind}|${share.toFixed(2)}`, was = this.kinds.get(key);
      const wood = sort.tuft.stem === undefined ? undefined : this.finish(sort.tuft.stem);
      const shape = this.shapes.get(key) ?? tuftShapes(sort.seed, sort.bodies, sort.tuft, share);
      shapes.set(key, shape);
      const same = was !== undefined && was.wood === wood && sameList(was.owners, sort.owners) && was.places.every((place, i) => place.equals(sort.places[i] ?? N));
      if (same) this.kinds.delete(key);
      else changed = true;
      now.set(key, same ? was : this.kindOf(shape, sort, wood));
    }
    for (const { levels, shadow, stem } of this.kinds.values()) {
      changed = true;
      for (const mesh of [...levels, shadow, stem]) if (mesh) this.drop(mesh);
    }
    this.kinds = now;
    for (const [key, { levels, stem }] of this.shapes) if (!shapes.has(key)) for (const shape of [...levels, stem]) shape?.dispose();
    this.shapes = shapes;
    const grounds = new Map<string, Ground>();
    for (const [id, own] of lawns) {
      const material = this.finish(id), tuft = material && tuftOf(material), was = this.grounds.get(id);
      if (!tuft) continue;
      const same = was?.tuft === tuft && sameList(was.tops, own);
      if (same) this.grounds.delete(id);
      else changed = true;
      grounds.set(id, same ? was : this.groundOf(tuft, own));
    }
    for (const { mesh } of this.grounds.values()) {
      changed = true;
      mesh.geometry.dispose();
      this.drop(mesh);
    }
    this.grounds = grounds;
    const photos = lawns.get(PHOTO) ?? [];
    changed ||= !sameList(this.photos, photos);
    this.photos = photos;
    if (changed) this.seenFrom.x = Infinity;
    return changed;
  }

  /** Whether hiding or showing `object` changes what is covered. */
  covers(object: THREE.Object3D): boolean {
    return isMesh(object) && (this.covered.has(object) || growsTufts(object.material));
  }

  /** Whether `object` itself isn't drawn, because its tufts are. */
  hides(object: THREE.Object3D): boolean {
    return isMesh(object) && object.material === this.hidden;
  }

  /** What is drawn in the place of the bodies `hides` tells of, for a file: all of it, equally fine wherever the viewer is. For whoever asks to dispose. */
  apart(): THREE.InstancedMesh[] {
    const looks = new Map<THREE.Material, THREE.Material>();
    const lookOf = (material: THREE.Material) => {
      if (!(material instanceof TuftMaterial)) return material;
      let look = looks.get(material);
      // A file's colors go no higher than 1.
      const { name, map, color, roughness, alphaTest, side } = material, most = Math.max(1, color.r, color.g, color.b);
      if (!look) looks.set(material, (look = new THREE.MeshStandardMaterial({ name, map, color: color.clone().multiplyScalar(1 / most), roughness, metalness: 0, alphaTest, side, vertexColors: true })));
      return look;
    };
    return [...this.kinds.values()].flatMap(({ levels, stem, places, tints }) => [levels[1], stem].flatMap((of) => {
      if (!of) return [];
      const mesh = new THREE.InstancedMesh(of.geometry, lookOf(of.material as THREE.Material), places.length);
      mesh.name = of === stem ? "Trunk" : "Leaves";
      places.forEach((place, i) => { mesh.setMatrixAt(i, place); });
      if (of !== stem) tints.forEach((tint, i) => { mesh.setColorAt(i, tint); });
      return [mesh];
    }));
  }

  private sorted(roots: readonly THREE.Object3D[]) {
    const covered = new Map<THREE.Mesh, THREE.Material>(), tops = new Map<string, Top>(), lawns = new Map<string, Top[]>();
    const byOwner = new Map<Tuft, Map<string, { readonly bodies: Found[]; readonly scaled: boolean }>>();
    const add = (tuft: Tuft, found: Found, scaled = false) => {
      let owners = byOwner.get(tuft);
      if (!owners) byOwner.set(tuft, (owners = new Map<string, { readonly bodies: Found[]; readonly scaled: boolean }>()));
      const one = owners.get(found.owner);
      if (one) one.bodies.push(found);
      else owners.set(found.owner, { bodies: [found], scaled });
    };
    const lie = (id: string, shape: THREE.BufferGeometry, matrix: THREE.Matrix4) => {
      const key = `${shape.id}@${matrix.elements.join()}`;
      const revision = geometryRevision(shape);
      const prior = tops.get(key) ?? this.tops.get(key);
      const top = prior?.revision === revision ? prior : new Top(revision, matrix);
      tops.set(key, top);
      if (top.empty) return;
      const own = lawns.get(id);
      if (own) own.push(top);
      else lawns.set(id, [top]);
    };
    for (const root of roots) {
      root.updateWorldMatrix(true, true);
      root.traverseVisible((object) => {
        if (!isMesh(object)) return;
        const material = object.material === this.hidden ? this.covered.get(object) : object.material;
        if (!material || Array.isArray(material)) return;
        if (object.userData.imageryUri !== undefined && !material.transparent) lie(PHOTO, object.geometry, object.matrixWorld);
        const tuft = tuftOf(material), top = topped.get(material);
        if (top !== undefined) {
          if (object instanceof SolidBatch) object.solids.forEach((_, piece) => { if (object.getVisibleAt(piece)) lie(top, object.shapeOf(piece), object.worldOf(piece, M)); });
          else if (!isInstancedMesh(object)) lie(top, object.geometry, object.matrixWorld);
        }
        if (!tuft) return;
        if (object instanceof SolidBatch) {
          object.solids.forEach((solid, piece) => {
            if (object.getVisibleAt(piece)) add(tuft, { owner: solid.elementId, shape: object.shapeOf(piece), matrix: object.worldOf(piece, new THREE.Matrix4()) });
          });
        } else if (isInstancedMesh(object)) {
          for (let i = 0; i < object.count; i++) {
            object.getMatrixAt(i, M);
            add(tuft, { owner: `${object.parent?.name ?? ""}:${i}`, shape: object.geometry, matrix: new THREE.Matrix4().multiplyMatrices(object.matrixWorld, M) }, true);
          }
        } else {
          const id: unknown = object.userData.elementId;
          add(tuft, { owner: typeof id === "string" ? id : object.uuid, shape: object.geometry, matrix: object.matrixWorld });
        }
        covered.set(object, material);
      });
    }
    const kinds = new Map<string, Sort>();
    for (const [tuft, owners] of byOwner) {
      for (const [owner, { bodies: found, scaled }] of owners) {
        const [first] = found;
        if (!first) continue;
        const place = standing(first.matrix, scaled), back = N.copy(place).invert();
        const bodies = found.map(({ shape, matrix }) => ({ shape, matrix: new THREE.Matrix4().multiplyMatrices(back, matrix) }));
        const seed = bodies.map(({ shape, matrix }) => `${wordsFor(shape)}@${matrix.elements.map((v) => Math.round(v * 500)).join()}`).join("|");
        const key = `${tuft.material.uuid}|${seed}`;
        const kind = kinds.get(key);
        if (kind) {
          kind.places.push(place);
          kind.owners.push(owner);
        } else kinds.set(key, { seed, tuft, bodies, places: [place], owners: [owner] });
      }
    }
    return { covered, kinds, lawns, tops };
  }

  private drop(mesh: THREE.InstancedMesh): void {
    this.group.remove(mesh);
    mesh.dispose();
  }

  private groundOf(tuft: Tuft, tops: readonly Top[]): Ground {
    const mesh = this.made(standingShape(tuft), tuft.material, MOST_STANDING);
    mesh.name = "tufts:standing";
    mesh.count = 0;
    mesh.setColorAt(0, new THREE.Color(1, 1, 1));
    // It is always about the viewer.
    mesh.frustumCulled = false;
    return { tuft, tops, mesh };
  }

  private made(shape: THREE.BufferGeometry, material: THREE.Material, count: number): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(shape, material, count);
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.raycast = nothing;
    this.group.add(mesh);
    return mesh;
  }

  private kindOf(shapes: TuftShapes, { tuft, places, owners }: Sort, wood: THREE.Material | undefined): Kind {
    const tints = owners.map((owner) => {
      const roll = dice(owner), light = 0.86 + 0.28 * roll(), warm = 0.93 + 0.16 * roll();
      return new THREE.Color(light * warm, light, light / warm);
    });
    const everywhere = (mesh: THREE.InstancedMesh) => {
      places.forEach((place, i) => { mesh.setMatrixAt(i, place); });
      // Around every place, so both still hold when a level draws fewer of them.
      mesh.computeBoundingSphere();
      mesh.computeBoundingBox();
      return mesh;
    };
    const levels = shapes.levels.map((shape, level) => {
      const mesh = everywhere(this.made(shape, tuft.material, places.length));
      tints.forEach((tint, i) => { mesh.setColorAt(i, tint); });
      mesh.name = `tufts:${level}`;
      return mesh;
    });
    const shadow = everywhere(this.made(shapes.levels[places.length > MOST_NEAR[1] ? 2 : 1] ?? new THREE.BufferGeometry(), tuft.material, places.length));
    shadow.name = "tufts:shadow";
    shadow.castShadow = true;
    // It has to look the same to three as the others, or it is another shader.
    tints.forEach((tint, i) => { shadow.setColorAt(i, tint); });
    shadow.onBeforeRender = () => { shadow.count = 0; };
    shadow.onAfterRender = () => { shadow.count = places.length; };
    const stem = shapes.stem && wood ? everywhere(this.made(shapes.stem, wood, places.length)) : null;
    if (stem) {
      stem.name = "tufts:stem";
      stem.castShadow = true;
    }
    const sphere = shapes.levels[0]?.boundingSphere;
    return { shapes, wood, levels, shadow, stem, places, owners, tints, reach: Math.min(7, Math.max(1.2, sphere?.radius ?? 1)) };
  }

  /**
   * Choose a level for every body, by how far it is. Does nothing until the
   * camera has moved a step. True when something changed.
   */
  look(eye: THREE.Vector3): boolean {
    if (this.group.children.length === 0 || this.seenFrom.distanceToSquared(eye) < STEP_M ** 2) return false;
    this.seenFrom.copy(eye);
    for (const { places, tints, levels, reach } of this.kinds.values()) {
      const far = places.map((place, i) => ({ i, away: Math.hypot(place.elements[12] - eye.x, place.elements[13] - eye.y, place.elements[14] - eye.z) }));
      if (places.length > MOST_NEAR[0]) far.sort((a, b) => a.away - b.away);
      const counts = levels.map(() => 0);
      far.forEach(({ i, away }, rank) => {
        const level = away < reach * REACH[0] && rank < MOST_NEAR[0] ? 0 : away < reach * REACH[1] && rank < MOST_NEAR[1] ? 1 : 2;
        const mesh = levels[level], place = places[i], tint = tints[i], at = counts[level] ?? 0;
        if (!mesh || !place || !tint) return;
        mesh.setMatrixAt(at, place);
        mesh.setColorAt(at, tint);
        counts[level] = at + 1;
      });
      levels.forEach((mesh, level) => {
        mesh.count = counts[level] ?? 0;
        mesh.visible = mesh.count > 0;
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      });
    }
    const photo = new Map<number, number>();
    if (this.grounds.size > 0) for (const top of this.photos) top.spotsNear(eye, (_x, y, _z, i, k) => { photo.set(i * 2 ** 26 + k, y); return true; });
    for (const { tuft, tops, mesh } of this.grounds.values()) {
      let n = 0;
      const around = (mesh.boundingBox ??= new THREE.Box3()).makeEmpty();
      const put: SpotReader = (x, y, z, i, k) => {
        const near = 1 - Math.hypot(x - eye.x, y - eye.y, z - eye.z) / STANDING_M;
        if (near <= 0) return true;
        const over = photo.size > 0 ? (photo.get(i * 2 ** 26 + k) ?? -Infinity) - y : -1;
        if (over > 0 && over < PHOTO_OVER_M) return true;
        // They get shorter where they end, so there is no line on the ground.
        const size = Math.min(1, near * 2.2) * (0.7 + 0.6 * spot(i, k, 2));
        M.makeRotationY(spot(i, k, 3) * Math.PI * 2).scale(A.set(1, size, 1)).setPosition(x, y, z);
        mesh.setMatrixAt(n, M);
        around.expandByPoint(A.set(x, y, z));
        mesh.setColorAt(n, TINT.setScalar(0.82 + 0.36 * spot(i, k, 4)));
        return ++n < MOST_STANDING;
      };
      for (const top of tops) if (!top.spotsNear(eye, put)) break;
      if (n > 0) around.expandByScalar(1.3 * Math.max(tuft.width, tuft.height));
      mesh.count = n;
      mesh.visible = n > 0;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
    return true;
  }

  dispose(): void {
    this.sync([]);
    this.hidden.dispose();
    this.group.removeFromParent();
  }
}
