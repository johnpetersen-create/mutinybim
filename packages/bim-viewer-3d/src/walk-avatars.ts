import * as THREE from "three";
import { toCreasedNormals } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { AvatarFooting, AvatarGait, AvatarReach, avatarOf, avatarSteps, DEFAULT_AVATAR_EYE_HEIGHT_MM, GROUND_BODY, lookFor, builtinPartType, builtinPartTypes, materialOf, partMaterial, partPoser, type AvatarHands, type BodyPoints, type GroundTouch, type HeldPoint, type HeldPoints, type MaterialTextureMaps, type PartAvatar, type PartTypeDefinition, type Steps } from "@permitzip/bim-kernel";
import { getDeviceBudgets } from "./device-profile";
import { frameShare, within } from "./frame-time";
import { DEFAULT_GAME_WALK_CONFIG, type GameWalkController } from "./game-walk";
import type { PartTypeMesh, PartTypeSkin } from "./native-geometry";
import { paintedGeometry } from "./paint-geometry";
import { ensureBoxUVs } from "./procedural-textures";
import { SkinShapes, type SkinFinish, type WornSkins } from "./skin-meshes";
import type { Figure, FigureStep } from "./walk-figure";
import { FootShadows, GONE_M as FOOT_SHADOW_REACH_M, spreadOf, type Spread } from "./walk-foot-shadows";
import type { HandColors } from "./walk-hands";
import { avatar } from "./walk-together";

const MM = 0.001;
/** Faces that meet at less than this read as one curved surface. */
const SMOOTH_RAD = THREE.MathUtils.degToRad(38);
/** However tall the avatar, its wearer sees from under a door head, never through a ceiling. */
const MAX_WEARER_EYE_M = 2;
/** A point goes with a body it follows at least this much. */
const WITH_IT = 0.75;
const TRY_ON_SECONDS = 6;
const TRY_ON_AWAY_M = 3;

/**
 * People a host offers to whoever walks, which the model doesn't have
 * (`FigureList.everyday`). Nothing of them is read before a walk begins, and
 * a figure only when somebody here is seen as them.
 */
export interface OfferedLooks {
  /** A walk began: read whom there are. */
  begin(): void;
  /** Who people who chose nobody look like. Null until that is known. */
  everyday(): readonly string[] | null;
  choices(): readonly AvatarChoice[];
  /** Whether the host offers this one. Null while it is being asked. */
  has(typeId: string): boolean | null;
  /** This one once it can be drawn. The first ask has it read. */
  figure(typeId: string): PartTypeDefinition | null;
  /** The hands whoever is this one sees of themselves, which are known before its figure is. Null: it names none. */
  hands?(typeId: string): AvatarHands | null;
  /** Whether its figure is still being read. */
  awaits(typeId: string): boolean;
  /** The model id its files are held under, null for a type that isn't one of these. */
  filesOf(definition: PartTypeDefinition): string | null;
  /** Told when any of these answers changes. */
  onChange(listener: () => void): () => void;
}

/** Chosen by someone who wants to be the plain person, not one of those everyone starts as. No part type can have this id: an id is never empty. */
export const PLAIN_PERSON = "";

/** What drawing worn parts needs from the scene that draws the model. */
export interface WardrobeHost {
  /** The part type with this id, null when the model has none. */
  definition(typeId: string): PartTypeDefinition | null;
  /** Every part type in the model, by id. */
  types(): Iterable<readonly [id: string, definition: PartTypeDefinition]>;
  meshes(definition: PartTypeDefinition): readonly PartTypeMesh[];
  skins(definition: PartTypeDefinition): readonly PartTypeSkin[];
  /** What `skins` builds, in small steps, so nobody's picture stops while a new type is made. */
  skinSteps?(definition: PartTypeDefinition): Steps<void> | null;
  material(of: SkinFinish): THREE.Material;
  /** Its material's textures, for a painting to be laid on it. */
  textures?(of: SkinFinish): MaterialTextureMaps | undefined;
  /** The height of the floor at most this far under a point, null for none. */
  floorUnder?(at: Readonly<THREE.Vector3>, reachM: number): number | null;
  /** The people the host offers beside those. */
  offered?(): OfferedLooks | undefined;
}

/** An avatar to choose: one of the model's part types, or a built-in one. */
export interface AvatarChoice {
  readonly id: string;
  readonly name: string;
}

