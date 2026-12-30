import * as THREE from "three";
import { RunningWater } from "./walk-water";
import type { OBB } from "three/examples/jsm/math/OBB.js";
import { isLineSegments, isMesh } from "./scene-objects";
import {
  bounceSpeedMps,
  mat4Of,
  interactionGrip,
  movedByHand,
  resolveDim,
  driveControlLimits,
  driveControls,
  driveAtRest,
  driveHeading,
  driveOf,
  driverStands,
  DRIVE_USE_ID,
  forkLoadOf,
  type EffectRun,
  interactionAction,
  INTERACTION_REACH_MM,
  mountPoint,
  partPieces,
  partPoser,
  PartPlay,
  playInteractions,
  readDriveControls,
  stepDriveControl,
  stepDriveFollowers,
  type ParamValue,
  hasLocalControls,
  type RideOf,
  type PartInstance,
  type DriveFloor,
  type DriveOwnMove,
  type DriveSeenMove,
  type DrivePose,
  type PartDrive,
  type PartTypeDefinition,
  type ResolvedBody,
  type Usable,
  useStep,
  type UseEvent,
  type UseOrder,
  type OrderedUse,
  type UseState,
} from "@permitzip/bim-kernel";
import type { WalkState } from "@permitzip/bim-sync";
import type { GameWalkController } from "./game-walk";
import type { Riding } from "./walk-behind";
import type { PartBodySolid } from "./native-geometry";
import type { SkinShapes, WornSkins } from "./skin-meshes";
import type { HandHold, Held } from "./walk-grip";
import { HAND_LEAD_SECONDS, handGrip, holdSeconds } from "./walk-hold";
import type { WalkRider } from "./walk-mover-point";
import { findRoom, roomAt, type ClimbedPart } from "./walk-climb";
import { DrivenPart } from "./walk-drive";
import { movingBodies, rollingHeightBand, stationaryContact, straightControl, type HeightBand } from "./walk-contact-depth";
import type { DriveCheck, DriveStop, JointCheck, JointStep } from "./walk-guard";
import { clearOfPeople, turnedBox } from "./walk-people";
import { isTyping } from "./walk-keys";
import { onWalkFocusLost } from "./walk";
import { WalkLoads, type LoadPage } from "./walk-load";
import { WalkNear, type WalkUsable } from "./walk-near";
import { WalkPaint } from "./walk-paint";
import { metAt, type WalkMet } from "./walk-wrist";
import type { SharedDriving, WalkSender } from "./walk-together";
import { pieceBoxes } from "./walk-touch";

const MM = 0.001;
const REACH_M = INTERACTION_REACH_MM * MM;
/** What a walker faces is looked up this often. A person can't read a prompt faster, and a ray each frame would buy nothing. */
const AIM_SECONDS = 0.1;
/** From further off nobody sees whether a fan turns. */
const RUN_M = 30;
/** A person standing still is on the same thing as before. */
const FOOT_MOVE_M = 0.02;
const DOWN = new THREE.Vector3(0, -1, 0);
/** About where the eyes of someone else in the walk are. */
const EYE_M = 1.6;
/** Parts to drive are looked at from this far away. Longer than any reach, plus the part itself. */
const NEAR_M = 15;
const BOARD_SECONDS = 0.35;
/** Room between a person getting off and what they got off. */
const BESIDE_M = 0.45;
/** From a raised platform a person reaches across a gap to a floor beside it: this much room is tried in turn. */
const ACROSS_M = [0.45, 0.75, 1.05] as const;
/** A person getting off climbs down this far. From higher up they stay where they stand. */
const CLIMB_DOWN_M = 1.2;
/** Lower than this, the floor beside it is the one they are on. */
const STEP_DOWN_M = 0.3;
/** Someone else's controls move this quickly to where they have them, as the part does (walk-drive.ts). */
const FOLLOW_RATE = 16;
/** Closer than this share of a control's travel is there. */
const THERE = 1e-3;

/** A local machine-control snapshot for touch input, never sent as shared state. */
export interface WalkDriving {
  readonly partId: string;
  readonly name: string;
  readonly travels: boolean;
  /** Each pair increases/decreases a joint parameter, not necessarily a vertical movement. */
  readonly controls: readonly { readonly name: string; readonly keys: readonly [string, string] }[];
  readonly stopped: string | null;
}

/** What a person walking could do now: "Open" the "Panel door". */
export interface WalkPrompt {
  readonly partId: string;
  readonly interactionId: string;
  readonly name: string;
  readonly action: string;
  /** Where the walker's hand goes, in the scene. */
  readonly at: THREE.Vector3;
  /** The whole prompt, when it isn't an action and a name. */
  readonly text?: string;
  /** An add-on said what this does, and not the part's own type. */
  readonly contributed?: boolean;
  /** It only says how things are: the key does nothing now. */
  readonly idle?: boolean;
  readonly driving?: WalkDriving;
}

/** A part someone used, and the state they sent it to. */
export interface WalkPartUse {
  readonly prompt: WalkPrompt;
  readonly state: number;
  /** What the walker's hand does. */
  readonly hold?: HandHold | null;
  /** Getting on or off something they drive, or picking up something they carry: seen in this walk alone. */
  readonly local?: boolean;
  readonly ordered?: boolean;
}

interface Ride {
  readonly driven: DrivenPart;
  readonly controls: ReturnType<typeof driveControls>;
  /** Keys down for the controls, by place on the keyboard. */
  readonly keys: Set<string>;
  readonly from: THREE.Vector3;
  aboard: number;
  yaw: number;
  /** What the driver holds the steering at, 1 left to -1 right. */
  steer: number;
  /** Where the driver's eyes were last put. */
  readonly eye: THREE.Vector3;
  rolling: boolean;
  /** The model was drawn again since the last frame. */
  redrawn: boolean;
  contactStop: string | null;
  readonly stop: () => void;
}

/** A part someone else in the walk drives, or left somewhere, on its way to where they have it. */
interface PeerDrive {
  /** Null once they are off it. */
  by: WalkSender | null;
  to: DrivePose;
  floor: DriveFloor;
  controls: Record<string, number>;
  /** What they hold the steering at. Undefined: off it, or on a version that doesn't say. */
  steer: number | undefined;
  /** Nobody here has seen it move yet, so it is put there at once. */
  first: boolean;
  rolling: boolean;
}

/** Someone else in the walk. */
export interface WalkPerson {
  readonly connection: string;
  readonly feet: THREE.Vector3;
}

/** What play needs from the scene that draws the model. */
export interface WalkPlayHost {
  part(id: string): { readonly part: PartInstance; readonly definition: PartTypeDefinition } | null;
  partIds(): Iterable<string>;
  /** What people can do with any element. Absent: only what a part's own type says. Keep the same list while it means the same. */
  usesOf?(id: string): readonly Usable[];
  /** Everything with something to use, when that is more than parts. */
  usableIds?(): Iterable<string>;
  /** Draw something that has a mover of its own where play now has it. */
  move?(id: string, values: Readonly<Record<string, ParamValue>>): void;
  /** Whether any of these eyes is this close to something aimed at from a point; undefined for anything else. */
  near?(id: string, mm: number, eyes: readonly THREE.Vector3[]): boolean | undefined;
  /** What to say of something that has nothing to work from: "No power". Null while it has. */
  without?(id: string): string | null;
  /** Everything that moves by itself while it runs, or stands somewhere while it does. */
  followers?(): Iterable<string>;
  /** What was used, moved by a signal or went back, as it happens. */
  used?(event: UseEvent): void;
  /** The box round an element that isn't a part, in the scene. */
  bounds?(id: string): THREE.Box3 | null;
  /** The other people in the walk, with their feet where the scene has them. */
  people?(): readonly WalkPerson[];
  /** The part a hit belongs to, null for anything else. */
  partIdOf(hit: THREE.Intersection): string | null;
  /** The part body by body, each as it was drawn. Empty when it can't be drawn that way. */
  solids(part: PartInstance): readonly PartBodySolid[];
  mesh(solid: PartBodySolid): THREE.Mesh;
  /** All of a load whose `solids` are empty, as it is drawn. Absent: only a load with a solid model can be lifted. */
  whole?(part: PartInstance): readonly PartBodySolid[];
  /** Where the part's own axes were placed, metres and Y up. Asked for one drawn as a single piece, which has no `solids`. */
  placed?(part: PartInstance): THREE.Matrix4 | null;
  /** Its surfaces that follow several bodies (skin-meshes.ts), standing where `placed` says. */
  skins?(part: PartInstance): SkinShapes | null;
  /** What other parts draw that goes along with this one, taken from where they are drawn until `restore`. */
  riders?(id: string, restore: (() => void)[]): readonly WalkRider[];
  /** The part as its 3D file draws it, standing where the model has it. Null for one that is drawn as its plain body. For whoever asks to dispose. */
  file?(id: string): THREE.InstancedMesh[] | null;
  /** Hide the part's still drawing. Returns what brings it back; empty when nothing of it is showing. */
  hide(id: string): readonly (() => void)[];
  /** Whether shadows are drawn again while things move, and not only once they settle. */
  shadowsFollow?(): boolean;
  /** A part came to rest somewhere new, or its drawing was swapped. */
  settled(): void;
  /** An exact check for a part being driven, in the model as it stands. Absent or null: the walk's own look around is all there is. */
  driveCheck?(id: string): DriveCheck | null;
  jointCheck?(): JointCheck | null;
  /** The elements drawn within `radiusM` of a place in plan. */
  drawnNear?(x: number, z: number, radiusM: number): Iterable<string>;
  /** What to call an element a driver met, in words they know. */
  nameOf?(id: string): string;
}

const handKey = (element: string, use: string) => `${element}\n${use}`;

/** Take a part's own bodies out of the scene for good. */
export function dropMeshes(meshes: readonly THREE.Mesh[]): void {
  for (const mesh of meshes) {
    mesh.removeFromParent();
    mesh.traverse((o) => {
      if (isMesh(o) || isLineSegments(o)) o.geometry.dispose();
    });
  }
}

/** The part's own frame (millimetres, Z up) to the frame its meshes are in (metres, Y up), mounted. */
export function mounted(part: PartInstance, out = new THREE.Matrix4()): THREE.Matrix4 {
  const [x, y, z] = ([[1, 0, 0], [0, 1, 0], [0, 0, 1]] as const).map((axis) => {
    const [ax, ay, az] = mountPoint(part.mount, axis);
    return new THREE.Vector3(ax, az, -ay).multiplyScalar(MM);
  });
  return x && y && z ? out.makeBasis(x, y, z) : out;
}


