import * as THREE from "three";
import { isLineSegments, isMesh } from "./scene-objects";
import {
  bounceSpeedMps,
  interactionAction,
  INTERACTION_REACH_MM,
  mountPoint,
  partBodyPoses,
  PartPlay,
  playInteractions,
  type PartInstance,
  type PartInteraction,
  type PartTypeDefinition,
} from "@permitzip/bim-kernel";
import type { GameWalkController } from "./game-walk";
import type { PartBodySolid } from "./native-geometry";

const MM = 0.001;
const REACH_M = INTERACTION_REACH_MM * MM;
/** What a walker faces is looked up this often. A person can't read a prompt faster, and a ray each frame would buy nothing. */
const AIM_SECONDS = 0.1;
/** A person standing still is on the same thing as before. */
const FOOT_MOVE_M = 0.02;
const DOWN = new THREE.Vector3(0, -1, 0);

/** What a person walking could do now: "Open" the "Panel door". */
export interface WalkPrompt {
  readonly partId: string;
  readonly interactionId: string;
  readonly name: string;
  readonly action: string;
  /** Where the walker's hand goes, in the scene. */
  readonly at: THREE.Vector3;
}

/** A part someone used, and the state they sent it to. */
export interface WalkPartUse {
  readonly prompt: WalkPrompt;
  readonly state: number;
}

/** What play needs from the scene that draws the model. */
export interface WalkPlayHost {
  part(id: string): { readonly part: PartInstance; readonly definition: PartTypeDefinition } | null;
  partIds(): Iterable<string>;
  /** The part a hit belongs to, null for anything else. */
  partIdOf(hit: THREE.Intersection): string | null;
  /** The part body by body, each as it was drawn. Empty when it can't be drawn that way. */
  solids(part: PartInstance): readonly PartBodySolid[];
  mesh(solid: PartBodySolid): THREE.Mesh;
  /** Hide the part's still drawing. Returns what brings it back; empty when nothing of it is showing. */
  hide(id: string): readonly (() => void)[];
  /** A part came to rest somewhere new, or its drawing was swapped. */
  settled(): void;
}

/** A used part drawn as separate bodies, so moving one is a matrix and no new geometry. */
class Rig {
  readonly meshes: THREE.Mesh[] = [];
  private readonly place = new THREE.Matrix4();
  private readonly unplace: THREE.Matrix4;
  private readonly bodies = new Map<string, THREE.Mesh[]>();
  private restore: readonly (() => void)[] | null = null;

  constructor(private readonly host: WalkPlayHost, readonly part: PartInstance, private readonly definition: PartTypeDefinition) {
    for (const solid of host.solids(part)) {
      const mesh = host.mesh(solid);
      mesh.updateMatrix();
      mesh.matrixAutoUpdate = false;
      mesh.userData.placed = mesh.matrix.clone();
      mesh.userData.bodyId = solid.bodyId;
      this.meshes.push(mesh);
      const body = this.bodies.get(solid.bodyId);
      if (body) body.push(mesh);
      else this.bodies.set(solid.bodyId, [mesh]);
    }
    // The part's own frame (millimetres, Z up) to the frame its meshes are in (metres, Y up), mounted.
    const [x, y, z] = ([[1, 0, 0], [0, 1, 0], [0, 0, 1]] as const).map((axis) => {
      const [ax, ay, az] = mountPoint(part.mount, axis);
      return new THREE.Vector3(ax, az, -ay).multiplyScalar(MM);
    });
    if (x && y && z) this.place.makeBasis(x, y, z);
    this.unplace = this.place.clone().invert();
  }

  /** Put every body where these values place it. False when the part can't stand there. */
  pose(values: PartInstance["values"]): boolean {
    let poses: ReturnType<typeof partBodyPoses>;
    try {
      poses = partBodyPoses(this.definition, values);
    } catch {
      // A joint at its limit: the part jams where it is.
      return false;
    }
    for (const body of poses) {
      const meshes = this.bodies.get(body.id);
      if (!meshes) continue;
      const moved = new THREE.Matrix4().fromArray(body.transform).premultiply(this.place).multiply(this.unplace);
      for (const mesh of meshes) {
        const placed: unknown = mesh.userData.placed;
        if (placed instanceof THREE.Matrix4) mesh.matrix.multiplyMatrices(placed, moved);
        mesh.updateMatrixWorld(true);
      }
    }
    return true;
  }

  shown(): boolean {
    return this.restore !== null;
  }

  /** Swap the part's still drawing for this one. False when the part isn't showing. */
  show(root: THREE.Object3D): boolean {
    if (this.restore) return true;
    if (this.meshes.length === 0) return false;
    const restore = this.host.hide(this.part.id);
    if (restore.length === 0) return false;
    this.restore = restore;
    root.add(...this.meshes);
    return true;
  }

