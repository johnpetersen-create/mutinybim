// SPDX-License-Identifier: Apache-2.0
import * as THREE from "three";

type Piece = THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;

/** Lights a material by the sun the model has (`SunCsmController.setupMaterial`). */
type Lit = (material: THREE.Material) => void;

/**
 * One of the two standard finishes, with each person's colour supplied by the instance.
 * The hook is the class's own, so it still runs once the sun's cascades set theirs on the material.
 */
class CrowdFinish extends THREE.MeshStandardMaterial {
  override onBeforeCompile(shader: THREE.WebGLProgramParametersWithUniforms): void {
    // Turning a limb under a height-scaled root shears its frame. Three's usual
    // per-column correction assumes orthogonal axes. Use the full normal matrix.
    shader.vertexShader = shader.vertexShader.replace("#include <defaultnormal_vertex>", `
      vec3 transformedNormal = normalMatrix * (transpose(inverse(mat3(instanceMatrix))) * objectNormal);
    `);
  }

  override customProgramCacheKey(): string {
    return "walk-crowd";
  }
}

function finishOf(source: THREE.MeshStandardMaterial): CrowdFinish {
  const material = new CrowdFinish().copy(source);
  material.color.set(0xffffff);
  return material;
}

const local = new THREE.Matrix4();
const place = new THREE.Matrix4();

function shown(piece: THREE.Object3D): boolean {
  for (let at: THREE.Object3D | null = piece; at; at = at.parent) if (!at.visible) return false;
  return true;
}

/** One shape in one finish, e.g. all the gloves on both hands. */
class BodyDraw extends THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> {
  constructor(geometry: THREE.BufferGeometry, material: THREE.MeshStandardMaterial, readonly tinted: boolean, readonly pieces = new Set<Piece>()) {
    super(geometry, material, Math.max(4, THREE.MathUtils.ceilPowerOfTwo(pieces.size)));
    this.count = 0;
    this.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    if (tinted) {
      this.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(this.instanceMatrix.count * 3), 3);
      this.instanceColor.setUsage(THREE.DynamicDrawUsage);
    }
    this.raycast = () => {};
  }

  // Three asks after the joints' world matrices are ready, before uploading
  // instance attributes. Use its actual frustum and the same test as each mesh.
  override intersectsFrustum(frustum: THREE.Frustum | THREE.FrustumArray): boolean {
    this.count = 0;
    for (const piece of this.pieces) {
      if (!shown(piece) || !piece.intersectsFrustum(frustum)) continue;
      if (this.count === 0) {
        // Keep the large site offset in double precision until model-view multiplication.
        this.position.setFromMatrixPosition(piece.matrixWorld);
        if (this.parent) this.position.applyMatrix4(local.copy(this.parent.matrixWorld).invert());
        this.position.round();
        this.updateMatrixWorld(true);
        local.copy(this.matrixWorld).invert();
      }
      this.setMatrixAt(this.count, place.multiplyMatrices(local, piece.matrixWorld));
      if (this.tinted) this.setColorAt(this.count, piece.material.color);
      this.count++;
    }
    if (!this.count) return false;
    this.instanceMatrix.needsUpdate = true;
    if (this.instanceColor) this.instanceColor.needsUpdate = true;
    this.computeBoundingSphere();
    return true;
  }
}

/**
 * The shadows of one shape, for those near enough to cast one. Apart from what is
 * drawn: three uploads a mesh's instances once a frame, and the sun can see someone
 * the camera can't. Drawn into shadow maps only.
 */
class BodyShadow extends THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> {
  private casting = 0;

  constructor(geometry: THREE.BufferGeometry, material: THREE.MeshStandardMaterial, room: number) {
    super(geometry, material, Math.max(4, THREE.MathUtils.ceilPowerOfTwo(room)));
    this.count = 0;
    this.castShadow = true;
    this.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.raycast = () => {};
    // No instances, so no draw, in the picture itself.
    this.onBeforeRender = () => { this.count = 0; };
    this.onAfterRender = () => { this.count = this.casting; };
  }