/** Skins are drawn in metres, and a part's own frame is in millimetres. */
const IN_MM = new THREE.Vector3(1000, 1000, 1000);

/** A used part drawn as separate bodies, so moving one is a matrix and no new geometry. */
class Rig {
  readonly meshes: THREE.Mesh[] = [];
  private readonly place = new THREE.Matrix4();
  private readonly unplace: THREE.Matrix4;
  private readonly bodies = new Map<string, THREE.Mesh[]>();
  /** Stands where the part does, for one with no bodies: all of it is the one piece that stays put. */
  private readonly still = new THREE.Object3D();
  private readonly placed: THREE.Matrix4 | null;
  /** Where each mesh is before anything carries the whole part. */
  private readonly uncarried = new Map<THREE.Mesh, THREE.Matrix4>();
  private carried: THREE.Matrix4 | null = null;
  private restore: readonly (() => void)[] | null = null;

  /** The bodies as they are posed now, in the part's own frame. */
  posed: readonly ResolvedBody[] = [];
  /** The values that put them there. */
  values: PartInstance["values"] = {};
  private readonly poser: ReturnType<typeof partPoser>;
  private readonly rollingHeights = new Map<THREE.Mesh, HeightBand | null>();
  private readonly skins: { readonly shapes: SkinShapes; readonly worn: WornSkins } | null;

  constructor(private readonly host: WalkPlayHost, readonly part: PartInstance, readonly definition: PartTypeDefinition) {
    this.poser = partPoser(definition, "fine", part.values);
    const bodies = host.solids(part);
    // A load drawn without a solid model has no bodies to pose, and moves all in one piece.
    const whole = bodies.length === 0 && forkLoadOf(definition) ? host.whole?.(part) ?? [] : [];
    for (const solid of [...bodies, ...whole]) {
      const mesh = host.mesh(solid);
      mesh.updateMatrix();
      mesh.matrixAutoUpdate = false;
      mesh.userData.placed = mesh.matrix.clone();
      mesh.userData.bodyId = solid.bodyId;
      this.meshes.push(mesh);
      if (whole.length > 0) this.uncarried.set(mesh, mesh.matrix.clone());
      const body = this.bodies.get(solid.bodyId);
      if (body) body.push(mesh);
      else this.bodies.set(solid.bodyId, [mesh]);
    }
    const placed: unknown = (whole.length > 0 ? null : this.meshes[0]?.userData.placed) ?? host.placed?.(part);
    this.placed = placed instanceof THREE.Matrix4 ? placed : null;
    if (this.placed) this.still.applyMatrix4(this.placed);
    mounted(part, this.place);
    this.unplace = this.place.clone().invert();
    const shapes = this.placed && host.skins?.(part);
    this.skins = shapes ? { shapes, worn: shapes.worn() } : null;
    this.skins?.worn.castShadows(true);
    this.placeSkins();
  }

  /** Its skins stand where the part does. What bends them is the bodies' places (`pose`). */
  private placeSkins(): void {
    if (!this.skins || !this.placed) return;
    const { root } = this.skins.worn;
    root.matrix.multiplyMatrices(this.placed, this.place).scale(IN_MM);
    if (this.carried) root.matrix.premultiply(this.carried);
    root.updateMatrixWorld(true);
  }

  /** Put every body where these values place it. False when the part can't stand there. */
  pose(values: PartInstance["values"]): boolean {
    if (!this.poser) { this.values = values; return true; }
    const poses = this.poser(values);
    // A joint at its limit: the part jams where it is.
    if (!poses) return false;
    this.posed = poses;
    this.values = values;
    this.skins?.worn.place(poses);
    for (const body of poses) {
      const meshes = this.bodies.get(body.id);
      if (!meshes) continue;
      const moved = this.moveOf(body);
      for (const mesh of meshes) {
        this.drawnAt(mesh, moved, mesh.matrix);
        this.uncarried.set(mesh, mesh.matrix.clone());
        if (this.carried) mesh.matrix.premultiply(this.carried);
        mesh.updateMatrixWorld(true);
      }
    }
    return true;
  }

  /** Where a body would be at these values, in the part's own frame. Null where its joints can't put it. */
  bodyAt(id: string, values: PartInstance["values"]): ResolvedBody["transform"] | null {
    return this.poser?.(values)?.find((body) => body.id === id)?.transform ?? null;
  }

  private moveOf({ transform }: ResolvedBody): THREE.Matrix4 {
    return new THREE.Matrix4().fromArray(transform).premultiply(this.place).multiply(this.unplace);
  }

  /** Where a mesh of a body that has moved so goes, before anything carries the whole part. */
  private drawnAt(mesh: THREE.Mesh, moved: THREE.Matrix4, into: THREE.Matrix4): THREE.Matrix4 {
    const placed: unknown = mesh.userData.placed;
    const frame: unknown = mesh.userData.carriedBy;
    // What another part draws has a frame of its own, so the move is taken out to the scene first.
    if (placed instanceof THREE.Matrix4 && frame instanceof THREE.Matrix4) return into.copy(frame).multiply(moved).multiply(frame.clone().invert()).multiply(placed);
    return placed instanceof THREE.Matrix4 ? into.multiplyMatrices(placed, moved) : into;
  }

  /** Move the whole part from where it was placed. Its bodies keep their pose. */
  carry(by: THREE.Matrix4): void {
    this.carried = by;
    for (const mesh of this.meshes) {
      const uncarried = this.uncarried.get(mesh);
      if (uncarried) mesh.matrix.multiplyMatrices(by, uncarried);
      mesh.updateMatrixWorld(true);
    }
    this.placeSkins();
  }

  /** From a body's own points to the part's frame as drawn, millimetres. */
  get toDrawn(): THREE.Matrix4 {
    return this.unplace;
  }

  /** What draws a body, without what another part draws on it. */
  meshesOf(bodyId: string): readonly THREE.Mesh[] {
    return this.bodies.get(bodyId)?.filter((mesh) => mesh.userData.carriedBy === undefined) ?? [];
  }

  /** The part's own frame, millimetres, to the scene where it was placed. */
  get partToScene(): THREE.Matrix4 | null {
    return this.placed && new THREE.Matrix4().multiplyMatrices(this.placed, this.place);
  }

  /** The box round all of it where it now is, in the scene. */
  bounds(): THREE.Box3 {
    const box = new THREE.Box3();
    for (const mesh of this.meshes) {
      mesh.updateMatrixWorld(true);
      box.expandByObject(mesh);
    }
    if (this.skins) box.union(this.skins.worn.bounds());
    const toScene = this.meshes.length === 0 && this.partToScene;
    if (!toScene) return box;
    for (const { drawnBounds } of partPieces(this.definition, this.part.values)) {
      for (const { min, max } of drawnBounds) box.union(new THREE.Box3(new THREE.Vector3(...min), new THREE.Vector3(...max)).applyMatrix4(toScene));
    }
    return box;
  }

  /** The mesh keeps this bound for the entire horizontal roll, irrespective
   * of the current angle. A carried rig or other part's mesh isn't admitted. */
  rollHeight(mesh: THREE.Mesh): HeightBand | null {
    if (this.carried || !this.placed) return null;
    if (!this.rollingHeights.has(mesh)) {
      const body: unknown = mesh.userData.bodyId;
      const frame = this.partToScene;
      this.rollingHeights.set(mesh, typeof body === "string" && frame ? rollingHeightBand(this.definition, body, frame, mesh, this.placed) : null);
    }
    return this.rollingHeights.get(mesh) ?? null;
  }

  boxes(sceneToFrame: THREE.Matrix4): THREE.Box3[] {
    const to = new THREE.Matrix4();
    return this.meshes.flatMap((mesh) => {
      const uncarried = this.uncarried.get(mesh);
      if (!uncarried) return [];
      to.multiplyMatrices(sceneToFrame, uncarried);
      return pieceBoxes(mesh.geometry, to);
    });
  }

  solid(sceneToFrame: THREE.Matrix4, values?: PartInstance["values"]): readonly OBB[] | null {
    if (!this.poser && this.meshes.length > 0) return this.meshes.flatMap((mesh) => {
      const uncarried = this.uncarried.get(mesh);
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      const { boundingBox } = mesh.geometry;
      return uncarried && boundingBox && !boundingBox.isEmpty() ? [turnedBox(boundingBox, new THREE.Matrix4().multiplyMatrices(sceneToFrame, uncarried))] : [];
    });
    const poses = values ? this.poser?.(values) : this.posed;
    if (!poses) return null;
    return poses.flatMap((body) => {
      const moved = this.moveOf(body);
      const [own, riders] = [new THREE.Box3(), new Array<OBB>()];
      let at: THREE.Matrix4 | null = null;
      for (const mesh of this.bodies.get(body.id) ?? []) {
        if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
        const { boundingBox } = mesh.geometry;
        if (!boundingBox || boundingBox.isEmpty()) continue;
        const where = this.drawnAt(mesh, moved, new THREE.Matrix4()).premultiply(sceneToFrame);
        if (mesh.userData.carriedBy !== undefined) riders.push(turnedBox(boundingBox, where));
        else {
          own.union(boundingBox);
          at = where;
        }
      }
      return at ? [turnedBox(own, at), ...riders] : riders;
    });
  }

  /**
   * How much of a move, 0 to 1, its bodies can make before one meets one of
   * these people. `values` says how it is posed that far along. It stops at a
   * pose its joints can't hold, unless the move carries on `past` those.
   */
  clearOf(feet: readonly THREE.Vector3[], values: (share: number) => PartInstance["values"], past = false): number {
    if (feet.length === 0) return 1;
    const { placed } = this;
    if (!placed) return 1;
    // Someone may have driven it away, and its bodies are posed where it was placed.
    const toPart = placed.clone().invert();
    const toHere = this.carried ? toPart.clone().multiply(this.carried.clone().invert()) : toPart;
    const [from, to] = [values(0), values(1)];
    let last: readonly OBB[] | null = null;
    const degrees = this.definition.instanceParams.reduce((most, { name, kind }) => (kind === "angle" ? Math.max(most, Math.abs(Number(to[name] ?? 0) - Number(from[name] ?? 0))) : most), 0);
    return clearOfPeople(feet.map((at) => at.clone().applyMatrix4(toHere)), degrees, (share) => {
      const there = this.solid(toPart, values(share));
      if (past) last = there ?? last;
      return there ?? last;
    });
  }