/** A worn type's buffers, shared by everyone who wears it. */
interface Shapes {
  readonly pieces: readonly { readonly bodyId: string; readonly geometry: THREE.BufferGeometry; readonly material: THREE.Material }[];
  readonly skins: SkinShapes | null;
  readonly topM: number;
  readonly spread: Spread;
  readonly footing: AvatarFooting;
  /** Its joints, read once. */
  readonly pose: ReturnType<typeof partPoser>;
}

/** A type somebody wears or waits for. */
interface Kept {
  /** Everyone who wears it, and everyone who waits to. It goes with the last of them, made or not. */
  claims: number;
  /** What is left to make of it, null when there is nothing. */
  steps: Steps<Shapes | null> | null;
  /** Null until it is made, and when it can't be drawn yet: the geometry engine or one of its files hasn't loaded. */
  shapes: Shapes | null;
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
 * first person puts it on, a little in each frame, and freed when the last
 * takes it off. After that a frame costs each wearer one matrix per body,
 * whatever the model holds.
 */
export class Wardrobe {
  /** The one asked for first at the front. */
  private readonly kept = new Map<PartTypeDefinition, Kept>();
  /** Types that can't be made. Nobody tries one again until it is changed, which makes it another definition. */
  private readonly broken = new WeakSet<PartTypeDefinition>();
  /** How many figures it has made: each breathes and blinks in its own time. */
  private dressed = 0;

  /** The patches under everyone in the walk. */
  readonly shadows = new FootShadows();

  constructor(private readonly host: WardrobeHost) {}

  /** The height of the floor under someone who isn't standing on it. */
  floorUnder(at: Readonly<THREE.Vector3>): number | null {
    return this.host.floorUnder?.(at, FOOT_SHADOW_REACH_M) ?? null;
  }

  /** The type a walker named, from this model, the built-in library or the host's people, if it is an avatar and can be drawn here. */
  wearable(typeId: string | undefined): PartTypeDefinition | null {
    // The plain person is no part type, so nobody is asked for it.
    if (typeId === undefined || typeId === PLAIN_PERSON) return null;
    const definition = this.host.definition(typeId) ?? builtinPartType(typeId)?.definition;
    if (definition) return avatarOf(definition) ? definition : null;
    // Their files and pictures are more than a machine without a real graphics card has room for.
    return getDeviceBudgets().realPictures ? this.host.offered?.()?.figure(typeId) ?? null : null;
  }

  /** The hands of someone who wears this. Asks for no figure: a host's people come with what their hands are like. Null for plain gloves, also where this machine draws them plain. */
  handsOf(typeId: string | undefined): HandColors | null {
    if (typeId === undefined || typeId === PLAIN_PERSON || this.plainHere(typeId)) return null;
    const definition = this.host.definition(typeId) ?? builtinPartType(typeId)?.definition;
    const hands = definition ? avatarOf(definition)?.hands : this.host.offered?.()?.hands?.(typeId);
    const color = (ref: string | undefined) => {
      const of = (definition ? partMaterial(definition, ref) : materialOf(ref))?.color;
      return of === undefined ? undefined : new THREE.Color(of);
    };
    const hand = color(hands?.hand);
    if (!hands || !hand) return null;
    const sleeve = color(hands.sleeve);
    return { hand, ...(sleeve ? { sleeve } : {}), ...(hands.finish === "skin" ? { bare: true } : {}) };
  }

  /** Whether there is such an avatar, for others if not here. Null while the host is being asked. */
  known(typeId: string): boolean | null {
    const definition = this.host.definition(typeId) ?? builtinPartType(typeId)?.definition;
    if (definition) return avatarOf(definition) !== null;
    const offered = this.host.offered?.();
    return offered ? offered.has(typeId) : false;
  }

  /** Who this person is when they chose nobody. Undefined: the plain person, also while it isn't known yet. */
  everyday(personId: string, looks = this.host.offered?.()?.everyday()): string | undefined {
    if (!looks) return undefined;
    const known = looks.map((id) => this.known(id));
    // Settled once, so nobody changes twice.
    if (known.includes(null)) return undefined;
    return lookFor(personId, looks.filter((_, i) => known[i]));
  }

