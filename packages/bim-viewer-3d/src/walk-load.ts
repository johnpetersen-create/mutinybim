import { FORKS_IN_SHARE, forkLoadOf, mat4Of, MAX_SAID_LOADS, type LiftRefusal, type LoadPlace, type PartInstance, type PartTypeDefinition, type ResolvedBody, type SaidLoads } from "@permitzip/bim-kernel";
import * as THREE from "three";
import type { OBB } from "three/examples/jsm/math/OBB.js";
import type { DrivenPart } from "./walk-drive";
import type { DriveForks, ForkScene } from "./walk-guard";
import { clearOfPeople } from "./walk-people";
import { hasTriangles, trianglesIn, type DrawnTriangle } from "./walk-touch";

const MM = 0.001;
/** The building in millimetres, Z up, to the scene in metres, Y up. */
const TO_SCENE = new THREE.Matrix4().set(MM, 0, 0, 0, 0, 0, MM, 0, 0, -MM, 0, 0, 0, 0, 0, 1);
/** What a load stands on is felt for this far in from its corners. */
const CORNER_MM = 100;
/** A corner this close to something stands on it. */
const STANDS_M = 0.005;
/** A load may go this far into the side of what only the look around finds, as the truck may (walk-drive.ts). */
const ASIDE_MM = 20;
/** Something this far in from the edge of a load's top is on it, and not beside it. */
const EDGE_MM = 5;
/** Rays start this far inside the load. */
const INSIDE_M = 0.05;
/** Someone this near its top stands on it. */
const FEET_M = 0.2;
/** A load that settles level, or that someone else moved, is drawn there within this. */
const SETTLE_SECONDS = 0.2;
const DOWN = new THREE.Vector3(0, -1, 0);
const UP = new THREE.Vector3(0, 1, 0);

/** A part drawn body by body, as walk-play.ts has it. */
export interface DrawnPart {
  readonly part: PartInstance;
  readonly definition: PartTypeDefinition;
  readonly posed: readonly ResolvedBody[];
  readonly partToScene: THREE.Matrix4 | null;
  bodyAt(id: string, values: PartInstance["values"]): ResolvedBody["transform"] | null;
  boxes(sceneToFrame: THREE.Matrix4): THREE.Box3[];
  solid(sceneToFrame: THREE.Matrix4): readonly OBB[] | null;
  carry(by: THREE.Matrix4): void;
  /** Points on top of a body, near its corners, before anything carries the part. */
  tops(id: string): THREE.Vector3[];
  /** Which of the pieces that `boxes` lists belong to this body. */
  piecesOf(id: string): readonly boolean[];
  castShadows(on: boolean): void;
  show(root: THREE.Object3D): boolean;
}

/** What is on a truck's forks, as the truck meets things with it. */
export interface Cargo {
  readonly boxes: readonly THREE.Box3[];
  readonly solid: readonly OBB[];
}

/** A page of the greeting for one truck. Keep only unsent ids so the next pose uses current placements. */
export interface LoadPage {
  readonly pending: ReadonlySet<string> | undefined;
  readonly rest: Set<string>;
}

interface LoadHost {
  readonly root: THREE.Object3D;
  rig(id: string): DrawnPart | null;
  /** The part driven, with where it is. */
  driven(id: string): DrivenPart | null;
  nameOf(id: string): string;
  partIdOf(hit: THREE.Intersection): string | null;
  settled(): void;
}

/** One move of a truck's controls, asked for by its driver. */
export interface ForkMove extends Pick<ForkScene, "valuesAt" | "nearIds"> {
  readonly driven: DrivenPart;
  readonly rig: DrawnPart;
  readonly forks: DriveForks;
  readonly near: readonly THREE.Object3D[];
  readonly people: readonly THREE.Vector3[];
}