  /** Points on top of a body, in from its corners, where it stands before anything carries the part. */
  tops(id: string): THREE.Vector3[] {
    const { min, max } = (this.bodies.get(id) ?? []).reduce((box, mesh) => {
      const uncarried = this.uncarried.get(mesh);
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      return uncarried && mesh.geometry.boundingBox ? box.union(mesh.geometry.boundingBox.clone().applyMatrix4(uncarried)) : box;
    }, new THREE.Box3());
    return [0.05, 0.95].flatMap((a) => [0.05, 0.95].map((b) => new THREE.Vector3(THREE.MathUtils.lerp(min.x, max.x, a), max.y, THREE.MathUtils.lerp(min.z, max.z, b))));
  }

  piecesOf(id: string): readonly boolean[] {
    const own = this.bodies.get(id) ?? [];
    return this.meshes.flatMap((mesh) => (this.uncarried.has(mesh) ? pieceBoxes(mesh.geometry).filter((box) => !box.isEmpty()).map(() => own.includes(mesh) && mesh.userData.carriedBy === undefined) : []));
  }

  /** Where a shadow is drawn again only when something settles, what is rolling has none. */
  castShadows(on: boolean): void {
    for (const mesh of this.meshes) mesh.castShadow = on;
    this.skins?.worn.castShadows(on);
  }

  /** Point `ray` at a spot on its surface from just outside, to ask whether the scene draws it there. */
  touch(ray: THREE.Raycaster): boolean {
    const [mesh] = this.meshes;
    const at = mesh?.geometry.getAttribute("position");
    if (!mesh || !at || at.count < 3) return false;
    const [a, b, c] = [0, 1, 2].map((i) => new THREE.Vector3().fromBufferAttribute(at, mesh.geometry.index?.getX(i) ?? i).applyMatrix4(mesh.matrixWorld));
    if (!a || !b || !c) return false;
    const face = new THREE.Triangle(a, b, c);
    const out = face.getNormal(new THREE.Vector3());
    ray.set(face.getMidpoint(new THREE.Vector3()).addScaledVector(out, 0.005), out.negate());
    ray.near = 0;
    ray.far = 0.01;
    return true;
  }

  shown(): boolean {
    return this.restore !== null;
  }

  /** How a hand takes hold of what an interaction moves, going on from `at`. The points are the scene's. */
  hold(interaction: Usable, now: PartInstance["values"], reach: { at: number; turn: number; eye: THREE.Vector3; facing: THREE.Vector3 }, seconds: number): HandHold | null {
    if (!this.pose(now)) return null;
    const inPart = this.partToScene;
    if (!inPart) return null;
    // Someone may have driven it since it was placed.
    if (this.carried) inPart.premultiply(this.carried);
    inPart.invert();
    const point = (p: THREE.Vector3) => p.clone().applyMatrix4(inPart).toArray();
    let found: ReturnType<typeof interactionGrip>;
    try {
      found = interactionGrip(this.definition, now, interaction, { at: reach.at, turn: reach.turn, eye: point(reach.eye), facing: point(reach.facing) });
    } catch {
      // It jams on the way there: there is nothing to follow.
      return null;
    }
    const frame = found && (this.bodies.get(found.body)?.[0] ?? (this.meshes.length === 0 ? this.still : null));
    return found && frame ? { grip: handGrip(found.grip, this.place, (dim) => resolveDim(this.definition, now, dim)), frame, seconds } : null;
  }

  private readonly water = new Map<string, RunningWater>();

  updateWater(root: THREE.Object3D): boolean {
    if (!this.placed || !this.restore) return false;
    for (const use of this.definition.interactions ?? []) {
      const jet = use.waterJet;
      if (!jet) continue;
      const value = this.values[jet.param];
      if (typeof value === "number" && value > 0) {
        if (!this.water.has(use.id)) {
          const mount = new THREE.Matrix4().multiplyMatrices(this.placed, this.place);
          this.water.set(use.id, new RunningWater(jet, mount, root));
        }
      } else {
        this.water.get(use.id)?.dispose();
        this.water.delete(use.id);
      }
    }
    return this.water.size > 0;
  }

  stepWater(seconds: number): void {
    for (const jet of this.water.values()) jet.step(seconds);
  }

  /** Swap the part's still drawing for this one. False when the part isn't showing. */
  show(root: THREE.Object3D): boolean {
    if (this.restore) return true;
    if (this.meshes.length === 0 && !this.skins) return false;
    const restore = this.host.hide(this.part.id);
    if (restore.length === 0) return false;
    const back = [...restore];
    this.restore = back;
    const own = this.meshes.length;
    for (const { mesh, ride } of this.host.riders?.(this.part.id, back) ?? []) this.join(mesh, ride);
    // What just joined goes where the bodies are now, before anything carries them.
    if (this.meshes.length > own) this.pose(this.values);
    root.add(...this.meshes);
    if (this.skins) root.add(this.skins.worn.root);
    return true;
  }

  /** Something another part draws goes with one of this part's bodies: the one it names, or the one it is nearest. */
  private join(mesh: THREE.Mesh, ride: RideOf): void {
    mesh.updateMatrix();
    mesh.matrixAutoUpdate = false;
    this.meshes.push(mesh);
    if (ride === "stays") return;
    // As drawn, before anything moved.
    const drawn = (m: THREE.Mesh) => {
      m.geometry.computeBoundingBox();
      const placed: unknown = m.userData.placed;
      return (m.geometry.boundingBox?.clone() ?? new THREE.Box3()).applyMatrix4(placed instanceof THREE.Matrix4 ? placed : m.matrix);
    };
    const at = drawn(mesh).getCenter(new THREE.Vector3());
    let carrier = ride ? this.bodies.get(ride.piece) : undefined;
    if (!carrier) {
      let nearest = Infinity;
      for (const meshes of this.bodies.values()) {
        const away = Math.min(...meshes.filter((m) => m.userData.carriedBy === undefined).map((m) => drawn(m).distanceToPoint(at)));
        if (away < nearest) [carrier, nearest] = [meshes, away];
      }
    }
    const frame: unknown = carrier?.[0]?.userData.placed;
    if (!carrier || !(frame instanceof THREE.Matrix4)) return;
    mesh.userData.placed = mesh.matrix.clone();
    mesh.userData.carriedBy = frame;
    carrier.push(mesh);
  }

  /** `restoreStill` is false when the still drawing has itself been replaced. */
  dispose(restoreStill: boolean): void {
    if (restoreStill) for (const back of this.restore ?? []) back();
    this.restore = null;
    for (const jet of this.water.values()) jet.dispose();
    this.water.clear();
    this.skins?.worn.dispose();
    this.skins?.shapes.dispose();
    dropMeshes(this.meshes);
  }
}

/**
 * Using parts while walking: what the walker faces, what they stand on, and
 * the parts now moving. The rules live in the kernel's `PartPlay`; this draws
 * them. Nothing here edits the model, and `stop` puts every part back.
 *
 * Each frame costs the parts in motion, plus one short ray against what is
 * within reach every tenth of a second.
 */
export class WalkPlay implements SharedDriving {
  readonly root = new THREE.Group();
  /** Whether this walker may use something by hand now. Null: always. */
  allows: ((id: string, useId: string) => boolean) | null = null;
  play: PartPlay;
  /** Color on what this walker drives. */
  readonly paint = new WalkPaint();
  /** What the model's links turn on and off in this walk. */
  private links: EffectRun | null = null;
  private readonly rigs = new Map<string, Rig>();
  private readonly flowing = new Set<Rig>();
  private readonly ray = new THREE.Raycaster();
  private readonly direction = new THREE.Vector3();
  private sinceAim = Infinity;
  private prompt: WalkPrompt | null = null;
  private readonly blocked = new Map<string, string>();
  private paths: JointStep["others"] = [];
  private jointLimits = new Map<string, number>();
  /** What they look at within reach, while there is nothing to use there. */
  private met: WalkMet | null = null;
  private standable: ReadonlySet<string> | null = null;
  private readonly lastFoot = new THREE.Vector3(Infinity, Infinity, Infinity);
  private standingOn: string | null = null;
  private wasAirborne = false;
  /** Parts driven in this walk, where each was left. */
  private readonly driven = new Map<string, DrivenPart>();
  /** Parts nearby that could be driven. */
  private readonly approached = new Map<string, DrivenPart | null>();
  /** Every part to drive, by where the model has it, on one level: what is near is asked in plan. */
  private drivable: WalkNear<WalkUsable> | null = null;
  private ride: Ride | null = null;
  /** What moves while it runs, and where the model has it in plan (m). */
  private followers: readonly { readonly id: string; readonly x: number; readonly z: number }[] | null = null;
  /** Parts someone else has moved that are not at rest here yet, or that they still drive. */
  private readonly peers = new Map<string, PeerDrive>();
  /** Parts nobody drives any more whose wheels are still coming straight, or whose last stroke is not done. */
  private readonly straightening = new Set<string>();
  /** What this walker last said of a part they drove. */
  private lastSaid: WalkState | undefined;
  private moreLoads = new Map<string, ReadonlySet<string>>();
  /** Who has a hand on what they moved, by part and use: null for the walker here. It doesn't stop for them. */
  private readonly inHand = new Map<string, string | null>();
  /** Loads that forks have moved. */
  private readonly loads: WalkLoads;
  /** Someone else moved one, so what is solid has changed, and what is on the forks here may have. */
  private loadsHeard = false;
  private readonly eye = new THREE.Vector3();
  private readonly middle = new THREE.Vector3();

  constructor(private readonly host: WalkPlayHost) {
    this.root.name = "walk-play";
    this.play = this.newPlay();
    this.loads = new WalkLoads({
      root: this.root, rig: (id) => this.rig(id), driven: (id) => this.driven.get(id) ?? null, partIdOf: host.partIdOf,
      nameOf: (id) => host.nameOf?.(id) || id, settled: () => host.settled(),
    });
  }

  private newPlay(): PartPlay {
    return new PartPlay((id) => {
      const found = this.host.part(id);
      const uses = this.host.usesOf?.(id);
      if (found) return { definition: found.definition, values: found.part.values,
        geometryRevision: JSON.stringify([found.part.version, this.host.placed?.(found.part)?.elements]), ...(uses ? { uses } : {}) };
      return uses && uses.length > 0 ? { uses, values: {} } : null;
    }, () => this.host.usableIds?.() ?? this.host.partIds(), (event) => {
      // A signal moves it, or it goes back: nobody has a hand on it.
      if (event.cause === "signal" || event.cause === "returned") this.inHand.delete(handKey(event.element, event.use));
      this.host.used?.(event);
    }, (id) => this.orderedAdmission(id), hasLocalControls);
  }