  /** `restoreStill` is false when the still drawing has itself been replaced. */
  dispose(restoreStill: boolean): void {
    if (restoreStill) for (const back of this.restore ?? []) back();
    this.restore = null;
    for (const mesh of this.meshes) {
      mesh.removeFromParent();
      mesh.traverse((o) => {
        if (isMesh(o) || isLineSegments(o)) o.geometry.dispose();
      });
    }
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
export class WalkPlay {
  readonly root = new THREE.Group();
  private play: PartPlay;
  private readonly rigs = new Map<string, Rig>();
  private readonly ray = new THREE.Raycaster();
  private readonly direction = new THREE.Vector3();
  private sinceAim = Infinity;
  private prompt: WalkPrompt | null = null;
  private standable: ReadonlySet<string> | null = null;
  private readonly lastFoot = new THREE.Vector3(Infinity, Infinity, Infinity);
  private standingOn: string | null = null;
  private wasAirborne = false;

  constructor(private readonly host: WalkPlayHost) {
    this.root.name = "walk-play";
    this.play = this.newPlay();
  }

  private newPlay(): PartPlay {
    return new PartPlay((id) => {
      const found = this.host.part(id);
      return found && { definition: found.definition, values: found.part.values };
    }, () => this.host.partIds());
  }

  /** What the walker would do by pressing the use key now. */
  current(): WalkPrompt | null {
    return this.prompt;
  }

  /** Use what the walker faces. Null when they face nothing they can use. */
  use(walker: GameWalkController, camera: THREE.Camera): WalkPartUse | null {
    // The walker may have turned since the last look.
    this.aim(walker, camera);
    const prompt = this.prompt;
    if (!prompt || !this.play.use(prompt.partId, prompt.interactionId)) return null;
    this.sinceAim = Infinity;
    const interaction = this.interaction(prompt.partId, prompt.interactionId);
    return { prompt, state: interaction ? Math.max(0, this.play.stateIndex(prompt.partId, interaction)) : 0 };
  }

  /** Someone else in the walk used a part: move it here too. Refused unless it is within their reach. */
  receive(id: string, interactionId: string, state: number, eye: THREE.Vector3): boolean {
    if (this.interaction(id, interactionId)?.trigger !== "use" || !this.near(id, eye)) return false;
    return this.play.use(id, interactionId, state);
  }

  private interaction(id: string, interactionId: string): PartInteraction | undefined {
    const definition = this.host.part(id)?.definition;
    return definition && playInteractions(definition).find((i) => i.id === interactionId);
  }

  private near(id: string, eye: THREE.Vector3): boolean {
    const box = new THREE.Box3();
    for (const mesh of this.rig(id)?.meshes ?? []) {
      mesh.updateMatrixWorld(true);
      box.expandByObject(mesh);
    }
    return !box.isEmpty() && box.distanceToPoint(eye) <= REACH_M + 0.5;
  }

  /** Advance one frame. True when something drawn changed. */
  step(seconds: number, walker: GameWalkController, camera: THREE.Camera): boolean {
    this.stand(walker);
    const { moved, settled } = this.play.step(seconds);
    for (const id of moved) this.draw(id);
    if (moved.length > 0) {
      walker.setMovers(this.movers());
      // What moved may be what the walker stands on.
      walker.unsettle();
    }
    if (settled) this.host.settled();
    this.sinceAim += seconds;
    if (this.sinceAim >= AIM_SECONDS) this.aim(walker, camera);
    return moved.length > 0;
  }

  /** The model was drawn again: put the parts still in use back where play has them. */
  redraw(walker: GameWalkController): void {
    for (const rig of this.rigs.values()) rig.dispose(false);
    this.rigs.clear();
    this.standable = null;
    this.standingOn = null;
    this.play.modelChanged();
    for (const id of this.play.usedIds()) this.draw(id);
    walker.setMovers(this.movers());
    this.sinceAim = Infinity;
  }

  stop(): void {
    for (const rig of this.rigs.values()) rig.dispose(true);
    this.rigs.clear();
    this.standable = null;
    this.standingOn = null;
    this.wasAirborne = false;
    this.lastFoot.set(Infinity, Infinity, Infinity);
    this.play = this.newPlay();
    this.prompt = null;
  }

  private movers(): THREE.Mesh[] {
    return [...this.rigs.values()].flatMap((rig) => (rig.shown() ? rig.meshes : []));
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

  private draw(id: string): void {
    const rig = this.rig(id);
    if (!rig) return;
    const shown = rig.shown();
    if (rig.show(this.root) && !shown) this.host.settled();
    rig.pose(this.play.valuesOf(id));
  }

  /** The interaction a hit on a part sets off, by the body that was hit. */
  private found(id: string, hit: THREE.Intersection, ray: THREE.Raycaster, trigger: string): PartInteraction | null {
    const definition = this.host.part(id)?.definition;
    const able = definition ? playInteractions(definition).filter((i) => i.trigger === trigger) : [];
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
    const eye = camera.position;
    this.ray.set(eye, camera.getWorldDirection(this.direction));
    this.ray.near = 0;
    this.ray.far = REACH_M;
    const hit = this.ray.intersectObjects(walker.collidersNear(eye.x, eye.z, REACH_M), false)[0];
    const id = hit ? this.host.partIdOf(hit) : null;
    const interaction = hit && id !== null ? this.found(id, hit, this.ray, "use") : null;
    if (!hit || id === null || !interaction) {
      this.prompt = null;
      return;
    }
    this.prompt = {
      partId: id,
      interactionId: interaction.id,
      name: interaction.name,
      action: interactionAction(interaction, this.play.stateIndex(id, interaction)) ?? "Press",
      at: hit.point,
    };
  }

  /** Feet coming down on something set off its `stand` interactions, once until they leave it. */
  private stand(walker: GameWalkController): void {
    this.standable ??= new Set([...this.host.partIds()].filter((id) => {
      const found = this.host.part(id);
      return found !== null && playInteractions(found.definition).some((i) => i.trigger === "stand");
    }));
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
    if (interaction.bounceMm !== undefined && !walker.isCrouched()) walker.launch(bounceSpeedMps(interaction.bounceMm));
  }
}