/** The last that is known of where a load is: who moved it there, and when. */
interface Word {
  readonly place: LoadPlace;
  /** The truck that moved it, whose driver tells others where it is. None: it is back where the model has it. */
  readonly by: string | null;
  readonly when: number;
  /** What was known before, to go back to if this turns out to be known to nobody else. */
  readonly before: Word | null;
}

interface Shown extends Word {
  /** Moved in this drive, and not heard back from anyone yet. */
  mine: boolean;
  /** The load's own frame to the scene, as it is drawn now. */
  readonly at: THREE.Matrix4;
  from: THREE.Matrix4 | null;
  left: number;
  /** What it looked like when it was first moved. Another shape goes back to where the model has it. */
  readonly shape: string;
}

const shapeOf = ({ part: { values, mount }, definition: { geometry, model } }: Pick<DrawnPart, "part" | "definition">) => JSON.stringify([geometry, model, values, mount]);
const samePlace = (a: LoadPlace | undefined, b: LoadPlace) => a?.on === b.on && a.at.every((n, i) => n === b.at[i]);
const wordOf = ({ place, by, when, before }: Word): Word => ({ place, by, when, before });
/** Whether a word on a load stands against a newer one. Everyone picks the same, in whatever order they hear them. */
const outdone = (when: number, by: string, has: Word) => has.by !== null && (when < has.when || (when === has.when && by > has.by));
const hitOf = ({ mesh: object, faceIndex, corners: [point] }: DrawnTriangle): THREE.Intersection => ({ distance: 0, point, object, faceIndex });

/**
 * The loads that forks have moved in this walk: which are on a truck, where
 * the others were set down, and how each is drawn. Whether forks lift one and
 * what it meets is asked of an exact check (walk-guard.ts); without one
 * nothing is lifted. Nothing here edits the model, and none of it runs while
 * no load has been moved and no forks are worked.
 */
export class WalkLoads {
  readonly places = new Map<string, LoadPlace>();
  private readonly shown = new Map<string, Shown>();
  private readonly ray = new THREE.Raycaster();
  /** What to tell the driver of the last thing their forks did or wouldn't do. */
  note: string | null = null;
  /** Loads that someone else moved, or that went back, and that have just come to rest. */
  private readonly came = new Set<string>();
  /** It says a load is down, which stays said while the forks go on down without it. */
  private landed = false;

  constructor(private readonly host: LoadHost) {}

  /** The load on this truck's forks. */
  on(truck: string): string | null {
    for (const [id, place] of this.places) if (place.on === truck) return id;
    return null;
  }

  /** The forks moved and met nothing. */
  free(): void {
    if (!this.landed) this.note = null;
  }

  /** The look around stopped the forks, and says at what. Forks that go on down after a load was set down don't say it again. */
  stopped(down: boolean): void {
    if (down && this.landed) return;
    this.rolled();
  }

  /** Someone stands where a control would send the forks or what is on them. */
  someone(): void {
    this.landed = false;
    this.note = "Someone is in the way";
  }

  /** A control is at its end. Forks that are all the way down may still have their load on them: they took it on by tilting, or from something higher. */
  atEnd({ driven, rig }: Pick<ForkMove, "driven" | "rig">, now: PartInstance["values"], back: PartInstance["values"]): void {
    const load = this.on(driven.id), place = load === null ? undefined : this.places.get(load);
    const [here, there] = place ? [this.onForks(driven, rig, place, now), this.onForks(driven, rig, place, back)] : [];
    if (load === null || !here || !there) return;
    const [a, b] = [here.elements, there.elements];
    // Only a control that lifts straight: one that tilts is not what sends them down.
    if (!(b[13] - a[13] > 1e-6 && Math.hypot(a[8] - b[8], a[9] - b[9], a[10] - b[10]) < 1e-9)) return;
    const fork = driven.drive.forks && rig.bodyAt(driven.drive.forks.body, now), name = this.host.nameOf(load);
    // On forks that lean, a load they took on level is a hair off what it stood on, or just touches it.
    this.note = fork && Math.hypot(fork[8], fork[9]) > 1e-6 ? `The forks go no lower. Level the mast to set ${name} down` : `The forks go no lower, and ${name} isn't on anything yet`;
  }