  /** Someone used this, here (null) or somewhere else. */
  private took(id: string, use: Usable, who: string | null): void {
    const definition = this.host.part(id)?.definition;
    if (definition && use.mover === undefined && movedByHand(definition, this.play.valuesOf(id), use)) this.inHand.set(handKey(id, use.id), who);
    else this.inHand.delete(handKey(id, use.id));
  }

  /** How much of its step a used part can make before it meets someone. Whoever moves it by hand is not in its way. */
  private peopleShare(id: string, use: Usable, values: (share: number) => PartInstance["values"], walker: GameWalkController): number {
    const rig = this.rig(id);
    if (!rig) return 1;
    const hand = this.inHand.get(handKey(id, use.id));
    const feet = (this.host.people?.() ?? []).flatMap((person) => (person.connection === hand ? [] : [person.feet]));
    const here = hand === null ? null : walker.pose();
    if (here) feet.push(new THREE.Vector3(here.x, here.y, here.z));
    return rig.clearOf(feet, values, true);
  }

  private clearOf(id: string, use: Usable, values: (share: number) => PartInstance["values"], walker: GameWalkController): number | { stop: number } {
    if (!this.rig(id)) return 1;
    const limit = Math.min(this.peopleShare(id, use, values, walker), this.jointLimits.get(id) ?? 1);
    const hit = this.jointHit(id, values);
    this.blocked.delete(id);
    if (!hit || hit.share > limit) return limit;
    this.blocked.set(id, this.describeHit(hit));
    this.sinceAim = Infinity;
    return { stop: hit.share };
  }

  private describeHit(hit: DriveStop): string {
    const what = hit.loadId ? this.host.nameOf?.(hit.loadId) ?? "Load" : hit.piece;
    return `${what} against ${this.host.nameOf?.(hit.obstacleId) ?? "something"}`;
  }

  private jointHit(id: string, valuesAt: (share: number) => PartInstance["values"], forkContact?: JointStep["forkContact"]): DriveStop | null {
    const check = this.host.jointCheck?.();
    if (!check) return null;
    return check({
      id, valuesAt, ...this.carriage(id), others: this.paths, ...(forkContact ? { forkContact } : {}),
      near: (x, y, r) => [...this.host.drawnNear?.(x * MM, -y * MM, r * MM) ?? []].filter(other => !this.driven.has(other) && !this.loads.places.has(other) && this.play.atHome(other)),
    });
  }

  private carriage(id: string) {
    const driven = this.driven.get(id);
    if (!driven) return {};
    const scene = new THREE.Matrix4().set(MM, 0, 0, 0, 0, 0, MM, 0, 0, -MM, 0, 0, 0, 0, 0, 1);
    return { carry: mat4Of(scene.clone().invert().multiply(driven.carry).multiply(scene).elements) };
  }

  /** Follow what the model's links turn on and off, until the walk ends. */
  connect(links: EffectRun): void {
    this.links = links;
    this.play.connect(links);
    this.linksChanged();
  }

  /** The links changed, or are known at last: look again at what runs, and at what the walker faces. */
  linksChanged(): void {
    this.followers = null;
    this.sinceAim = Infinity;
  }

  /** Set what runs near the walker going, and leave the rest. Costs the things that can run, a few times a second. */
  private runNear({ x, z }: THREE.Vector3): void {
    this.followers ??= [...this.host.followers?.() ?? []].flatMap((id) => {
      const at = this.host.part(id)?.part.position;
      if (at) return [{ id, x: at.x * MM, z: -at.y * MM }];
      const box = this.host.bounds?.(id);
      const middle = box?.getCenter(new THREE.Vector3());
      return middle ? [{ id, x: middle.x, z: middle.z }] : [];
    });
    for (const follower of this.followers) {
      if (Math.hypot(follower.x - x, follower.z - z) < RUN_M) this.play.started(follower.id);
      else this.play.rest(follower.id);
    }
  }

  private usesOf(id: string): readonly Usable[] {
    if (this.host.usesOf) return this.host.usesOf(id);
    const definition = this.host.part(id)?.definition;
    return definition ? playInteractions(definition) : [];
  }

  /** What the walker would do by pressing the use key now. */
  current(): WalkPrompt | null {
    return this.prompt;
  }

  /** What the walker looks at within reach that is nothing to use. The same object until the next aim. */
  looksAt(): WalkMet | null {
    return this.met;
  }

  /** Use what the walker faces. Null when they face nothing they can use. */
  use(walker: GameWalkController, camera: THREE.Camera, delta = 0, order?: UseOrder): WalkPartUse | null {
    const { ride } = this;
    if (ride) {
      if (delta) return null;
      if (this.getOff(ride, walker)) return this.prompt && { prompt: this.prompt, state: 0, local: true };
      this.loads.note = "There isn't room to get off here";
      this.sinceAim = Infinity;
      return null;
    }
    // The walker may have turned since the last look.
    this.aim(walker, camera);
    const prompt = this.prompt;
    if (prompt?.interactionId === DRIVE_USE_ID) {
      if (delta || this.allows?.(prompt.partId, prompt.interactionId) === false) return null;
      return this.getOn(prompt.partId, walker, camera) ? { prompt, state: 1, local: true } : null;
    }
    const use = prompt && this.interaction(prompt.partId, prompt.interactionId);
    if (!prompt || !use || (delta && !use.level) || this.allows?.(prompt.partId, prompt.interactionId) === false) return null;
    const { level } = use;
    const at = this.play.valueOf(prompt.partId, use);
    const to = useStep(use, at, delta || 1);
    const hold = (level ?? use.states) ? this.hold(prompt, use, at, delta || 1, camera.position) : null;
    // The hand sets off at once, and what it moves goes as the fingers close on it.
    const ordered = order !== undefined && !!(level || use.states) && this.play.canOrder(prompt.partId) && this.host.part(prompt.partId) !== null;
    const moved = ordered
      ? this.play.orderedUse({ element: prompt.partId, use: prompt.interactionId, value: to, order, lead: HAND_LEAD_SECONDS }, "used")
      : this.play.use(prompt.partId, prompt.interactionId, level || use.states ? to : undefined, "used", undefined, HAND_LEAD_SECONDS);
    if (!moved) return null;
    this.took(prompt.partId, use, null);
    this.sinceAim = Infinity;
    // The state it went to: another with the same values can come first, and leads somewhere else.
    return { prompt, state: to, hold, ...(ordered ? { ordered: true } : {}) };
  }

  private hold(prompt: WalkPrompt, use: Usable, at: number, turn: number, eye: THREE.Vector3): HandHold | null {
    // What an add-on's mover draws, it says how to hold.
    const rig = use.mover === undefined ? this.rig(prompt.partId) : null;
    if (!rig) return null;
    return rig.hold(use, this.play.valuesOf(prompt.partId), { at, turn, eye, facing: prompt.at }, holdSeconds(use, HAND_LEAD_SECONDS));
  }

  /** The name of what the walker is driving, null when they are on their feet. */
  driving(): string | null {
    return this.ride?.driven.drive.name ?? null;
  }

  /** How big what they drive is and whether they stand to it. Null when they are on their feet. */
  riding(): Riding | null {
    const driven = this.ride?.driven;
    return driven ? { sizeM: driven.sizeM(), standing: driven.drive.standing === true } : null;
  }

  /** What the hands of someone driving hold: null when they are on their feet. */
  holding(): Held | null {
    return this.ride?.driven.hands ?? null;
  }

  /** Whether they drove this part, or forks moved it, so it is not where the model has it. */
  drove(id: string): boolean {
    return this.driven.has(id) || this.loads.places.has(id);
  }

  said(): WalkState | undefined {
    return this.ride ? this.driveState(this.ride.driven, 1) : this.lastSaid;
  }

  /**
   * Every part driven in this walk and where it was left, for someone who
   * joins. What someone else drives is theirs to tell, with what is on its
   * forks. They may not have heard of what it set down before they got on.
   */
  driveStates(more = false): WalkState[] {
    const out: WalkState[] = [];
    const previous = this.moreLoads;
    this.moreLoads = new Map();
    for (const [id, driven] of this.driven) {
      if (more && !previous.has(id)) continue;
      const theirs = this.peers.get(id)?.by;
      const page = { pending: more ? previous.get(id) : undefined, rest: new Set<string>() };
      const state = this.driveState(driven, this.ride?.driven === driven ? 1 : 0, page);
      if (page.rest.size) this.moreLoads.set(id, page.rest);
      const loads = state?.drive?.loads?.filter(({ on }) => !on) ?? [];
      if (state?.drive && (!theirs || loads.length > 0)) out.push(theirs ? { ...state, drive: { ...state.drive, loads } } : state);
    }
    return out;
  }

  moreDriveStates(): WalkState[] {
    return this.moreLoads.size > 0 ? this.driveStates(true) : [];
  }

  private driveState(driven: DrivenPart, value: 0 | 1, page?: LoadPage): WalkState | undefined {
    const { ride } = this;
    const { id, drive } = driven;
    const peer = drive.topSpeedMmPerSec === 0 ? undefined : this.peers.get(id);
    const { xMm, yMm, headingDeg } = peer?.to ?? driven.state;
    const heard = this.peers.get(id)?.controls ?? {};
    const { backMm, frontMm } = peer?.floor ?? driven.floorNow();
    const hundredth = (n: number) => Math.round(n * 100) / 100;
    const controls = Object.fromEntries((drive.controls ?? []).flatMap(({ param }) => {
      // Where it is going, not where it is: this may be the last word on something still moving.
      const at = heard[param] ?? this.play.goalOf(id, param);
      return typeof at === "number" ? [[param, at] as const] : [];
    }));
    const loads = this.loads.places.size > 0 ? this.loads.said(id, page) : [];
    // At the wheel an empty list says that nothing is on the forks, to anyone who thinks something is.
    const tells = loads.length > 0 || (value === 1 && drive.forks !== undefined);
    return { id, use: DRIVE_USE_ID, value, drive: { ...(tells ? { loads } : {}), pose: { xMm: hundredth(xMm), yMm: hundredth(yMm), headingDeg: hundredth(driveHeading(headingDeg)) }, floor: { backMm: hundredth(backMm), frontMm: hundredth(frontMm) }, controls, ...(ride?.driven === driven && driven.followers?.steered ? { steer: hundredth(ride.steer) } : {}) } };
  }