  /** Once the pieces are where this frame has them. */
  fill(casters: readonly Piece[]): void {
    this.count = this.casting = casters.length;
    const [first] = casters;
    this.visible = first !== undefined;
    if (!first) return;
    this.position.setFromMatrixPosition(first.matrixWorld);
    if (this.parent) this.position.applyMatrix4(local.copy(this.parent.matrixWorld).invert());
    this.position.round();
    this.updateMatrixWorld(true);
    local.copy(this.matrixWorld).invert();
    casters.forEach((piece, i) => this.setMatrixAt(i, place.multiplyMatrices(local, piece.matrixWorld)));
    this.instanceMatrix.needsUpdate = true;
    this.computeBoundingSphere();
  }
}

/** The peer roots stay first. Only a live walk draws the default bodies together. */
export class WalkCrowd extends THREE.Group {
  /** Set by the viewer before the first person arrives. Only the default body uses this. */
  softwareGpu = false;
  private readonly bodies = new THREE.Group();
  private readonly shapes = new Map<THREE.BufferGeometry, BodyDraw>();
  private readonly shadows = new Map<THREE.BufferGeometry, BodyShadow>();
  private readonly finishes = new Map<number, CrowdFinish>();

  addPeer(root: THREE.Object3D): void {
    this.bodies.removeFromParent();
    this.add(root);
  }

  /** Stand the bodies in the sun as the model does. Null: no sun follows people. Who casts a shadow is said on their pieces. */
  light(lit: Lit | null): void {
    for (const finish of this.finishes.values()) lit?.(finish);
    for (const draw of this.shapes.values()) draw.receiveShadow = lit !== null;
  }

  private dropShadow(geometry: THREE.BufferGeometry): void {
    const shadow = this.shadows.get(geometry);
    shadow?.removeFromParent();
    shadow?.dispose();
    this.shadows.delete(geometry);
  }

  /** Keep the original meshes for joint positions, colours and bounds, off the drawing layers. */
  join(pieces: readonly Piece[], own: THREE.MeshStandardMaterial): () => void {
    for (const piece of pieces) {
      const { geometry, material } = piece;
      let draw = this.shapes.get(geometry);
      if (!draw) {
        const finish = this.finishes.get(material.roughness) ?? finishOf(material);
        this.finishes.set(material.roughness, finish);
        draw = new BodyDraw(geometry, finish, material === own);
        this.shapes.set(geometry, draw);
        this.bodies.add(draw);
      }
      draw.pieces.add(piece);
      piece.layers.disableAll();
    }
    return () => {
      for (const piece of pieces) {
        const draw = this.shapes.get(piece.geometry);
        if (!draw || !draw.pieces.delete(piece) || draw.pieces.size) continue;
        draw.removeFromParent();
        draw.dispose();
        this.shapes.delete(piece.geometry);
        this.dropShadow(piece.geometry);
      }
      if (this.shapes.size) return;
      this.bodies.removeFromParent();
      for (const material of this.finishes.values()) material.dispose();
      this.finishes.clear();
    };
  }

  override updateMatrixWorld(force?: boolean): void {
    if (this.visible && this.shapes.size) {
      if (!this.bodies.parent) this.add(this.bodies);
      // Resize once per shape for all arrivals and departures since the last picture.
      for (const [geometry, draw] of this.shapes) {
        const { count } = draw.instanceMatrix;
        const { size } = draw.pieces;
        if (size <= count && (count <= 4 || size > count / 4)) continue;
        const next = new BodyDraw(geometry, draw.material, draw.tinted, draw.pieces);
        next.receiveShadow = draw.receiveShadow;
        this.shapes.set(geometry, next);
        draw.removeFromParent();
        draw.dispose();
        this.bodies.add(next);
      }
    }
    super.updateMatrixWorld(force);
    if (this.visible) this.castShadows();
  }

  private castShadows(): void {
    for (const [geometry, draw] of this.shapes) {
      const casters = [...draw.pieces].filter((piece) => piece.castShadow && shown(piece));
      let shadow = this.shadows.get(geometry);
      if (shadow && (!casters.length || casters.length > shadow.instanceMatrix.count)) {
        this.dropShadow(geometry);
        shadow = undefined;
      }
      if (!casters.length) continue;
      if (!shadow) {
        shadow = new BodyShadow(geometry, draw.material, casters.length);
        this.shadows.set(geometry, shadow);
        this.bodies.add(shadow);
      }
      shadow.fill(casters);
    }
  }
}