  /** This ride begins: what was moved in the last one has been told. */
  boarded(): void {
    this.rolled();
    for (const shown of this.shown.values()) shown.mine = false;
  }

  /** The truck rolls on: what the forks last did is behind it. */
  rolled(): void {
    this.note = null;
    this.landed = false;
  }

  /** How far the forks can go through this move, and what comes of it once they are there. */
  work(move: ForkMove): { readonly share: number; readonly then?: () => void; readonly answered?: (piece: number, thing: DrawnTriangle) => boolean; readonly forkContact?: { readonly bodyId: string; readonly loadId: string } } {
    const load = this.on(move.driven.id);
    const { share, then, forkContact } = load === null ? this.liftUnder(move) : { ...this.moveLoad(move, load), forkContact: undefined };
    return { share, ...(forkContact ? { forkContact } : {}), ...(then ? { then: () => { this.landed = false; then(); } } : {}), ...(load === null ? { answered: this.answered(move) } : {}) };
  }

  /** The loads that the exact check answers for with these forks. */
  private answered({ driven, rig, forks, ...move }: ForkMove): (piece: number, thing: DrawnTriangle) => boolean {
    const { drive: { forks: { body = "" } = {} }, state: pose } = driven;
    const upMm = driven.levelMm(), known = new Map<string, boolean>();
    let own: readonly boolean[] | undefined;
    return (piece, thing) => {
      if (upMm === null || !(own ??= rig.piecesOf(body))[piece]) return false;
      const id = this.host.partIdOf(hitOf(thing));
      if (id === null) return false;
      let vouched = known.get(id);
      if (vouched === undefined) known.set(id, vouched = forks.reads(id) && forks.vouches({ ...move, pose, upMm, loads: this.places }, id));
      return vouched;
    };
  }

  /** The first load over these forks that they would go up into, as it is drawn: for one no exact check can answer for. */
  private overForks({ driven, rig, near, valuesAt }: Pick<ForkMove, "driven" | "rig" | "near" | "valuesAt">, which: (id: string) => boolean): string | null {
    const body = driven.drive.forks?.body;
    const [from, to] = body === undefined ? [] : [rig.bodyAt(body, valuesAt(0)), rig.bodyAt(body, valuesAt(1))];
    if (body === undefined || !from || !to || !rig.partToScene) return null;
    const toScene = rig.partToScene.premultiply(driven.carry);
    const rise = new THREE.Vector3(0, 0, 0).applyMatrix4(new THREE.Matrix4().fromArray(to)).applyMatrix4(toScene).y - new THREE.Vector3(0, 0, 0).applyMatrix4(new THREE.Matrix4().fromArray(from)).applyMatrix4(toScene).y;
    if (!(rise > 0)) return null;
    for (const top of rig.tops(body)) {
      const over = this.gap(top.applyMatrix4(driven.carry), UP, near, null, 0.001);
      if (over?.id && over.distance < rise + STANDS_M && forkLoadOf(this.host.rig(over.id)?.definition ?? {}) && which(over.id)) return over.id;
    }
    return null;
  }

