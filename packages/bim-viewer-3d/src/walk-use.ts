import * as THREE from "three";
import type { WalkDoorSpec } from "./walk-door";
import { fitsOpening, type DoorOpening } from "./walk-fittings";
import type { Solid } from "./native-geometry";
import { elementsOfKind, playInteractions, type ModelState, type BimElement, type ElementId } from "@permitzip/bim-kernel";
import type { WalkInteraction, WalkPose } from "./walk-together";
import { WalkHands } from "./walk-hands";
import { WalkThermostat } from "./walk-thermostat";
import type { WalkDoor } from "./walk-door";
import type { WalkPartUse, WalkPrompt } from "./walk-play";
import { nearestWalkPoint, NOTICE_M, WalkMarkers, WalkNear, type WalkUsable } from "./walk-near";

export interface WalkTarget extends WalkUsable {
  id: ElementId;
  /** A "part" is used through its own interactions (`WalkParts`); here it only gets its marker. */
  kind: "thermostat" | "door" | "part";
  mark: string;
  /** Whether another element is this one's own frame or hardware, so it is never in the way of it. */
  owns?: (solids: readonly Solid[]) => boolean;
  open?: () => { door: WalkDoor; restore: () => void } | null;
}

interface Motion {
  door: WalkDoor;
  restore: () => void;
  goal: number;
  fraction: number;
  delay: number;
}

/** Parts whose own definition says how they are used (walk-play.ts). What the walker looks straight at comes first. */
export interface WalkParts {
  facing(): WalkPrompt | null;
  use(): WalkPartUse | null;
  receive(id: string, interactionId: string, state: number, eye: THREE.Vector3): boolean;
}

const REACH = 2.4;

type SightLine = (target: WalkTarget, at: THREE.Vector3) => boolean;

// Look across the real width of a wide door. Keep both the reach limit and the
// occlusion ray on the aimed section, never the center behind a different wall.
function aimedPoint(t: WalkTarget, eye: THREE.Vector3, forward: THREE.Vector3, out: THREE.Vector3) {
  if (!t.span) return t.point;
  const { along, half } = t.span;
  const normal = out.set(-along.z, 0, along.x);
  const speed = forward.dot(normal);
  if (Math.abs(speed) < 1e-6) return;
  const depth = (t.point.dot(normal) - eye.dot(normal)) / speed;
  if (depth <= 0) return;
  const across = out.subVectors(eye, t.point).addScaledVector(forward, depth).dot(along);
  if (Math.abs(across) > half) return;
  return out.copy(t.point).addScaledVector(along, across);
}

// Use a small aim tolerance for wall controls. Check occlusion only after narrowing
// to nearby targets. Floors above and below must never share a control.
export function findWalkTarget(targets: Iterable<WalkTarget>, camera: THREE.PerspectiveCamera, clear: SightLine, readyAt?: THREE.Vector3) {
  const forward = camera.getWorldDirection(new THREE.Vector3());
  const offset = new THREE.Vector3();
  const aim = new THREE.Vector3();
  let score = Infinity;
  let best: WalkTarget | undefined;
  for (const t of targets) {
    if (t.kind === "part") continue;
    const at = aimedPoint(t, camera.position, forward, aim);
    if (!at) continue;
    offset.subVectors(at, camera.position);
    const distance = offset.length();
    if (distance > REACH || Math.abs(offset.y) > 1.45) continue;
    const depth = forward.dot(offset);
    if (depth < .08) continue;
    const miss = offset.addScaledVector(forward, -depth).length();
    if (miss > (t.kind === "door" ? .8 : .28)) continue;
    const cost = miss + distance * .08;
    if (cost < score && t.visible() && clear(t, at)) {
      readyAt?.copy(at);
      best = t;
      score = cost;
    }
  }
  return best;
}

/** Walk-only simulation. No command or model changes. */
export class WalkUse {
  readonly hands: WalkHands;
  private readonly panel: WalkThermostat;
  private doors = new Map<string, Motion>();
  private readings = new Map<string, number>();
  private targets = new WalkNear<WalkTarget>();
  private readonly markers: WalkMarkers;
  private target?: WalkTarget;
  /** The one thing the use key works now. */
  private ready?: string;
  private readonly readyAt = new THREE.Vector3();
  private readonly nearest = new THREE.Vector3();
  private sent = 0;
  private elapsed = 0;
  private cooldown = 0;
  private hint = "";
  private previous = new THREE.Vector3();
  pending?: WalkInteraction;

  constructor(
    scene: THREE.Scene,
    private camera: THREE.PerspectiveCamera,
    private canvas: HTMLCanvasElement,
    private clear: SightLine,
    private report: (message: string) => void,
    private parts?: WalkParts,
    actorId?: string,
  ) {
    this.hands = new WalkHands(scene, actorId);
    this.hands.group.visible = false;
    this.panel = new WalkThermostat(scene);
    this.markers = new WalkMarkers(scene);
    this.markers.root.visible = false;
    this.previous.copy(camera.position);
    window.addEventListener("keydown", this.key);
    canvas.addEventListener("mousedown", this.click, true);
  }