  choices(): AvatarChoice[] {
    // The model's own types come last, so they win over another with the same id.
    const all = new Map([...builtinPartTypes().map(({ id, definition }) => [id, definition] as const), ...this.host.types()]);
    const out: AvatarChoice[] = [...this.host.offered?.()?.choices() ?? []].filter(({ id }) => !all.has(id));
    for (const [id, definition] of all) {
      if (!avatarOf(definition)) continue;
      const { familyName, typeName } = definition;
      out.push({ id, name: familyName === typeName ? typeName : `${familyName}: ${typeName}` });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Whether this machine draws the plain person for one others see in full. */
  plainHere(typeId: string): boolean {
    return !getDeviceBudgets().realPictures && !this.host.definition(typeId) && !builtinPartType(typeId);
  }

  /** Whether the host is still sending this one. */
  awaits(typeId: string): boolean {
    return getDeviceBudgets().realPictures && this.host.offered?.()?.awaits(typeId) === true;
  }

  /** Whether a type somebody wants to wear is still being made. */
  get busy(): boolean {
    for (const { steps } of this.kept.values()) if (steps) return true;
    return false;
  }

  /** Go on making what somebody wants to wear, for as long as `more` says there is time. Call it once a frame. */
  step(more: () => boolean): void {
    for (const [definition, one] of this.kept) {
      while (one.steps) {
        if (!more()) return;
        try {
          const { done, value } = one.steps.next();
          if (!done) continue;
          one.shapes = value;
        } catch (err) {
          // A throw here would end the page's frames, and the walk with them.
          this.broken.add(definition);
          console.error(`[ModelViewer3D] "${definition.familyName}: ${definition.typeName}" can't be worn, so whoever chose it stays as they were`, err);
        }
        one.steps = null;
      }
    }
  }

  /** Ask for a type to be made and kept. Call what it gives back once, when it is no longer wanted. */
  claim(definition: PartTypeDefinition): () => void {
    const kept = this.kept.get(definition) ?? { claims: 0, steps: null, shapes: null };
    this.kept.set(definition, kept);
    kept.claims++;
    this.make(definition, kept);
    return () => {
      if (--kept.claims > 0) return;
      this.kept.delete(definition);
      for (const { geometry } of kept.shapes?.pieces ?? []) geometry.dispose();
      kept.shapes?.skins?.dispose();
    };
  }

  private make(definition: PartTypeDefinition, kept: Kept): void {
    const worn = avatarOf(definition);
    if (worn && !kept.shapes && !this.broken.has(definition)) kept.steps ??= this.made(definition, worn);
  }

  /** A claimed type as a body to wear, which keeps it as long as it is worn. Null when it isn't an avatar, and while `step` is still making it: ask again. */
  figure(definition: PartTypeDefinition): Figure | null {
    const worn = avatarOf(definition);
    const kept = this.kept.get(definition);
    if (!worn || !kept) return null;
    const { shapes } = kept;
    if (!shapes) {
      this.make(definition, kept);
      return null;
    }
    return new WornPart(new AvatarGait(definition, worn, this.dressed++), shapes.pose && new AvatarReach(definition, worn, shapes.pose), shapes, this.claim(definition));
  }

  /** Null when it can't be drawn yet: the geometry engine or one of its files hasn't loaded. */
  private *made(definition: PartTypeDefinition, worn: PartAvatar): Steps<Shapes | null> {
    const building = this.host.skinSteps?.(definition);
    if (building) yield* building;
    const pieces = [];
    const points: BodyPoints[] = [];
    for (const mesh of this.host.meshes(definition)) {
      yield;
      points.push({ body: mesh.bodyId, positions: mesh.mesh.positions });
      pieces.push({ bodyId: mesh.bodyId, geometry: drawnGeometry(mesh, this.host.textures?.(mesh)), material: this.host.material(mesh), top: mesh.mesh.bounds.max[2] * MM });
    }
    yield;
    const drawn = this.host.skins(definition);
    if (pieces.length + drawn.length === 0) return null;
    const skins = drawn.length > 0 ? new SkinShapes(drawn, (of) => this.host.material(of), (of) => this.host.textures?.(of)) : null;
    if (skins) yield* skins.steps();
    yield* avatarSteps(definition, worn);
    points.push(...drawn.flatMap(bodyPoints));
    yield;
    const footing = yield* AvatarFooting.steps(points);
    const spread = spreadOf(groundPoints(points));
    return { pieces, skins, spread, footing, topM: Math.max(skins?.topM ?? 0, ...pieces.map((p) => p.top)), pose: partPoser(definition) };
  }
}

/** The points of a skin that go with one of its bodies, or near enough. */
function bodyPoints({ bodies, levels }: PartTypeSkin): BodyPoints[] {
  const surface = levels.at(-1);
  if (!surface) return [];
  const each = bodies.map((): number[] => []);
  const { positions, bodyIndex, bodyWeight } = surface;
  const most = bodyIndex.length / (positions.length / 3);
  for (let v = 0; v < positions.length / 3; v++) {
    for (let i = v * most; i < (v + 1) * most; i++) {
      if ((bodyWeight[i] ?? 0) >= WITH_IT) each[bodyIndex[i] ?? 0]?.push(positions[v * 3] ?? 0, positions[v * 3 + 1] ?? 0, positions[v * 3 + 2] ?? 0);
    }
  }
  return bodies.flatMap((body, i) => {
    const of = each[i];
    return of?.length ? [{ body, positions: of }] : [];
  });
}

/** Some of these points over the ground, x and z in a walker's frame, metres: enough to say how far they spread. */
function* groundPoints(points: readonly BodyPoints[]): Generator<readonly [x: number, z: number]> {
  const all = points.reduce((sum, { positions }) => sum + positions.length / 3, 0);
  const every = Math.ceil(all / 2000) * 3;
  for (const { positions } of points) for (let i = 0; i < positions.length; i += every) yield [-(positions[i + 1] ?? 0) * MM, -(positions[i] ?? 0) * MM];
}

/** Past this nobody sees a chest rise or an eye close, so a figure that stands still costs a frame nothing. */
const SMALL_MOVES_M = 12;
/** How fast a figure comes to stand on the ground, or leaves it, per second. */
const SETTLE_RATE = 10;
const NOTHING: HeldPoints = {};
const toPart = new THREE.Matrix4();
const point = new THREE.Vector3();
const out = new THREE.Vector3();

class WornPart implements Figure {
  readonly root = new THREE.Group();
  readonly topM: number;
  readonly spread: Spread;
  touches: readonly GroundTouch[] = [];
  private readonly footing: AvatarFooting;
  /** 1 while it stands or walks, 0 while it flies, climbs or sits. */
  private grounded = 1;
  private readonly bodies = new Map<string, THREE.Mesh[]>();
  private readonly skins: WornSkins | null;
  private readonly turned = new THREE.Matrix4();
  private yaw: number | null = null;
  private liftM = 0;

  constructor(private readonly gait: AvatarGait, private readonly reach: AvatarReach | null, shapes: Shapes, private readonly release: () => void) {
    this.topM = shapes.topM;
    this.spread = shapes.spread;
    this.footing = shapes.footing;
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
    this.skins = shapes.skins?.worn() ?? null;
    if (this.skins) this.root.add(this.skins.root);
  }

  step({ seconds, movedM, pitch, yaw, crouched, airborne, seated, reach, holds, climb, awayM = 0 }: FigureStep): void {
    if (!this.reach) return;
    const turn = yaw === undefined || this.yaw === null ? 0 : yaw - this.yaw;
    this.yaw = yaw ?? null;
    const values = this.gait.step({ seconds, movedMm: movedM / MM, crouched, airborne, climbedMm: climb && climb.risenM / MM, seated, reach, lookDeg: THREE.MathUtils.radToDeg(pitch), turnedDeg: THREE.MathUtils.radToDeg(Math.atan2(Math.sin(turn), Math.cos(turn))), far: awayM > SMALL_MOVES_M });
    const held = this.heldNow(holds);
    const stands = Number(!airborne && !climb && !seated);
    const settling = this.grounded !== stands;
    this.grounded += (stands - this.grounded) * (1 - Math.exp(-SETTLE_RATE * seconds));
    if (Math.abs(stands - this.grounded) < 1e-3) this.grounded = stands;
    if (!settling && !this.gait.moving && this.reach.resting(held)) return;
    // Its root turns with the look; the body follows it.
    this.root.matrix.multiplyMatrices(this.turned.makeRotationY(-THREE.MathUtils.degToRad(this.gait.behindDeg)), PART_TO_WALKER);
    this.root.matrixWorldNeedsUpdate = true;
    // Null where a joint would pass its limit: it holds the pose it had.
    const posed = this.reach.step(values, held, seconds);
    if (posed) {
      this.skins?.place(posed);
      const lift = this.footing.lift(posed);
      this.liftM = this.grounded * lift * MM;
      this.touches = this.grounded < 1 ? [] : this.footing.touches(posed, lift).map((touch) => this.underRoot(touch));
    }
    // Whatever it stands on stays on the ground, whoever made its poses.
    this.root.matrix.elements[13] = this.liftM;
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

  /** From the part's frame, millimetres, to the one its root is in, metres. */
  private underRoot({ x, y, long, wide, turn, firm }: GroundTouch): GroundTouch {
    point.set(x * MM, y * MM, 0).applyMatrix4(this.root.matrix);
    out.set(Math.cos(turn), Math.sin(turn), 0).transformDirection(this.root.matrix);
    return { x: point.x, y: point.z, long: long * MM, wide: wide * MM, turn: Math.atan2(out.z, out.x), firm };
  }

  /** What the hands hold, in the part's own frame. */
  private heldNow(holds: FigureStep["holds"]): HeldPoints {
    const [left, right] = holds ?? [];
    if (!left && !right) return NOTHING;
    this.root.updateWorldMatrix(true, false);
    toPart.copy(this.root.matrixWorld).invert();
    const one = (hold: typeof left): HeldPoint | undefined => {
      if (!hold) return undefined;
      point.copy(hold.at).applyMatrix4(toPart).divideScalar(MM);
      out.copy(hold.out).transformDirection(toPart);
      return { at: point.toArray(), out: out.toArray() };
    };
    const [l, r] = [one(left), one(right)];
    return { ...(l ? { left: l } : {}), ...(r ? { right: r } : {}) };
  }

  dispose(): void {
    this.root.removeFromParent();
    this.skins?.dispose();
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
  private self = "";
  /** Who the view says people are who chose nobody. Undefined: the host's own. */
  private looks: readonly string[] | undefined;
  private shown: { readonly body: ReturnType<typeof avatar>; left: number } | null = null;

  constructor(host: WardrobeHost) {
    this.wardrobe = new Wardrobe(host);
    this.group.name = "Avatar try-on";
    this.group.add(this.wardrobe.shadows.group);
    this.group.visible = false;
  }

  /** What others should draw this person as. Undefined: the plain person. Also one that can't be drawn on this machine: others may. */
  worn(): string | undefined {
    const picked = this.picked();
    return picked === PLAIN_PERSON ? undefined : picked ?? this.given();
  }

  /** Who the walk makes them when they choose nobody. Undefined: the plain person. */
  private given(): string | undefined {
    return this.wardrobe.everyday(this.self, this.looks);
  }

  /** Who there is to choose. The plain person is one of them where nobody is it without choosing. */
  choices(): AvatarChoice[] {
    return [...this.given() === undefined ? [] : [{ id: PLAIN_PERSON, name: "Plain person" }], ...this.wardrobe.choices()];
  }

  /** What a game or they themselves put on them. */
  private picked(): string | undefined {
    return [this.costume, this.chosen].find((id): id is string => id !== null && (id === PLAIN_PERSON || this.wardrobe.known(id) === true));
  }

  wear(typeId: string | null): void {
    this.chosen = typeId;
  }

  /** Who walks here, and who the view says people are who chose nobody. */
  who(personId: string): void {
    this.self = personId;
  }

  viewWears(looks: readonly string[] | undefined): void {
    this.looks = looks;
  }

  /** Dress them for a game; null gives them back what they chose. */
  dress(typeId: string | null): void {
    this.costume = typeId;
  }

  /** The hands this person sees in front of them: those of whom others see them as, chosen or given. Null, for the plain person and an avatar that names none: dark gloves with the colour others see them in as an accent. */
  hands(): HandColors | null {
    return this.wardrobe.handsOf(this.worn());
  }

  /** See from the eyes of the avatar they put on. Whoever chose nobody sees from where they always did, so nothing jumps when their figure arrives. The body that meets walls and stairs stays the walk's. */
  fitEyes(walker: GameWalkController): void {
    const { eyeHeightM, crouchEyeHeightM } = DEFAULT_GAME_WALK_CONFIG;
    const type = this.wardrobe.wearable(this.picked());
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
    this.wardrobe.step(within(frameShare(seconds)));
    const { shown } = this;
    if (!shown) return false;
    // Its turn starts when what they chose is there to see.
    if (!this.wardrobe.busy && !this.arriving()) shown.left -= seconds;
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

  /** Whether what they wear is still on its way here. */
  private arriving(): boolean {
    const worn = this.worn();
    return worn !== undefined && this.wardrobe.awaits(worn);
  }

  stop(): void {
    this.shown?.body.dispose();
    this.shown = null;
  }
}