  private liftUnder({ driven, forks, near, people, ...move }: ForkMove): { readonly share: number; readonly then?: () => void; readonly forkContact?: { readonly bodyId: string; readonly loadId: string } } {
    const upMm = driven.levelMm();
    if (upMm === null) {
      const load = this.overForks({ driven, near, ...move }, () => true);
      return load === null ? { share: 1 } : { share: 0, then: () => { this.note = `Drive onto level floor to lift ${this.host.nameOf(load)}`; } };
    }
    const met = forks.under({ ...move, pose: driven.state, upMm, loads: this.places });
    if (!met) {
      const load = this.overForks({ driven, near, ...move }, (id) => !forks.reads(id));
      return load === null ? { share: 1 } : { share: 0, then: () => { this.note = this.refusal(load, driven, "unread", null); } };
    }
    const { loadId, share, place, refused, coveredBy } = met;
    const bodyId = driven.drive.forks?.body;
    const forkContact = bodyId && forks.reads(loadId) && forks.vouches({ ...move, pose: driven.state, upMm, loads: this.places }, loadId)
      ? { bodyId, loadId } : undefined;
    const rig = this.host.rig(loadId);
    const covered = place && rig ? this.coveredBy(rig, loadId, near, people) : null;
    return {
      share,
      ...(forkContact ? { forkContact } : {}),
      then: () => {
        if (!refused && place && covered === null && !rig?.show(this.host.root)) this.note = `${this.host.nameOf(loadId)} isn't drawn in a way that can move`;
        else if (refused || covered !== null || !place || !rig) this.note = this.refusal(loadId, driven, refused ?? "covered", covered ?? coveredBy);
        else {
          this.put(loadId, rig, place, driven.id, false);
          this.note = null;
          this.shadow(loadId, false);
        }
      },
    };
  }

  private moveLoad({ driven, rig, forks, near, people, valuesAt, nearIds }: ForkMove, load: string): { readonly share: number; readonly then?: () => void } {
    const own = this.host.rig(load), place = this.places.get(load), upMm = driven.levelMm();
    if (!own || !place) return { share: 0 };
    const scene = { pose: driven.state, upMm: upMm ?? 0, nearIds, loads: this.places };
    const met = upMm === null ? null : forks.shift({ ...scene, valuesAt }, load);
    // It can't be told what it would meet, so it stays.
    if (upMm !== null && !met) return { share: 0, then: () => { this.note = this.refusal(load, driven, "unread", null); } };
    const feet = this.feet(own);
    const at = (share: number) => { const there = this.onForks(driven, rig, place, valuesAt(share)); return there && feet.map((p) => p.clone().applyMatrix4(there)); };
    const [now, end] = [at(0), at(1)];
    if (!now || !end) return { share: 0 };
    const gaps = now.map((p) => this.gap(p, DOWN, near, null)?.distance ?? Infinity);
    const fall = now.map((p, i) => p.y - (end[i]?.y ?? p.y));
    const lands = Math.min(1, ...gaps.map((gap, i) => { const by = fall[i] ?? 0; return by > 1e-9 ? Math.max(0, gap) / by : 1; }));
    const meets = Math.min(lands, met?.share ?? 1);
    const clear = clearOfPeople(people, 0, (share) => { const there = this.onForks(driven, rig, place, valuesAt(share * meets)); return there && own.solid(this.toLoad(own, there)); });
    const share = clear * meets;
    if (clear < 1) return { share, then: () => this.someone() };
    if (meets === 1) return { share };
    const down = met?.down ?? lands < 1;
    return {
      share,
      then: () => {
        const name = this.host.nameOf(load);
        // The ray's floor may be a hair above the exact one.
        const byRay = met !== null && meets !== met.share;
        const there = byRay ? forks.shift({ ...scene, valuesAt: (part) => valuesAt(part * meets) }, load) : met;
        const standing = there?.standing, leaning = this.onForks(driven, rig, place, valuesAt(meets));
        const room = standing && leaning && !there.blockedBy && !this.standsIn(own, load, leaning, standing, near);
        const off = standing && room ? this.offFloor(feet, standing, near) : "in";
        if (!down) this.note = met?.obstacleId ? `${name} meets ${this.host.nameOf(met.obstacleId)}` : null;
        else if (!met) this.note = `Drive onto level floor to set ${name} down`;
        else if (!standing) this.note = `Level the mast to set ${name} down`;
        else if (off === "in") this.note = `There isn't room to set ${name} down here`;
        else if (off === "over") this.note = `There isn't floor under all of ${name} here`;
        else {
          this.put(load, own, byRay ? { on: null, at: mat4Of(standing.at.map((n, i) => (i === 14 ? n - off / MM : n))) } : standing, driven.id, true);
          this.shadow(load, true);
          this.note = `${name} is down`;
          this.landed = true;
        }
      },
    };
  }