  /**
   * Where others have the parts they drive. The hub passes on one driver for a
   * part, so whoever says they are at the wheel is. Anyone else's word counts
   * only for a part that nobody here has seen move, and for loads, which say
   * themselves which word is later.
   */
  hear(states: readonly WalkState[], from: WalkSender): void {
    for (const { id, use, value, drive: said } of states) {
      if (use !== DRIVE_USE_ID || !said) continue;
      const aboard = value === 1;
      const known = this.peers.get(id);
      const theirs = known?.by?.connection === from.connection;
      if (!aboard && !theirs && (known || this.driven.has(id))) {
        if (said.loads && this.loads.hear(id, said.loads, false)) this.loadsHeard = true;
        continue;
      }
      const drive = this.driveOf(id);
      const rig = drive && this.rig(id);
      const driven = rig && (this.driven.get(id) ?? this.approached.get(id) ?? DrivenPart.of(id, drive, rig));
      const definition = this.host.part(id)?.definition;
      if (!rig || !driven || !definition) continue;
      if (aboard && !theirs) this.left(from.connection);
      const first = known?.first ?? !this.driven.has(id);
      this.driven.set(id, driven);
      const controls = readDriveControls(definition, drive, said.controls ?? {});
      this.peers.set(id, {
        by: aboard ? from : null, steer: aboard ? said.steer : undefined, to: said.pose, floor: said.floor, first, rolling: known?.rolling ?? false,
        // Each control by itself: someone may have worked the forks here before hearing where the truck was left.
        controls: aboard || theirs ? controls : Object.fromEntries(Object.entries(controls).filter(([param]) => !this.play.worked(id, param))),
      });
      // An older page says nothing of loads, and then nothing is known of them.
      if (!said.loads) continue;
      if (aboard && !theirs && this.ride?.driven.id === id && this.loads.lostSeat(id)) this.loadsHeard = true;
      if (this.loads.hear(id, said.loads, aboard || theirs)) this.loadsHeard = true;
    }
  }

  left(connection: string): void {
    for (const peer of this.peers.values()) {
      if (peer.by?.connection !== connection) continue;
      peer.by = null;
      peer.steer = undefined;
    }
  }

  seatOf(connection: string): ReturnType<SharedDriving["seatOf"]> {
    for (const [id, { by, first }] of this.peers) {
      const driven = by?.connection === connection && !first ? this.driven.get(id) : undefined;
      if (driven) return { eyes: driven.eye(this.eye), topM: driven.topM(), standing: driverStands(driven.drive), onFoot: driven.drive.onFoot === true, hands: driven.hands };
    }
    return null;
  }

  /** Carry what others drive on toward where they have it. True when anything moved. */
  private follow(seconds: number, walker: GameWalkController): boolean {
    let any = false;
    for (const [id, peer] of this.peers) {
      // Two people got on at once and they had it first.
      if (this.ride?.driven.id === id && peer.by) this.giveUp(this.ride, walker);
      const driven = this.driven.get(id);
      const rig = this.rig(id);
      if (!driven || !rig) {
        this.peers.delete(id);
        continue;
      }
      if (!rig.shown()) {
        // Its still drawing is solid until now, and the one that moves is from the end of this step: nobody falls through in between.
        if (!rig.show(this.root)) {
          this.peers.delete(id);
          this.driven.delete(id);
          continue;
        }
        // Whatever goes along with it is drawn now, and is as tall as it is.
        this.fit(driven, rig);
        this.host.settled();
        any = true;
      }
      const was = this.play.valuesOf(id);
      const worked = this.followControls(id, peer, rig, seconds);
      if (worked) this.fit(driven, rig);
      const from = driven.state;
      const moved = driven.follow(peer.to, peer.floor, seconds, peer.first);
      if (moved) rig.carry(driven.carry);
      if (moved || worked) this.loads.follow(id);
      const turned = this.turnWheels(driven, rig, peer.first ? { rolledMm: 0, seconds, steer: 0 } : { from, to: driven.state, seconds, steer: peer.steer }, was);
      const rolling = moved || turned;
      if (rolling !== peer.rolling) {
        peer.rolling = rolling;
        rig.castShadows(!rolling || this.host.shadowsFollow?.() === true);
        this.host.settled();
      }
      peer.first = false;
      any ||= moved || worked || turned;
      if (!moved && !worked && !turned && !peer.by) this.peers.delete(id);
    }
    for (const id of this.straightening) {
      const driven = this.driven.get(id);
      const rig = this.rig(id);
      if (driven && rig && driven !== this.ride?.driven && !this.peers.has(id) && this.turnWheels(driven, rig, { rolledMm: 0, seconds, steer: 0 })) any = true;
      else {
        this.straightening.delete(id);
        this.host.settled();
      }
    }
    if (!any) return false;
    walker.setMovers(this.movers());
    // It may be what the walker stands on.
    walker.unsettle();
    return true;
  }

  /**
   * What the drive sets by itself as it goes: by what its driver's step
   * covered, or by where someone watching saw it go, and by how its controls
   * rose since they stood at `was`. True when something turned.
   */
  private turnWheels(driven: DrivenPart, rig: Rig, move: DriveOwnMove | DriveSeenMove, was?: PartInstance["values"]): boolean {
    const { id, drive, followers } = driven;
    if (!followers) return false;
    const values = this.play.valuesOf(id);
    const next = stepDriveFollowers(drive, followers, values, move, was);
    if (!next || !rig.pose({ ...values, ...next })) return false;
    this.play.put(id, next);
    // A hand can be on the wheel that steers, and a cab on the piece it steers.
    driven.sit(rig);
    return true;
  }

  /**
   * Read a part's bodies again after one moved. What it bumps into is measured
   * with its wheels straight and its strokes at rest, so steering beside a wall
   * can't wedge it there.
   */
  private fit(driven: DrivenPart, rig: Rig): boolean {
    driven.bear(this.loads.cargo(driven, rig));
    driven.lifts = this.liftsWith(driven, rig);
    const { values } = rig;
    const straight = this.straight(driven);
    const turned = Object.entries(straight).some(([param, at]) => values[param] !== undefined && values[param] !== at);
    if (!turned || !rig.pose({ ...values, ...straight })) return driven.fit(rig);
    const fits = driven.fit(rig);
    rig.pose(values);
    driven.sit(rig);
    return fits;
  }

  private liftsWith({ drive: { forks } }: DrivenPart, rig: Rig): DrivenPart["lifts"] {
    if (!forks) return null;
    let pieces: readonly boolean[] | undefined;
    return {
      pieces: () => (pieces ??= rig.piecesOf(forks.body)),
      loadOf: (hit) => { const id = this.host.partIdOf(hit); return id !== null && forkLoadOf(this.host.part(id)?.definition ?? {}) ? id : null; },
    };
  }

  private straight({ followers }: DrivenPart): Record<string, number> {
    return followers ? driveAtRest(followers) : {};
  }

  private followControls(id: string, peer: PeerDrive, rig: Rig, seconds: number): boolean {
    const values = this.play.valuesOf(id);
    const definition = this.host.part(id)?.definition;
    const next: Record<string, number> = {};
    for (const control of this.driven.get(id)?.drive.controls ?? []) {
      const to = peer.controls[control.param];
      const limits = definition && driveControlLimits(definition, control);
      if (to === undefined || !limits) continue;
      const from = this.controlAt(id, control.param, limits);
      if (!peer.by && this.play.goalOf(id, control.param) !== this.play.valuesOf(id)[control.param]) {
        // Someone worked it after the driver got off, so that is the later word.
        peer.controls = Object.fromEntries(Object.entries(peer.controls).filter(([param]) => param !== control.param));
        continue;
      }
      if (from === to) continue;
      const near = peer.first || Math.abs(to - from) < THERE * (limits.max - limits.min);
      next[control.param] = near ? to : from + (to - from) * (1 - Math.exp(-seconds * FOLLOW_RATE));
    }
    if (Object.keys(next).length === 0) return false;
    if (!rig.pose({ ...values, ...next })) {
      // Its joints won't go there in this copy of the model, so it stays.
      peer.controls = {};
      return false;
    }
    this.play.put(id, next);
    return true;
  }

  /** Someone else has the seat: step down beside it, or back to where they got on. */
  private giveUp(ride: Ride, walker: GameWalkController): void {
    if (this.getOff(ride, walker)) return;
    const { eyeHeight = 0 } = walker.pose() ?? {};
    walker.stepOff(ride.from.clone().setY(ride.from.y - eyeHeight));
    this.endRide(walker);
  }