  setTargets(targets: WalkTarget[]) {
    for (const motion of this.doors.values()) motion.restore();
    this.doors.clear();
    this.target = undefined;
    this.targets = new WalkNear(targets);
    this.markers.notice([], this.camera.position);
    this.elapsed = 1;
  }

  private focus() {
    const part = this.parts?.facing();
    this.target = part ? undefined : findWalkTarget(this.targets.within(this.camera.position, REACH), this.camera, this.clear, this.readyAt);
    const t = this.target;
    this.ready = part?.partId ?? t?.id;
    const message = part ? `${part.action} · ${part.name}` : !t ? "" : t.kind === "door"
      ? (this.doors.get(t.id)?.goal ? "Close door" : "Open door")
      : "Adjust " + t.mark + " · − / + · Walk simulation";
    if (message !== this.hint) this.report(this.hint = message);
  }

  private key = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.target instanceof HTMLElement && (event.target.isContentEditable || event.target.closest("input,select,textarea,button,[role=textbox]"))) return;
    const code = event.code;
    const delta = code === "Minus" || code === "NumpadSubtract" ? -1 : code === "Equal" || code === "NumpadAdd" ? 1 : 0;
    if ((code === "KeyE" || delta) && this.activate(delta)) event.preventDefault();
  };

  private click = (event: MouseEvent) => {
    if (event.button !== 0 || document.pointerLockElement !== this.canvas) return;
    if (this.activate(0)) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  };

  private activate(delta: number): boolean {
    const used = delta ? null : this.parts?.use();
    if (used) {
      const { prompt, state } = used;
      this.hands.reach("press", prompt.at);
      this.pending = { kind: "part", id: prompt.partId, use: prompt.interactionId, value: state, seq: ++this.sent };
      return true;
    }
    this.focus();
    const t = this.target;
    if (!t || this.cooldown > 0 || (delta && t.kind === "door")) return false;
    if (t.kind === "thermostat") this.showPanel(t);
    const value = t.kind === "door" ? Number(!this.doors.get(t.id)?.goal)
      : THREE.MathUtils.clamp((this.readings.get(t.id) ?? 72) + (delta || this.panel.aim(this.camera)), 60, 85);
    const action = { kind: t.kind, id: t.id, value, seq: ++this.sent };
    if (!this.apply(t, action, true, delta)) return false;
    this.pending = action;
    this.cooldown = t.kind === "door" ? .98 : .65;
    return true;
  }

  receive(action: WalkInteraction, pose: WalkPose) {
    const eye = new THREE.Vector3(pose.x, pose.y + pose.eyeHeight, pose.z);
    if (action.kind === "part") {
      if (action.use !== undefined) this.parts?.receive(action.id, action.use, action.value, eye);
      return;
    }
    const t = this.targets.get(action.id);
    if (!t || t.kind !== action.kind || !t.visible()) return;
    if (eye.distanceTo(nearestWalkPoint(t, eye, this.nearest)) > REACH + .5 || Math.abs(eye.y - t.point.y) > 1.6) return;
    this.apply(t, action, false, 0);
  }

  private apply(t: WalkTarget, action: WalkInteraction, local: boolean, delta: number) {
    if (t.kind === "thermostat") {
      if (!Number.isInteger(action.value) || action.value < 60 || action.value > 85) return false;
      if (local) this.hands.reach("press", this.panel.button(delta || this.panel.aim(this.camera)));
      this.readings.set(t.id, action.value);
      return true;
    }
    let motion = this.doors.get(t.id);
    if (!motion) {
      if (!action.value) return false;
      const opened = t.open?.();
      if (!opened) return false;
      motion = { ...opened, fraction: 0, goal: 0, delay: 0 };
      this.doors.set(t.id, motion);
    }
    motion.goal = action.value;
    motion.delay = .42;
    if (local) this.hands.reach("door", motion.door.handle(this.camera.position));
    return true;
  }

  step(dt: number) {
    const moving = this.camera.position.distanceToSquared(this.previous) > 1e-7;
    this.previous.copy(this.camera.position);
    this.hands.step(this.camera, dt, moving);
    this.cooldown = Math.max(0, this.cooldown - dt);
    this.elapsed += dt;
    if (this.elapsed >= .09) {
      this.elapsed = 0;
      this.focus();
      const eye = this.camera.position;
      this.markers.notice(this.targets.within(eye, NOTICE_M).filter(t => t.visible()), eye);
    }
    this.markers.step(this.camera.position, this.ready, this.target?.span ? this.readyAt : undefined);
    for (const [id, m] of this.doors) {
      if (m.delay > 0) {
        m.delay -= dt;
        continue;
      }
      if (!m.goal) {
        const door = this.targets.get(id);
        const eye = this.camera.position;
        if (door && nearestWalkPoint(door, eye, this.nearest).distanceTo(eye) < .72) continue;
      }
      if (m.goal !== m.fraction) {
        m.fraction = THREE.MathUtils.clamp(m.fraction + (m.goal ? dt : -dt) / .52, 0, 1);
        m.door.step(THREE.MathUtils.smoothstep(m.fraction, 0, 1));
      }
      if (!m.fraction && !m.goal) {
        m.restore();
        this.doors.delete(id);
      }
    }
  }

  private showPanel(t: WalkTarget) {
    this.panel.show(this.camera, t.point, t.mark, this.readings.get(t.id) ?? 72);
  }

  show(visible: boolean) {
    this.hands.group.visible = this.markers.root.visible = visible;
    if (visible && this.target?.kind === "thermostat") this.showPanel(this.target);
    else this.panel.hide();
  }

  dispose() {
    window.removeEventListener("keydown", this.key);
    this.canvas.removeEventListener("mousedown", this.click, true);
    this.setTargets([]);
    this.panel.dispose();
    this.markers.dispose();
    this.hands.dispose();
    this.report("");
  }
}