  /**
   * How far off the floor a load is once it stands level there, a hair either
   * way. `over`: nothing is under its middle or a corner, or that is lower than
   * the rest. `in`: one of them is in something. Asked of it level: on forks a
   * degree off, one side is still well up.
   */
  private offFloor(feet: readonly THREE.Vector3[], { at }: LoadPlace, near: readonly THREE.Object3D[]): number | "over" | "in" {
    const there = TO_SCENE.clone().multiply(new THREE.Matrix4().fromArray(at));
    const gaps = feet.map((foot) => this.gap(foot.clone().applyMatrix4(there), DOWN, near, null)?.distance ?? Infinity);
    const least = Math.min(...gaps);
    return least < -STANDS_M ? "in" : Math.max(...gaps) - least < STANDS_M && least < STANDS_M ? least : "over";
  }

  /** Whether standing a load up from how it leans puts it in the side of something no exact check could read. */
  private standsIn(own: DrawnPart, id: string, leaning: THREE.Matrix4, { at }: LoadPlace, near: readonly THREE.Object3D[]): boolean {
    const boxes = this.boxes(own).map((box) => box.expandByScalar(-ASIDE_MM)).filter((box) => !box.isEmpty());
    const others = near.filter((object) => hasTriangles(object));
    const inIt = (toScene: THREE.Matrix4) => trianglesIn(boxes, toScene.clone().invert(), others).filter((found) => this.host.partIdOf(hitOf(found)) !== id).map(({ mesh, faceIndex }) => `${mesh.id} ${faceIndex}`);
    const upright = inIt(TO_SCENE.clone().multiply(new THREE.Matrix4().fromArray(at)));
    const was = new Set(upright.length > 0 ? inIt(leaning) : []);
    return upright.some((found) => !was.has(found));
  }

  /** The bottom of a load that feels for the floor: its middle, and in from each corner. In its own frame. */
  private feet(own: DrawnPart): THREE.Vector3[] {
    const { min, max } = this.box(own);
    const [x, y] = [(min.x + max.x) / 2, (min.y + max.y) / 2];
    const [i, j] = [Math.max(0, x - min.x - CORNER_MM), Math.max(0, y - min.y - CORNER_MM)];
    return [[0, 0], [-i, -j], [i, -j], [i, j], [-i, j]].map(([a = 0, b = 0]) => new THREE.Vector3(x + a, y + b, min.z));
  }

  /** Round each piece of a load, in its own frame. */
  private boxes(own: DrawnPart): THREE.Box3[] {
    const toPart = own.partToScene?.invert();
    return toPart ? own.boxes(toPart).filter((box) => !box.isEmpty()) : [];
  }

  /** Round all of a load, in its own frame. */
  private box(own: DrawnPart): THREE.Box3 {
    return this.boxes(own).reduce((all, box) => all.union(box), new THREE.Box3());
  }

  /** The first thing from this face of a load, and how far off. Negative: it is in it already. */
  private gap(from: THREE.Vector3, way: THREE.Vector3, near: readonly THREE.Object3D[], but: string | null, inside = INSIDE_M): { readonly distance: number; readonly id: string | null } | null {
    this.ray.set(from.clone().addScaledVector(way, -inside), way);
    this.ray.near = 0;
    this.ray.far = 2;
    for (const hit of this.ray.intersectObjects([...near], false)) {
      const id = this.host.partIdOf(hit);
      if (but === null || id !== but) return { distance: hit.distance - inside, id };
    }
    return null;
  }