  private getOn(id: string, walker: GameWalkController, camera: THREE.Camera): boolean {
    const peer = this.peers.get(id);
    const drive = this.driveOf(id);
    const rig = this.rig(id);
    if (!drive || !rig || peer?.by) return false;
    const driven = this.driven.get(id) ?? this.approached.get(id) ?? DrivenPart.of(id, drive, rig);
    if (!driven) return false;
    const shown = rig.shown();
    if (!rig.show(this.root)) return false;
    if (!shown) this.host.settled();
    // Whatever goes along with it is drawn now, and can run into things too.
    this.fit(driven, rig);
    const keys = new Set<string>();
    const press = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return;
      keys.add(e.code);
    };
    const release = (e: KeyboardEvent) => { keys.delete(e.code); };
    const drop = () => keys.clear();
    const page = typeof window === "undefined" ? null : window;
    page?.addEventListener("keydown", press);
    page?.addEventListener("keyup", release, { capture: true });
    const stopWatching = page && onWalkFocusLost(page, drop);
    this.driven.set(id, driven);
    this.loads.boarded();
    if (peer) {
      // It was still on its way to where they left it.
      if (driven.follow(peer.to, peer.floor, 0, true)) rig.carry(driven.carry);
      rig.castShadows(true);
      this.peers.delete(id);
    }
    this.ride = {
      driven, keys, controls: driveControls(drive), from: camera.position.clone(), aboard: 0, yaw: driven.yaw(), steer: 0, eye: new THREE.Vector3(Infinity, Infinity, Infinity), rolling: false, redrawn: false, contactStop: null,
      stop: () => {
        page?.removeEventListener("keydown", press);
        page?.removeEventListener("keyup", release, { capture: true });
        stopWatching?.();
      },
    };
    // What it runs into doesn't include itself.
    walker.setMovers(this.movers());
    driven.putHere([...this.loads.fromOthers(id)].flatMap((load) => this.rigs.get(load)?.meshes ?? []));
    driven.people = this.others();
    if (!driven.start((radius) => this.around(driven, walker, radius))) {
      this.endRide(walker);
      return false;
    }
    walker.ride(driven.yaw());
    this.sinceAim = Infinity;
    return true;
  }

  /** Where the other people in the walk stand. */
  private others(): readonly THREE.Vector3[] {
    return (this.host.people?.() ?? []).map(({ feet }) => feet);
  }

  /** Step down beside it, wherever there is room to stand. False when there is none. */
  private getOff(ride: Ride, walker: GameWalkController): boolean {
    const room = this.landing(ride.driven, walker);
    if (!room) return false;
    walker.stepOff(room);
    this.endRide(walker);
    return true;
  }

  /**
   * Where someone who gets off stands: on the ground beside it when that is a
   * short way down, else on a floor beside it at the height they are at, else
   * on what they drive it from, if they stand to drive. Null when none has room.
   */
  private landing(driven: DrivenPart, walker: GameWalkController): THREE.Vector3 | null {
    const body = { eyeHeightM: walker.pose()?.eyeHeight ?? 0, radiusM: 0.3 };
    const from = driven.middle(this.middle).clone();
    // What is on its forks is left out of what it could meet, but nobody gets off inside it.
    const load = this.loads.on(driven.id);
    const carried = (load !== null && this.rig(load)?.meshes) || [];
    const beside = (at: THREE.Vector3, up: number, across: readonly number[]) => {
      for (const clear of across) for (const spot of driven.beside(clear, up)) {
        const near = walker.collidersNear(spot.x, spot.z, Math.hypot(spot.x - at.x, spot.z - at.z) + 0.5);
        const room = findRoom(near, spot, at, body);
        if (room && (carried.length === 0 || roomAt([...near, ...carried], spot, body))) return room;
      }
      return null;
    };
    if (driven.drive.onFoot) {
      const here = driven.footing(this.eye).clone();
      const room = roomAt(walker.collidersNear(here.x, here.z, 0.5), here, body);
      if (room) return room;
    }
    const { footUp } = driven;
    const down = footUp > CLIMB_DOWN_M ? null : beside(from, 0, [BESIDE_M]);
    if (down || footUp < STEP_DOWN_M) return down;
    const stands = driven.footing(this.eye).clone();
    const across = beside(from.setY(stands.y), footUp, ACROSS_M);
    if (across || !driven.drive.standing) return across;
    return roomAt([...this.rig(driven.id)?.meshes ?? [], ...walker.collidersNear(stands.x, stands.z, 0.5)], stands, body);
  }

  private endRide(walker: GameWalkController | null): void {
    const { ride } = this;
    if (!ride) return;
    this.ride = null;
    ride.stop();
    ride.driven.state = { ...ride.driven.state, speedMmPerSec: 0 };
    this.lastSaid = this.driveState(ride.driven, 0);
    if (walker && (ride.driven.followers?.steered || ride.driven.followers?.strokes)) this.straightening.add(ride.driven.id);
    if (ride.rolling) this.rig(ride.driven.id)?.castShadows(true);
    if (!walker) return;
    if (ride.rolling) this.host.settled();
    walker.setMovers(this.movers());
    walker.unsettle();
    this.sinceAim = Infinity;
  }

  /** Where a control stands now: what play or the model says, else its parameter's default. */
  private controlAt(id: string, param: string, limits: { readonly min: number }): number {
    const at = this.play.valuesOf(id)[param] ?? this.host.part(id)?.definition.instanceParams.find((p) => p.name === param)?.default;
    return typeof at === "number" ? at : limits.min;
  }

  private around(driven: DrivenPart, walker: GameWalkController, radius: number): THREE.Object3D[] {
    const { x, z } = driven.middle(this.middle);
    return walker.collidersNear(x, z, radius);
  }

  /** What is drawn near a part being driven and is where the model has it. */
  private nearIds(driven: DrivenPart): string[] {
    const { x, z } = driven.middle(this.middle);
    return [...this.host.drawnNear?.(x, z, driven.reach()) ?? []].filter((id) => !this.driven.has(id) && this.play.atHome(id));
  }

  /** One frame at the wheel. True when anything moved. */
  private drive(ride: Ride, seconds: number, walker: GameWalkController): boolean {
    const { driven, controls, keys } = ride;
    const { id } = driven;
    const rig = this.rig(id);
    if (!rig) return false;
    const near = (radius: number) => this.around(driven, walker, radius);
    driven.people = this.others();
    driven.guard = this.guardOf(driven, rig);
    const straight = this.straight(driven);
    const was = this.play.valuesOf(id);
    if (ride.redrawn) driven.lookRound(near);
    let worked = false;
    const oldStop = ride.contactStop;
    ride.contactStop = null;
    const forks = driven.drive.forks && driven.guard ? this.host.driveCheck?.(id)?.forks : null;
    for (const control of controls) {
      const direction = Number(keys.has(`Key${control.keys[0]}`)) - Number(keys.has(`Key${control.keys[1]}`));
      const definition = direction ? this.host.part(id)?.definition : undefined;
      const limits = definition && driveControlLimits(definition, control);
      if (!limits) continue;
      const values = this.play.valuesOf(id);
      const value = this.controlAt(id, control.param, limits);
      const whole = stepDriveControl(control, value, direction, seconds, limits);
      if (whole === value) {
        if (forks) this.loads.atEnd({ driven, rig }, { ...values, [control.param]: value }, { ...values, [control.param]: stepDriveControl(control, value, -direction, seconds, limits) });
        continue;
      }
      const valuesAt = (part: number) => ({ ...values, ...straight, [control.param]: value + (whole - value) * part });
      const people = rig.clearOf(driven.people, valuesAt);
      const free = people === 1 ? whole : value + (whole - value) * people;
      if (forks && people < 1) this.loads.someone();
      // The exact fork/load reader needs the person-limited request, not
      // a stroke ending a hair before contact. Its result is still deferred.
      const planned = forks && free !== value ? this.loads.work({
        driven, rig, forks, near: near(driven.reach()), people: driven.people, nearIds: this.nearIds(driven),
        valuesAt: (part) => ({ ...rig.part.values, ...values, [control.param]: value + (free - value) * part }),
      }) : null;
      const plannedShare = people * (planned?.share ?? 1);
      const hit = this.jointHit(id, (share) => valuesAt(share * plannedShare), planned?.forkContact);
      const stopped = hit !== null && hit.share < 1;
      if (stopped) ride.contactStop = this.describeHit(hit);
      // If any other solid wins, the deferred load acquisition must not commit.
      const met = stopped ? null : planned;
      const next = value + (whole - value) * plannedShare * (hit?.share ?? 1);
      // Something is in its way, or its joints won't go there: it stays.
      const stationary = driven.drive.topSpeedMmPerSec === 0;
      const before = stationary ? rig.meshes.map((mesh) => mesh.matrixWorld.clone()) : [];
      const priorReach = driven.reach();
      const were = driven.pieces();
      const goes = next !== value && rig.pose({ ...values, [control.param]: next });
      if (goes) this.fit(driven, rig);
      const linear = stationary && !!definition && straightControl(definition, control.param);
      const contact = goes && stationary ? stationaryContact(rig.meshes, before, near(Math.max(priorReach, driven.reach())), linear, !linear && definition ? movingBodies(definition, control.param) : undefined, (mesh) => rig.rollHeight(mesh)) : "allowed";
      const went = goes && contact === "allowed" && driven.mayWork(were, near, met?.answered);
      if (went) {
        this.play.put(id, { [control.param]: next });
        this.loads.follow(id);
        worked = true;
      } else if (goes) {
        if (contact !== "allowed") ride.contactStop = contact === "unknown" ? "Stopped: contact depth not proven" : "Stopped: control would deepen contact";
        rig.pose(values);
        this.fit(driven, rig);
        this.loads.stopped(driven.against !== null && "side" in driven.against && driven.against.side === "under");
      }
      if (!met || (goes && !went)) continue;
      if (!met.then) this.loads.free();
      else {
        met.then();
        // It took a load on or put one off, so other things are in its way now.
        this.fit(driven, rig);
        walker.setMovers(this.movers());
        this.sinceAim = Infinity;
        worked = true;
      }
    }
    if (ride.contactStop !== oldStop) this.sinceAim = Infinity;
    if (ride.redrawn || worked) driven.recheckStop(near);
    ride.redrawn = false;
    const { throttle, steer, brake } = walker.steering();
    ride.steer = steer;
    const moved = driven.step({ throttle, steer, brake }, seconds, near);
    if (moved) {
      rig.carry(driven.carry);
      this.loads.follow(id);
      if (driven.state.speedMmPerSec !== 0) this.loads.rolled();
    }
    const turned = this.turnWheels(driven, rig, { ...driven.travel, steer }, was);
    const rolling = driven.state.speedMmPerSec !== 0 || turned;
    if (rolling !== ride.rolling) {
      ride.rolling = rolling;
      rig.castShadows(!rolling || this.host.shadowsFollow?.() === true);
      this.host.settled();
    }
    const boarding = ride.aboard < 1;
    const yaw = driven.yaw();
    // A platform going up, or a cab turning, takes the driver along though the part stands still.
    if (!boarding && yaw === ride.yaw && driven.eye(this.eye).equals(ride.eye)) return moved || worked || turned;
    ride.eye.copy(driven.eye(this.eye));
    ride.aboard = Math.min(1, ride.aboard + seconds / BOARD_SECONDS);
    walker.carry(this.eye.lerpVectors(ride.from, this.eye, THREE.MathUtils.smoothstep(ride.aboard, 0, 1)), yaw - ride.yaw);
    ride.yaw = yaw;
    return true;
  }

  /** The host's exact check of one step. What this walk has moved isn't where the model has it, so the look around has that alone. */
  private guardOf(driven: DrivenPart, rig: Rig): DrivenPart["guard"] {
    const check = this.host.driveCheck?.(driven.id);
    if (!check) return null;
    let near: readonly string[] | undefined;
    return (from, to, upMm) => check.step(from, to, rig.values, upMm, (near ??= this.nearIds(driven)), this.loads.places);
  }

  /** What stopped the part being driven. Without an exact check nothing is said, as before. */
  private stoppedBy({ id: truck, drive, against, guard, state }: DrivenPart): string | null {
    if (!against || !guard) return null;
    const named = (id: string) => this.host.nameOf?.(id) || "something";
    if ("found" in against) {
      const { obstacleId, loadId } = against.found;
      // A piece can be named for one thing or several, so its line has no verb to agree with it.
      const what = loadId === undefined ? `${against.found.piece} against` : `${named(loadId)} meets`;
      const away = Math.round(Math.hypot(state.xMm, state.yMm)).toLocaleString("en-US");
      return `${what.charAt(0).toUpperCase()}${what.slice(1)} ${named(obstacleId)}, ${away} mm from where it was placed`;
    }
    const id = this.host.partIdOf(against.hit);
    const what = id === null ? "something" : named(id);
    if (against.side === "over" && id !== null && drive.forks && forkLoadOf(this.host.part(id)?.definition ?? {}) && !this.host.driveCheck?.(truck)?.forks) return `Moves can't read these forks exactly, so they don't lift ${what}`;
    return against.side === "over" ? `Stopped under ${what}` : against.side === "under" ? `Stopped on ${what}` : `Stopped at ${what}. Moves can't say exactly where they touch`;
  }

  /** Someone else in the walk used a part: move it here too. Refused unless it is within their reach. */
  receive(id: string, interactionId: string, state: number, eye: THREE.Vector3, reached?: readonly UseState[], connection = "", order?: UseOrder): boolean {
    const use = this.interaction(id, interactionId);
    const stamp = this.play.canOrder(id) ? order : undefined;
    if (use?.trigger !== "use" || (stamp ? !stamp.eye : !this.near(id, [eye]))) return false;
    if (!(stamp ? this.play.orderedUse({ element: id, use: interactionId, value: state, order: stamp, lead: HAND_LEAD_SECONDS, ...(reached ? { reached } : {}) }) : this.play.use(id, interactionId, state, "peer", reached))) return false;
    this.took(id, use, connection);
    return true;
  }

  private driveOf(id: string): PartDrive | null {
    const definition = this.host.part(id)?.definition;
    return definition ? driveOf(definition) : null;
  }

  private interaction(id: string, interactionId: string): Usable | undefined {
    return this.usesOf(id).find((i) => i.id === interactionId);
  }

  /** Replay the same reach predicate against event-time geometry. One
   * temporary rig per replay, never attached to the live scene. */
  private orderedAdmission(id: string): { accepts(action: OrderedUse, values: Readonly<Record<string, ParamValue>>): boolean; close(): void } {
    const found = this.host.part(id);
    const rig = found && new Rig(this.host, found.part, found.definition);
    // A host's part bounds, when supplied, are the authored drawing.
    const authored = rig && this.host.bounds?.(id)?.clone();
    return {
      accepts: (action, values) => {
        const eye = action.order.eye;
        if (!rig || !eye || eye.some((n) => !Number.isFinite(n)) || !rig.pose(values)) return false;
        const box = rig.bounds();
        if (box.isEmpty() || ![...box.min.toArray(), ...box.max.toArray()].every(Number.isFinite)) return false;
        if (authored) box.union(authored);
        return !box.isEmpty() && box.distanceToPoint(new THREE.Vector3(...eye)) <= REACH_M + 0.5;
      },
      close: () => rig?.dispose(false),
    };
  }

  private near(id: string, eyes: readonly THREE.Vector3[], reach = REACH_M + 0.5): boolean {
    const box = this.host.bounds?.(id)?.clone() ?? new THREE.Box3();
    const drawn = this.rig(id)?.bounds();
    if (drawn && !drawn.isEmpty()) box.union(drawn);
    return !box.isEmpty() && eyes.some((eye) => box.distanceToPoint(eye) <= reach);
  }

  /** Advance one frame. True when something drawn changed. */
  step(seconds: number, walker: GameWalkController, camera: THREE.Camera, elapsed = seconds): boolean {
    // Leaving for somewhere else gets off first.
    if (this.ride && !walker.isRiding()) this.endRide(walker);
    const settles = this.loads.step(seconds);
    if (this.loadsHeard) {
      this.loadsHeard = false;
      const mine = this.ride && this.rig(this.ride.driven.id);
      if (this.ride && mine) this.fit(this.ride.driven, mine);
      walker.setMovers(this.movers());
      this.sinceAim = Infinity;
    }
    const came = this.loads.arrived();
    if (this.ride && came.length > 0) {
      const { driven } = this.ride;
      // One may have come to rest where this truck stands, sent before its driver heard where that is.
      driven.putHere(came.flatMap((id) => (this.loads.places.get(id)?.on === driven.id ? [] : this.rigs.get(id)?.meshes ?? [])));
      // Or it was what stopped it, and has gone.
      driven.recheckStop((radius) => this.around(driven, walker, radius));
      this.sinceAim = Infinity;
    }
    const followed = this.follow(seconds, walker) || settles;
    const drove = this.ride ? this.drive(this.ride, seconds, walker) : false;
    this.stand(walker);
    const eyes = () => [camera.position, ...(this.host.people?.() ?? []).map(({ feet }) => feet.clone().setY(feet.y + EYE_M))];
    const near = (id: string, mm: number) => this.host.near?.(id, mm, eyes()) ?? this.near(id, eyes(), mm * MM);
    if (this.play.inMotion() && this.host.jointCheck?.()) {
      const { paths, immediate, stationary } = this.play.preview(seconds, near);
      for (const id of this.driven.keys()) if (!paths.has(id)) {
        const values = this.play.valuesOf(id);
        paths.set(id, () => values);
        stationary.add(id);
      }
      const updatePaths = () => {
        this.paths = [...paths].map(([id, valuesAt]) => ({ id,
          valuesAt: share => valuesAt(Math.min(share, this.jointLimits.get(id) ?? 1)), ...(stationary.has(id) ? { stationary: true } : {}), ...this.carriage(id) }));
      };
      // Resolve reductions together, not in insertion order. A leader
      // stopped by a beam (or by a person) must not be predicted to move
      // away from its follower. Only the immediate single-use subset shares
      // this frame clock. A bounded nonconvergent plan pauses, not clears.
      if (immediate.size > 1) {
        for (const [id, use] of immediate) {
          const valuesAt = paths.get(id);
          if (valuesAt) this.jointLimits.set(id, this.peopleShare(id, use, valuesAt, walker));
        }
        let stable = false;
        for (let pass = 0; pass < 8; pass++) {
          updatePaths();
          const next = new Map(this.jointLimits);
          stable = true;
          for (const id of immediate.keys()) {
            const valuesAt = paths.get(id);
            const limit = this.jointLimits.get(id) ?? 1;
            const hit = valuesAt ? this.jointHit(id, valuesAt) : null;
            if (hit && hit.share < limit) {
              next.set(id, hit.share);
              if (limit - hit.share > 1e-9) stable = false;
            }
          }
          this.jointLimits = next;
          if (stable) break;
        }
        if (!stable) for (const id of immediate.keys()) this.jointLimits.set(id, 0);
      }
      updatePaths();
    }
    const { moved, settled } = this.play.step(seconds, near, (id, use, values) => this.clearOf(id, use, values, walker), elapsed);
    this.paths = [];
    this.jointLimits.clear();
    const drawn = moved.filter((id) => this.draw(id));
    for (const id of drawn) {
      const rig = this.rig(id);
      if (rig) this.driven.get(id)?.sit(rig);
    }
    if (drawn.length > 0) {
      walker.setMovers(this.movers());
      // What moved may be what the walker stands on.
      walker.unsettle();
    }
    if (settled && drawn.length > 0) this.host.settled();
    this.sinceAim += seconds;
    if (this.sinceAim >= AIM_SECONDS) {
      this.runNear(camera.position);
      this.aim(walker, camera);
    }
    const painted = this.paint.follow(this.ride && this.rig(this.ride.driven.id), this.ride?.driven.floorNow());
    for (const rig of this.flowing) rig.stepWater(seconds);
    return this.flowing.size > 0 || painted || drove || followed || moved.length > 0;
  }

  /** The model was drawn again: put the parts still in use back where play has them. */
  redraw(walker: GameWalkController): void {
    this.blocked.clear();
    this.paint.drop();
    for (const rig of this.rigs.values()) rig.dispose(false);
    this.flowing.clear();
    this.rigs.clear();
    this.standable = null;
    this.standingOn = null;
    this.followers = null;
    this.play.modelChanged();
    this.approached.clear();
    this.drivable = null;
    for (const [id, was] of this.driven) {
      const drive = this.driveOf(id);
      const rig = drive && this.rig(id);
      const driven = drive && rig && (was.drivenBy(drive, rig.definition) ? was : DrivenPart.of(id, drive, rig)?.goOnFrom(was));
      if (rig && driven && this.fit(driven, rig) && rig.show(this.root) && this.fit(driven, rig)) {
        // A fixed base stays in its placed frame. Marking it as carried would invalidate its rolling height.
        if (driven.drive.topSpeedMmPerSec !== 0) rig.carry(driven.carry);
        this.driven.set(id, driven);
        if (this.ride?.driven === was) this.ride = { ...this.ride, driven, controls: driveControls(drive), rolling: false, redrawn: true };
        continue;
      }
      this.driven.delete(id);
      this.peers.delete(id);
      if (this.ride?.driven !== was) continue;
      walker.stepOff(was.middle(this.middle));
      this.endRide(walker);
    }
    this.loads.redraw();
    // A truck may have lost its load.
    if (this.ride) { const rig = this.rig(this.ride.driven.id); if (rig) this.fit(this.ride.driven, rig); }
    for (const id of this.play.usedIds()) this.draw(id);
    walker.setMovers(this.movers());
    this.sinceAim = Infinity;
  }

  /** Put every part back and go on walking. What people turned on or off goes back too. */
  restart(walker: GameWalkController): void {
    const { ride, links } = this;
    // What they drive goes back too, so they get off it first.
    if (ride && !this.getOff(ride, walker)) {
      walker.stepOff(ride.driven.middle(this.middle));
      this.endRide(walker);
    }
    this.stop();
    if (links) {
      links.startOver();
      this.connect(links);
    }
    walker.setMovers([]);
    walker.invalidateColliders();
    this.host.settled();
  }

  stop(): void {
    this.blocked.clear();
    this.endRide(null);
    this.paint.drop();
    this.straightening.clear();
    this.lastSaid = undefined;
    this.peers.clear();
    this.driven.clear();
    this.moreLoads.clear();
    this.loads.clear();
    this.loadsHeard = false;
    this.approached.clear();
    this.drivable = null;
    for (const rig of this.rigs.values()) rig.dispose(true);
    this.flowing.clear();
    this.rigs.clear();
    this.standable = null;
    this.followers = null;
    this.standingOn = null;
    this.wasAirborne = false;
    this.lastFoot.set(Infinity, Infinity, Infinity);
    this.play.connect(null);
    this.links = null;
    this.play = this.newPlay();
    this.inHand.clear();
    this.prompt = null;
    this.met = null;
  }

  private movers(): THREE.Mesh[] {
    const ridden = this.ride?.driven.id;
    // What they have on their forks goes with them.
    const carried = ridden === undefined ? null : this.loads.on(ridden);
    return [...this.rigs.values()].flatMap((rig) => (rig.shown() && rig.part.id !== ridden && rig.part.id !== carried ? rig.meshes : []));
  }

  private rig(id: string): Rig | null {
    let rig = this.rigs.get(id);
    if (!rig) {
      const found = this.host.part(id);
      if (!found) return null;
      rig = new Rig(this.host, found.part, found.definition);
      rig.pose(this.play.valuesOf(id));
      this.rigs.set(id, rig);
    }
    return rig;
  }

  /** False when its bodies aren't what moves: it has a mover of its own, or isn't a part. */
  private draw(id: string): boolean {
    const uses = this.usesOf(id);
    if (uses.some((i) => i.mover !== undefined)) this.host.move?.(id, this.play.valuesOf(id));
    if (uses.every((i) => i.mover !== undefined)) return false;
    const rig = this.rig(id);
    if (!rig) return false;
    const shown = rig.shown();
    if (rig.show(this.root) && !shown) this.host.settled();
    rig.pose(this.play.valuesOf(id));
    if (rig.updateWater(this.root)) this.flowing.add(rig);
    else this.flowing.delete(rig);
    return true;
  }

  /** The interaction a hit on a part sets off, by the body that was hit. */
  private found(id: string, hit: THREE.Intersection, ray: THREE.Raycaster, trigger: string): Usable | null {
    // One with a point to aim at is found by that point (walk-use.ts), and getting on is `toDrive`'s to find.
    const able = this.usesOf(id).filter((i) => i.trigger === trigger && !i.aim && i.id !== DRIVE_USE_ID);
    if (able.length === 0) return null;
    let body: unknown = hit.object.userData.bodyId;
    // The still drawing is one mesh. Its bodies, posed but not shown, say which one this is.
    if (body === undefined && able.some((i) => i.body !== undefined)) {
      body = ray.intersectObjects(this.rig(id)?.meshes ?? [], false)[0]?.object.userData.bodyId;
    }
    return able.find((i) => i.body !== undefined && i.body === body) ?? able.find((i) => i.body === undefined) ?? null;
  }

  private aim(walker: GameWalkController, camera: THREE.Camera): void {
    this.sinceAim = 0;
    this.met = null;
    const eye = camera.position;
    if (this.ride) {
      const { driven: { id, drive }, controls, contactStop } = this.ride;
      const keys = controls.map((c) => ` · ${c.keys.join(" / ")} ${c.name}`).join("");
      const stopped = contactStop ?? this.loads.note ?? this.stoppedBy(this.ride.driven);
      const load = this.loads.on(id);
      this.prompt = { partId: id, interactionId: DRIVE_USE_ID, name: `${drive.name}${load === null ? "" : ` with ${this.host.nameOf?.(load) || load}`}${keys}${drive.topSpeedMmPerSec === 0 ? "" : " · Space Brake"}`, action: "Get off", at: eye.clone(), driving: { partId: id, name: drive.name, travels: drive.topSpeedMmPerSec !== 0, controls: controls.map(({ name, keys }) => ({ name, keys })), stopped }, ...(stopped ? { text: `Get off · ${stopped}` } : {}) };
      return;
    }
    this.ray.set(eye, camera.getWorldDirection(this.direction));
    this.ray.near = 0;
    this.ray.far = REACH_M;
    const hit = this.ray.intersectObjects(walker.collidersNear(eye.x, eye.z, REACH_M), false)[0];
    const id = hit ? this.host.partIdOf(hit) : null;
    const interaction = hit && id !== null ? this.found(id, hit, this.ray, "use") : null;
    // A body with a use of its own is used. Anywhere else on a part to drive, open sides included, a person gets on.
    const ahead = interaction?.body === undefined
      ? this.toDrive(walker, this.ray.ray.clone(), hit && id !== null && this.driveOf(id) ? REACH_M : hit?.distance ?? REACH_M)
        // Up on a platform they see over its rails, so with nothing else to use it is what they stand on.
        ?? (interaction ? null : this.toDrive(walker, new THREE.Ray(eye.clone(), DOWN), REACH_M, true))
      : null;
    const driver = ahead && this.peers.get(ahead.id)?.by;
    if (ahead && driver) {
      const text = `${driver.name} is driving`;
      this.prompt = { partId: ahead.id, interactionId: DRIVE_USE_ID, name: ahead.drive.name, action: text, text, at: eye.clone(), idle: true };
      return;
    }
    if (ahead) {
      this.prompt = { partId: ahead.id, interactionId: DRIVE_USE_ID, name: ahead.drive.name, action: ahead.drive.topSpeedMmPerSec === 0 ? "Operate" : "Drive", at: eye.clone().addScaledVector(this.direction, ahead.away) };
      return;
    }
    if (!hit || id === null || !interaction) {
      this.prompt = null;
      if (hit && id !== null) this.met = metAt(id, hit, eye);
      return;
    }
    const without = this.play.able(id, interaction) ? null : this.host.without?.(id);
    this.prompt = {
      partId: id,
      interactionId: interaction.id,
      name: interaction.name,
      action: without ?? interactionAction(interaction, this.play.stateIndex(id, interaction)) ?? "Press",
      at: hit.point,
      ...(without ? { idle: true } : {}),
      ...(this.blocked.has(id) ? { text: `${interaction.name} · ${this.blocked.get(id)}` } : {}),
      ...(interaction.level ? { text: `${interaction.name}: ${this.play.valueOf(id, interaction)}${interaction.level.unit ?? ""} · − / +` } : {}),
      ...(this.host.part(id)?.definition.interactions || this.host.part(id)?.definition.positions ? {} : { contributed: true }),
    };
  }

  /** The nearest part to drive that `ray` looks at within `reach`. `standing`: only those driven standing up. */
  private toDrive(walker: GameWalkController, ray: THREE.Ray, reach: number, standing = false): { readonly id: string; readonly drive: PartDrive; readonly away: number } | null {
    this.drivable ??= new WalkNear(this.toDriveAt());
    let best: { readonly id: string; readonly drive: PartDrive; readonly away: number } | null = null;
    // What someone drove off is wherever they left it.
    const near = new Set([...this.drivable.within(this.middle.set(ray.origin.x, 0, ray.origin.z), NEAR_M).map(({ id }) => id), ...this.driven.keys()]);
    for (const id of near) {
      const drive = this.driveOf(id);
      if (!drive || (standing && !drive.standing)) continue;
      let at = this.driven.get(id) ?? this.approached.get(id);
      if (at === undefined) {
        const rig = this.rig(id);
        at = rig && DrivenPart.of(id, drive, rig);
        this.approached.set(id, at);
      }
      const away = at?.lookedAt(ray) ?? Infinity;
      if (away <= Math.min(reach, best?.away ?? Infinity) && this.drawn(id, walker)) best = { id, drive, away };
    }
    return best;
  }

  private *toDriveAt(): Generator<WalkUsable> {
    for (const id of this.host.partIds()) {
      const found = this.host.part(id);
      if (!found || !driveOf(found.definition)) continue;
      const { x, y } = found.part.position;
      yield { id, point: new THREE.Vector3(x * MM, 0, -y * MM), standoff: 0, visible: () => true };
    }
  }

  /** Whether the walk shows this part: a view can hide it, and a look through its open sides hits nothing of it. */
  private drawn(id: string, walker: GameWalkController): boolean {
    const rig = this.rig(id);
    if (!rig || rig.shown()) return rig !== null;
    if (!rig.touch(this.ray)) return false;
    const { x, z } = this.ray.ray.origin;
    return this.ray.intersectObjects(walker.collidersNear(x, z, 0.1), false).some((hit) => this.host.partIdOf(hit) === id);
  }

  /** Whether what was hit is made for climbing: a net, a climbing wall. Its own grip says how hands hold it. */
  climbable(hit: THREE.Intersection, ray: THREE.Raycaster): ClimbedPart | null {
    const id = this.host.partIdOf(hit);
    const climbed = id === null ? null : this.found(id, hit, ray, "climb");
    if (id === null || !climbed) return null;
    return climbed.grip ? { hold: (near) => this.rig(id)?.hold(climbed, this.play.valuesOf(id), { at: 0, turn: 1, eye: near, facing: near }, Infinity) ?? null } : {};
  }

  /** Feet coming down on something set off its `stand` interactions, once until they leave it. */
  private stand(walker: GameWalkController): void {
    this.standable ??= new Set([...(this.host.usableIds?.() ?? this.host.partIds())].filter((id) => this.usesOf(id).some((i) => i.trigger === "stand")));
    if (this.standable.size === 0) return;
    const foot = walker.standingAt();
    if (!foot) {
      this.wasAirborne = true;
      this.standingOn = null;
      return;
    }
    if (!this.wasAirborne && Math.hypot(foot.x - this.lastFoot.x, foot.z - this.lastFoot.z) < FOOT_MOVE_M) return;
    this.wasAirborne = false;
    this.lastFoot.set(foot.x, foot.y, foot.z);
    this.ray.set(new THREE.Vector3(foot.x, foot.y + 0.1, foot.z), DOWN);
    this.ray.near = 0;
    this.ray.far = 0.3;
    const hit = this.ray.intersectObjects(walker.collidersNear(foot.x, foot.z, 0.35), false)[0];
    const id = hit ? this.host.partIdOf(hit) : null;
    const interaction = hit && id !== null && this.standable.has(id) ? this.found(id, hit, this.ray, "stand") : null;
    const on = id !== null && interaction ? `${id}\n${interaction.id}` : null;
    if (on === this.standingOn) return;
    this.standingOn = on;
    if (id === null || !interaction) return;
    this.play.use(id, interaction.id, 1);
    if (interaction.bounceMm !== undefined && !walker.isCrouched()) walker.launch(bounceSpeedMps(interaction.bounceMm, walker.gravityMmPerSec2()));
  }
}