export type ResolveWalkDoor = (el: BimElement, elements: ModelState["elements"]) => WalkDoorSpec | null;

/** Reuse the displayed solids. Hidden or unmodelled fixtures get no controls. */
export function walkTargets(
  view: ModelState, solids: ReadonlyMap<string, readonly Solid[]>, resolve: ResolveWalkDoor,
  shown: (id: ElementId) => boolean, activate: (id: ElementId, spec: WalkDoorSpec, body: readonly Solid[], opening: DoorOpening) => ReturnType<NonNullable<WalkTarget["open"]>>,
): WalkTarget[] {
  const result: WalkTarget[] = [];
  for (const opening of elementsOfKind(view.elements, "opening")) {
    if (opening.openingType !== "door") continue;
    const id = opening.id;
    const body = solids.get(id);
    if (!body || body.reduce((n, s) => n + (s.mesh?.prismEnds?.length ?? 0), 0) <= 3) continue;
    const spec = resolve(opening, view.elements);
    const main = body.find(s => s.mesh?.prismEnds?.length);
    if (!spec || !main) continue;
    const point = new THREE.Vector3(...main.center);
    if (spec.sectional) point.set(opening.position.x / 1000, point.y, -opening.position.y / 1000);
    point.y += Math.min(1.4, main.size[1] / 2) - main.size[1] / 2;
    const opened: DoorOpening = {
      foot: new THREE.Vector3(opening.position.x / 1000, main.center[1] - main.size[1] / 2, -opening.position.y / 1000),
      along: new THREE.Vector3(spec.along.x, 0, -spec.along.y).normalize(),
      width: opening.width / 1000,
      height: opening.height / 1000,
    };
    // Asked again and again about the few things round the door, and a redraw gives each a new list.
    const owned = new WeakMap<readonly Solid[], boolean>();
    let active = false;
    const span = opened.width > 1.6 ? { along: opened.along, half: opened.width / 2 } : undefined;
    result.push({ id, kind: "door", mark: opening.mark, point, standoff: .25, span, visible: () => active || shown(id),
      owns(solids) {
        const known = owned.get(solids) ?? fitsOpening(opened, solids);
        owned.set(solids, known);
        return known;
      },
      open() {
        const swinging = activate(id, spec, body, opened);
        if (!swinging) return null;
        active = true;
        return { door: swinging.door, restore() { active = false; swinging.restore(); } };
      } });
  }
  // Asked once a type: a model places the same few hundred types thousands of times.
  const uses = new Map<string, "part" | "thermostat" | null>();
  for (const part of elementsOfKind(view.elements, "part")) {
    let kind = uses.get(part.typeId);
    if (kind === undefined) uses.set(part.typeId, kind = useOf(view.elements[part.typeId]));
    const bodies = kind ? solids.get(part.id) : undefined;
    if (!kind || !bodies?.length) continue;
    const box = new THREE.Box3();
    for (const { center: [x, y, z], size } of bodies) {
      const plan = Math.hypot(size[0], size[2]) / 2;
      box.union(new THREE.Box3(new THREE.Vector3(x - plan, y - size[1] / 2, z - plan), new THREE.Vector3(x + plan, y + size[1] / 2, z + plan)));
    }
    const point = box.getCenter(new THREE.Vector3());
    point.y = Math.min(point.y, box.min.y + 1.4);
    result.push({ id: part.id, kind, mark: part.mark || (kind === "part" ? "" : "Thermostat"), point,
      standoff: (box.max.x - box.min.x) / 2 + .05, visible: () => shown(part.id) });
  }
  return result;
}

/** How a walker uses parts of this type, null when they can't. */
function useOf(type: BimElement | undefined): "part" | "thermostat" | null {
  if (type?.kind !== "part_type") return null;
  if (playInteractions(type.definition).some(i => i.trigger === "use")) return "part";
  return /\bthermostat\b/i.test([type.id, type.definition.familyName, type.definition.typeName].join(" ")) ? "thermostat" : null;
}