  /** Someone, or something no exact check could read, that stands on a load. */
  private coveredBy(own: DrawnPart, id: string, near: readonly THREE.Object3D[], people: readonly THREE.Vector3[]): string | null {
    const at = this.shown.get(id)?.at ?? own.partToScene;
    if (!at) return null;
    const { min, max } = this.box(own);
    const toLoad = at.clone().invert();
    const stands = people.some((feet) => { const { x, y, z } = feet.clone().applyMatrix4(toLoad); return x > min.x && x < max.x && y > min.y && y < max.y && Math.abs(z - max.z) * MM < FEET_M; });
    if (stands) return "";
    // A thin slab on top of each piece of it: what is there may be small, and anywhere.
    const tops = this.boxes(own).map(({ min: from, max: to }) => {
      const [x, y] = [to.x - from.x, to.y - from.y].map((long) => Math.min(EDGE_MM, long / 4)) as [number, number];
      return new THREE.Box3(new THREE.Vector3(from.x + x, from.y + y, to.z - 1), new THREE.Vector3(to.x - x, to.y - y, to.z + STANDS_M / MM));
    });
    for (const found of trianglesIn(tops, toLoad, near)) {
      const over = this.host.partIdOf(hitOf(found));
      if (over !== id) return over ?? "";
    }
    // What only its own rays can tell the shape of.
    const odd = near.filter((object) => !hasTriangles(object));
    for (const foot of odd.length > 0 ? this.feet(own) : []) {
      const over = this.gap(foot.setZ(max.z).applyMatrix4(at), UP, odd, id);
      if (over && over.distance < STANDS_M) return over.id ?? "";
    }
    return null;
  }

  private refusal(load: string, { drive }: DrivenPart, why: LiftRefusal, by: string | null): string {
    const name = this.host.nameOf(load);
    const said = forkLoadOf(this.host.rig(load)?.definition ?? {});
    const kg = (n: number | undefined) => `${(n ?? 0).toLocaleString("en-US")} kg`;
    switch (why) {
      case "unread": return `Moves can't read ${name} exactly, so it stays where it is`;
      case "covered": return `${by ? this.host.nameOf(by) : "Something"} is on top of ${name}`;
      case "heavy": return `${name} weighs ${kg(said?.massKg)}, and this lifts ${kg(drive.forks?.capacityKg)}`;
      case "tilted": return `Level the mast to lift ${name}`;
      case "askew": return `Face ${name} squarely to lift it`;
      case "aside": return `The forks aren't under the middle of ${name}`;
      case "short": return `Go further in to lift ${name}: the forks need to be ${Math.round(FORKS_IN_SHARE * 100)}% of the way under`;
    }
  }

  /** Where the forks have a load, its own frame to the scene. */
  private onForks(driven: DrivenPart, rig: DrawnPart, { at }: LoadPlace, values?: PartInstance["values"]): THREE.Matrix4 | null {
    const body = driven.drive.forks?.body;
    const fork = body === undefined ? null : values ? rig.bodyAt(body, values) : rig.posed.find(({ id }) => id === body)?.transform;
    return fork && rig.partToScene ? rig.partToScene.premultiply(driven.carry).multiply(new THREE.Matrix4().fromArray(fork)).multiply(new THREE.Matrix4().fromArray(at)) : null;
  }

  /** What carries a load's drawing from where the model has it. */
  private toLoad(own: DrawnPart, at: THREE.Matrix4): THREE.Matrix4 {
    return at.clone().multiply(own.partToScene?.invert() ?? new THREE.Matrix4());
  }

