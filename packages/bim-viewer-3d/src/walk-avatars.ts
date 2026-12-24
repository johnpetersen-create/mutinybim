import * as THREE from "three";
import { toCreasedNormals } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { AvatarGait, avatarOf, DEFAULT_AVATAR_EYE_HEIGHT_MM, GROUND_BODY, builtinPartType, builtinPartTypes, partMaterial, partPoser, type MaterialTextureMaps, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { DEFAULT_GAME_WALK_CONFIG, type GameWalkController } from "./game-walk";
import type { PartTypeMesh } from "./native-geometry";
import { paintedGeometry } from "./paint-geometry";
import { ensureBoxUVs } from "./procedural-textures";
import type { Figure, FigureStep } from "./walk-figure";
import type { HandColors } from "./walk-hands";
import { avatar } from "./walk-together";

const MM = 0.001;
/** Faces that meet at less than this read as one curved surface. */
const SMOOTH_RAD = THREE.MathUtils.degToRad(38);
/** However tall the avatar, its wearer sees from under a door head, never through a ceiling. */
const MAX_WEARER_EYE_M = 2;
const TRY_ON_SECONDS = 6;
const TRY_ON_AWAY_M = 3;

/** What drawing worn parts needs from the scene that draws the model. */
export interface WardrobeHost {
  /** The part type with this id, null when the model has none. */
  definition(typeId: string): PartTypeDefinition | null;
  /** Every part type in the model, by id. */
  types(): Iterable<readonly [id: string, definition: PartTypeDefinition]>;
  meshes(definition: PartTypeDefinition): readonly PartTypeMesh[];
  material(mesh: PartTypeMesh): THREE.Material;
  /** Its material's textures, for a painting to be laid on the body. */
  textures?(mesh: PartTypeMesh): MaterialTextureMaps | undefined;
}

/** An avatar to choose: one of the model's part types, or a built-in one. */
export interface AvatarChoice {
  readonly id: string;
  readonly name: string;
}

/** A worn type's buffers, shared by everyone who wears it. */
interface Shapes {
  readonly pieces: readonly { readonly bodyId: string; readonly geometry: THREE.BufferGeometry; readonly material: THREE.Material }[];
  readonly topM: number;
  wearers: number;
}

/** Turns the part's own frame (+x front, +y left, +z up) to a walker's (-z front, -x left, +y up). */
const PART_TO_WALKER = new THREE.Matrix4().makeBasis(new THREE.Vector3(0, 0, -1), new THREE.Vector3(-1, 0, 0), new THREE.Vector3(0, 1, 0));

function drawnGeometry({ mesh }: PartTypeMesh, textures: MaterialTextureMaps | undefined): THREE.BufferGeometry {
  const raw = new THREE.BufferGeometry();
  raw.setAttribute("position", new THREE.BufferAttribute(Float32Array.from(mesh.positions, (v) => v * MM), 3));
  raw.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
  const geometry = paintedGeometry(toCreasedNormals(raw, SMOOTH_RAD), textures, [mesh]);
  ensureBoxUVs(geometry);
  return geometry;
}

/**
 * Part types drawn on people. The buffers of a type are made once, when the
 * first person puts it on, and freed when the last takes it off. After that a
 * frame costs each wearer one matrix per body, whatever the model holds.
 */
export class Wardrobe {
  private readonly shapes = new Map<PartTypeDefinition, Shapes>();

  constructor(private readonly host: WardrobeHost) {}

  /** The type a walker named, from this model or the built-in library, if it is an avatar. */
  wearable(typeId: string | undefined): PartTypeDefinition | null {
    if (typeId === undefined) return null;
    const definition = this.host.definition(typeId) ?? builtinPartType(typeId)?.definition;
    return definition && avatarOf(definition) ? definition : null;
  }

  choices(): AvatarChoice[] {
    // The model's own types come last, so they win over a built-in with the same id.
    const all = new Map([...builtinPartTypes().map(({ id, definition }) => [id, definition] as const), ...this.host.types()]);
    const out: AvatarChoice[] = [];
    for (const [id, definition] of all) {
      if (!avatarOf(definition)) continue;
      const { familyName, typeName } = definition;
      out.push({ id, name: familyName === typeName ? typeName : `${familyName}: ${typeName}` });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  /** The type as a body to wear. Null when it isn't an avatar or can't be drawn yet. */
  figure(definition: PartTypeDefinition): Figure | null {
    const worn = avatarOf(definition);
    if (!worn) return null;
    let shapes = this.shapes.get(definition);
    if (!shapes) {
      const pieces = this.host.meshes(definition).map((mesh) => ({ bodyId: mesh.bodyId, geometry: drawnGeometry(mesh, this.host.textures?.(mesh)), material: this.host.material(mesh), top: mesh.mesh.bounds.max[2] * MM }));
      if (pieces.length === 0) return null;
      this.shapes.set(definition, (shapes = { pieces, topM: Math.max(...pieces.map((p) => p.top)), wearers: 0 }));
    }
    const shared = shapes;
    shared.wearers++;
    return new WornPart(definition, new AvatarGait(definition, worn), shared, () => {
      if (--shared.wearers > 0) return;
      for (const { geometry } of shared.pieces) geometry.dispose();
      this.shapes.delete(definition);
    });
  }
}

class WornPart implements Figure {
  readonly root = new THREE.Group();
  readonly topM: number;
  private readonly bodies = new Map<string, THREE.Mesh[]>();
  private readonly pose: ReturnType<typeof partPoser>;

  constructor(definition: PartTypeDefinition, private readonly gait: AvatarGait, shapes: Shapes, private readonly release: () => void) {
    this.topM = shapes.topM;
    this.pose = partPoser(definition);
    this.root.matrixAutoUpdate = false;
    this.root.matrix.copy(PART_TO_WALKER);
    for (const { bodyId, geometry, material } of shapes.pieces) {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.matrixAutoUpdate = false;
      mesh.raycast = () => {};
      this.root.add(mesh);
      const body = this.bodies.get(bodyId);
      if (body) body.push(mesh);
      else this.bodies.set(bodyId, [mesh]);
    }
  }

  step({ seconds, movedM, pitch, crouched, airborne, reach }: FigureStep): void {
    if (!this.pose) return;
    // Null where a joint would pass its limit: it holds the pose it had.
    const posed = this.pose(this.gait.step({ seconds, movedMm: movedM / MM, crouched, airborne, reach, lookDeg: THREE.MathUtils.radToDeg(pitch) }));
    for (const { id, transform } of posed ?? []) {
      if (id === GROUND_BODY) continue;
      for (const mesh of this.bodies.get(id) ?? []) {
        mesh.matrix.fromArray(transform);
        const { elements } = mesh.matrix;
        elements[12] *= MM;
        elements[13] *= MM;
        elements[14] *= MM;
        mesh.matrixWorldNeedsUpdate = true;
      }
    }
  }

  dispose(): void {
    this.root.removeFromParent();
    this.release();
  }
}

/** What this person wears in a walk: what they chose, how high they see from, and a look at themselves as they put it on. */
export class WalkAvatars {
  readonly wardrobe: Wardrobe;
  readonly group = new THREE.Group();
  private chosen: string | null = null;
  /** What a game dresses them in, over what they chose. */
  private costume: string | null = null;
  private shown: { readonly body: ReturnType<typeof avatar>; left: number } | null = null;

  constructor(host: WardrobeHost) {
    this.wardrobe = new Wardrobe(host);
    this.group.name = "Avatar try-on";
    this.group.visible = false;
  }

  /** What others should draw this person as. Undefined: the default. */
  worn(): string | undefined {
    return [this.costume, this.chosen].find((id): id is string => id !== null && this.wardrobe.wearable(id) !== null);
  }

  wear(typeId: string | null): void {
    this.chosen = typeId;
  }

  /** Dress them for a game; null gives them back what they chose. */
  dress(typeId: string | null): void {
    this.costume = typeId;
  }

  /** The colours of the hands this person sees in front of them. Null, for the default person and an avatar that names none: gloves in the colour others see them in. */
  hands(): HandColors | null {
    const type = this.wardrobe.wearable(this.worn());
    const hands = type && avatarOf(type)?.hands;
    if (!hands) return null;
    const color = (ref: string | undefined) => {
      const of = partMaterial(type, ref)?.color;
      return of === undefined ? null : new THREE.Color(of);
    };
    const hand = color(hands.hand);
    return hand && { hand, sleeve: color(hands.sleeve) ?? hand };
  }

  /** See from the avatar's own eyes. The body that meets walls and stairs stays the walk's. */
  fitEyes(walker: GameWalkController): void {
    const { eyeHeightM, crouchEyeHeightM } = DEFAULT_GAME_WALK_CONFIG;
    const type = this.wardrobe.wearable(this.worn());
    const eye = type ? Math.min(MAX_WEARER_EYE_M, (avatarOf(type)?.eyeHeightMm ?? DEFAULT_AVATAR_EYE_HEIGHT_MM) * MM) : eyeHeightM;
    walker.setEyeHeight(eye, eye * (crouchEyeHeightM / eyeHeightM));
  }

  /** Stand what this person wears in front of them for a few seconds, turning once. */
  tryOn(walker: GameWalkController, name: string): void {
    this.stop();
    const at = walker.pose();
    if (!at) return;
    const { x, y, z, yaw } = at;
    const worn = this.worn();
    const body = avatar({
      id: name, name,
      pose: { x: x - Math.sin(yaw) * TRY_ON_AWAY_M, y, z: z - Math.cos(yaw) * TRY_ON_AWAY_M, yaw: Math.atan2(-Math.sin(yaw), -Math.cos(yaw)), pitch: 0, eyeHeight: DEFAULT_GAME_WALK_CONFIG.eyeHeightM, ...(worn ? { avatar: worn } : {}) },
    }, 0, this.wardrobe);
    this.group.add(body.root);
    this.shown = { body, left: TRY_ON_SECONDS };
  }

  /** True while there is something of it to draw. */
  step(seconds: number, camera: THREE.Camera): boolean {
    const { shown } = this;
    if (!shown) return false;
    shown.left -= seconds;
    if (shown.left <= 0) {
      this.stop();
      return true;
    }
    const { target } = shown.body;
    const yaw = target.yaw + (seconds / TRY_ON_SECONDS) * 2 * Math.PI;
    shown.body.target = { ...target, yaw: Math.atan2(Math.sin(yaw), Math.cos(yaw)) };
    shown.body.step(seconds, camera);
    return true;
  }

  stop(): void {
    this.shown?.body.dispose();
    this.shown = null;
  }
}
