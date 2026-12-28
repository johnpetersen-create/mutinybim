import type { DriveFloor, ModelState, ResolvedBody } from "@permitzip/bim-kernel";
import * as THREE from "three";

type Point = readonly [x: number, y: number, z: number];

/** A picture laid along one straight body of a part: `columns` along it and `rows` up its depth, the first and last on its very ends and faces. */
export interface BodyPaint {
  readonly bodyId: string;
  /** The middle of its foot, mm in the part's frame as drawn. */
  readonly from: Point;
  /** Unit vectors, from its foot to its tip and from its lower face to its upper. */
  readonly along: Point;
  readonly up: Point;
  readonly lengthMm: number;
  readonly depthMm: number;
  readonly columns: number;
  readonly rows: number;
  /** sRGB and opacity, column by column along each row, the lowest row first. */
  readonly rgba: Uint8Array;
}

export interface DrivePainter {
  readonly bodies: readonly BodyPaint[];
  /** The part's joints have moved: draw the pictures again. False leaves it as the model has it. `level` is false on a slope. */
  update(posed: readonly ResolvedBody[], level: boolean): boolean;
  /** Nobody drives it any more, or the model has changed. */
  end(): void;
}

/** Colors a part while someone here drives it. A host gives the viewer one (`setDrivePaint`). Null leaves the part as it is. */
export type DrivePaint = (model: ModelState, partId: string) => DrivePainter | null;

/** The driven part's own drawing. */
export interface PaintedPart {
  readonly part: { readonly id: string };
  /** Its bodies as they are posed now. */
  readonly posed: readonly ResolvedBody[];
  /** What draws one of its bodies, without what only goes along with it. */
  meshesOf(bodyId: string): readonly THREE.Mesh[];
  /** From a mesh's own points to the part's frame as drawn, millimetres. */
  readonly toDrawn: THREE.Matrix4;
}

const LEVEL_MM = 1;
/** How much of a color is its own light, which reads in the shade, and how much is lit, which keeps the shape. Together they stay near the color in the key. */
const OWN_LIGHT = 0.6;
const LIT = 0x8c8c8c;

const middleOf = (index: number, count: number) => (index + 0.5) / count;

/** Where each point of a mesh is in the picture. The first and last pixels' middles are on the body's ends and faces, so nothing is cut off. */
function lay(geometry: THREE.BufferGeometry, toDrawn: THREE.Matrix4, { from, along, up, lengthMm, depthMm, columns, rows }: BodyPaint): void {
  const position = geometry.getAttribute("position");
  const uv = new Float32Array(position.count * 2);
  const [foot, ahead, above, at] = [new THREE.Vector3(...from), new THREE.Vector3(...along), new THREE.Vector3(...up), new THREE.Vector3()];
  const share = (mm: number, of: number) => THREE.MathUtils.clamp(mm / of, 0, 1);
  for (let i = 0; i < position.count; i++) {
    at.fromBufferAttribute(position, i).applyMatrix4(toDrawn).sub(foot);
    uv[i * 2] = middleOf(share(at.dot(ahead), lengthMm) * (columns - 1), columns);
    uv[i * 2 + 1] = middleOf(share(at.dot(above) + depthMm / 2, depthMm) * (rows - 1), rows);
  }
  geometry.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
}

/** One mesh under its picture, with the steel it had kept beside it. */
class Coat {
  private readonly steel: Pick<THREE.Mesh, "geometry" | "material">;
  private readonly painted: { readonly geometry: THREE.BufferGeometry; readonly material: THREE.MeshStandardMaterial };

  constructor(private readonly mesh: THREE.Mesh, steel: THREE.MeshStandardMaterial, toDrawn: THREE.Matrix4, body: BodyPaint, picture: THREE.Texture) {
    this.steel = { geometry: mesh.geometry, material: mesh.material };
    // The viewer shares one material between everything of a color, so this is always a copy.
    this.painted = { geometry: mesh.geometry.clone(), material: steel.clone() };
    const { geometry, material } = this.painted;
    lay(geometry, toDrawn, body);
    material.color.set(LIT);
    material.emissive.set(0xffffff);
    // Matt and out of the tone curve: a highlight or a wash would read as another stress.
    Object.assign(material, { map: picture, emissiveMap: picture, emissiveIntensity: OWN_LIGHT, toneMapped: false, metalness: 0, roughness: 0.85, clearcoat: 0, envMapIntensity: 0.3, normalMap: null, bumpMap: null, roughnessMap: null, metalnessMap: null, aoMap: null });
  }

  show(on: boolean): void {
    const { geometry, material } = on ? this.painted : this.steel;
    this.mesh.geometry = geometry;
    this.mesh.material = material;
  }

  dispose(): void {
    this.show(false);
    this.painted.geometry.dispose();
    this.painted.material.dispose();
  }
}

interface Painted {
  readonly part: PaintedPart;
  readonly painter: DrivePainter | null;
  readonly coats: readonly Coat[];
  readonly pictures: readonly THREE.DataTexture[];
  posed: readonly ResolvedBody[] | null;
  level: boolean;
}

const sameMove = (a: ResolvedBody, b: ResolvedBody | undefined) => a.id === b?.id && a.transform.every((n, i) => n === b.transform[i]);

/** The color on what someone drives. It costs nothing while no joint moves, and the steel is never written to. */
export class WalkPaint {
  private paint: ((partId: string) => DrivePainter | null) | null = null;
  private on: Painted | null = null;

  /** Who does the painting from now on. */
  use(paint: ((partId: string) => DrivePainter | null) | null): void {
    this.drop();
    this.paint = paint;
  }

  /** Keep up with the part being driven and the floor under it, null for none. It is the same object until the part is drawn again. True when its colors changed. */
  follow(part: PaintedPart | null, floor: DriveFloor = { backMm: 0, frontMm: 0 }): boolean {
    const was = this.on !== null && this.on.part !== part;
    if (was) this.drop();
    if (!part || !this.paint) return was;
    this.on ??= this.start(part, this.paint);
    const { painter, posed, level } = this.on;
    if (!painter) return was;
    const now = part.posed;
    const flat = Math.abs(floor.frontMm - floor.backMm) <= LEVEL_MM;
    if (flat === level && posed && (posed === now || (posed.length === now.length && posed.every((body, i) => sameMove(body, now[i]))))) return was;
    this.on.posed = now;
    this.on.level = flat;
    const colored = painter.update(now, flat);
    if (colored) for (const picture of this.on.pictures) picture.needsUpdate = true;
    for (const coat of this.on.coats) coat.show(colored);
    return true;
  }

  /** Put the steel back. Call it before the part's drawing goes. */
  drop(): void {
    const { on } = this;
    this.on = null;
    for (const thing of [...on?.coats ?? [], ...on?.pictures ?? []]) thing.dispose();
    on?.painter?.end();
  }

  private start(part: PaintedPart, paint: (partId: string) => DrivePainter | null): Painted {
    const painter = paint(part.part.id);
    const pictures: THREE.DataTexture[] = [];
    const coats = (painter?.bodies ?? []).flatMap((body) => {
      const picture = new THREE.DataTexture(body.rgba, body.columns, body.rows);
      picture.colorSpace = THREE.SRGBColorSpace;
      picture.magFilter = picture.minFilter = THREE.LinearFilter;
      pictures.push(picture);
      return part.meshesOf(body.bodyId).flatMap((mesh) => {
        const { material } = mesh;
        return material instanceof THREE.MeshStandardMaterial ? [new Coat(mesh, material, part.toDrawn, body, picture)] : [];
      });
    });
    return { part, painter, coats, pictures, posed: null, level: true };
  }
}