  /** What this truck has on its forks, in the frame it is driven in. */
  cargo(driven: DrivenPart, rig: DrawnPart): Cargo | null {
    const load = this.places.size > 0 ? this.on(driven.id) : null;
    const own = load === null ? null : this.host.rig(load), place = load === null ? undefined : this.places.get(load);
    const at = own && place && this.onForks(driven, rig, place);
    if (!own || !at) return null;
    const to = driven.fromScene().multiply(this.toLoad(own, at));
    return { boxes: own.boxes(to).filter((box) => !box.isEmpty()), solid: own.solid(to) ?? [] };
  }

  /** The forks here moved it. Nobody else knows yet. */
  private put(id: string, own: DrawnPart, place: LoadPlace, by: string, eased: boolean): void {
    const was = this.shown.get(id);
    this.know(id, own, { place, by, when: Math.max(Date.now(), (was?.when ?? 0) + 1), before: was ? (was.mine ? was.before : wordOf(was)) : null }, eased, true);
  }

  private know(id: string, own: DrawnPart, word: Word, eased: boolean, mine = false): void {
    const was = this.shown.get(id);
    this.places.set(id, word.place);
    const at = was?.at ?? own.partToScene ?? new THREE.Matrix4();
    this.shown.set(id, { ...word, mine, at, from: eased ? at.clone() : null, left: eased ? SETTLE_SECONDS : 0, shape: was?.shape ?? shapeOf(own) });
    if (!mine && !eased) this.came.add(id);
    this.draw(id, 0);
  }

  /** The loads that stand where some other truck put them. */
  *fromOthers(truck: string): Generator<string> {
    for (const [id, { by, place }] of this.shown) if (by !== truck && place.on === null) yield id;
  }

  /** The loads that others put where they are since this was last asked. */
  arrived(): string[] {
    const all = [...this.came];
    this.came.clear();
    return all;
  }

  /** Nobody else knows of what this truck did with a load, so it goes back to where they have it. */
  private goBack(id: string, truck: string): void {
    const own = this.host.rig(id);
    let to = this.shown.get(id)?.before ?? null;
    while (to?.place.on === truck) to = to.before;
    const home = own?.partToScene;
    if (!own || !home) return;
    const place = { on: null, at: mat4Of(TO_SCENE.clone().invert().multiply(home).elements) };
    this.know(id, own, to ?? { place, by: null, when: 0, before: null }, true);
    this.shadow(id, this.places.get(id)?.on === null);
  }

  /** Someone else has the seat of the truck driven here, so nothing done with it in this ride was passed on. */
  lostSeat(truck: string): boolean {
    const undone = [...this.shown].filter(([, { mine, by }]) => mine && by === truck);
    for (const [id, { before }] of undone) {
      const own = this.host.rig(id);
      // The truck had it on when they got on, and still has.
      if (before?.place.on === truck && own) this.know(id, own, before, true);
      else this.goBack(id, truck);
    }
    return undone.length > 0;
  }

  /** Draw a load where it is, or on its way there. */
  private draw(id: string, seconds: number): void {
    const place = this.places.get(id), shown = this.shown.get(id), own = this.host.rig(id);
    if (!place || !shown || !own) return;
    const driven = place.on === null ? null : this.host.driven(place.on), rig = place.on === null ? null : this.host.rig(place.on);
    const to = place.on === null ? TO_SCENE.clone().multiply(new THREE.Matrix4().fromArray(place.at)) : driven && rig && this.onForks(driven, rig, place);
    if (!to) return;
    shown.left = Math.max(0, shown.left - seconds);
    if (shown.from && shown.left > 0) {
      const [p, q, s, p1, q1] = [new THREE.Vector3(), new THREE.Quaternion(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Quaternion()];
      shown.from.decompose(p, q, s);
      to.decompose(p1, q1, new THREE.Vector3());
      const share = THREE.MathUtils.smoothstep(1 - shown.left / SETTLE_SECONDS, 0, 1);
      shown.at.compose(p.lerp(p1, share), q.slerp(q1, share), s);
    } else {
      shown.from = null;
      shown.at.copy(to);
    }
    own.carry(this.toLoad(own, shown.at));
  }

  /** Bring along what this truck carries, now that it or its forks went somewhere. */
  follow(truck: string): void {
    if (this.places.size === 0) return;
    for (const [id, { on }] of this.places) if (on === truck) this.draw(id, 0);
  }

  /** Go on with what is settling. True while anything is. */
  step(seconds: number): boolean {
    let any = false;
    for (const [id, { left }] of this.shown) if (left > 0) {
      any = true;
      this.draw(id, seconds);
      const shown = this.shown.get(id);
      if (shown?.left !== 0) continue;
      if (!shown.mine) this.came.add(id);
      this.host.settled();
    }
    return any;
  }

  /** What moves has no shadow until it comes to rest, as the truck has none (walk-play.ts). */
  shadow(id: string, on: boolean): void {
    this.host.rig(id)?.castShadows(on);
    this.host.settled();
  }

  /** Repeat what is on the forks and the most recent set-down on every page. An omitted carried load would be put back. */
  said(truck: string, page?: LoadPage): SaidLoads {
    const mine = [...this.shown].filter(([, { by }]) => by === truck);
    const on = mine.filter(([, { place }]) => place.on !== null).slice(0, MAX_SAID_LOADS);
    const down = mine.filter(([, { place }]) => place.on === null).sort(([, a], [, b]) => b.when - a.when)
      .filter(([id], i) => i === 0 || (page && (!page.pending || page.pending.has(id))));
    const room = MAX_SAID_LOADS - on.length;
    if (down.length > room) {
      for (const [id] of down.splice(room)) if (room > 1) page?.rest.add(id);
    }
    return [...on, ...down].map(([id, { place: { on, at }, when }]) => ({ id, ...(on === null ? {} : { on: true as const }), at: at.map((n) => Math.round(n * 1e6) / 1e6), when }));
  }

  /**
   * Where someone else's truck has loads. Theirs are drawn here and never
   * checked again. `driver`: its driver says so, who names whatever is on it,
   * so what they say is down is down, even against a later word that it was
   * lifted: that came from someone they never heard. True when any changed.
   */
  hear(truck: string, said: SaidLoads, driver: boolean): boolean {
    let changed = false;
    for (const { id, on, at, when } of said) {
      const has = this.shown.get(id);
      const place = { on: on ? truck : null, at: mat4Of(at) };
      if (has && outdone(when, truck, has) && !(driver && !on && has.place.on === truck)) continue;
      const known = has?.when === when && has.by === truck;
      if (known) has.mine = false;
      if (known && samePlace(has.place, place)) continue;
      const rig = this.host.rig(id);
      if (!rig || !forkLoadOf(rig.definition) || !rig.show(this.host.root)) continue;
      const before = !on || !has ? null : has.place.on === null ? wordOf({ ...has, before: null }) : has.before;
      this.know(id, rig, { place, by: truck, when, before }, has !== undefined || on === true);
      this.shadow(id, !on);
      changed = true;
    }
    for (const [id, { on }] of driver ? [...this.places] : []) if (on === truck && !said.some((load) => load.id === id)) {
      this.goBack(id, truck);
      changed = true;
    }
    return changed;
  }

  /** The model was drawn again: everything stays where it is. A load whose truck or own shape is gone goes back to where the model has it. */
  redraw(): void {
    for (const [id, { on }] of [...this.places]) {
      const own = this.host.rig(id), shown = this.shown.get(id);
      if (own && shown && shown.by !== null && forkLoadOf(own.definition) && shapeOf(own) === shown.shape && (on === null || this.host.driven(on)) && own.show(this.host.root)) {
        this.draw(id, 0);
        if (!shown.mine) this.came.add(id);
        continue;
      }
      this.places.delete(id);
      this.shown.delete(id);
    }
  }

  clear(): void {
    this.places.clear();
    this.shown.clear();
    this.came.clear();
    this.rolled();
  }
}
